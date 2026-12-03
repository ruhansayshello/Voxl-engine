/**
 * WebGPURenderer — Native WebGPU Backend for Voxl
 *
 * Eliminates WebGL2 ANGLE/D3D11 validation overhead and unlocks WGSL compute
 * shaders (GPU frustum culling, indirect draw compaction, and Teardown-style
 * voxel DDA raymarching) while preserving the familiar Voxl Scene/Camera/Mesh
 * API and gracefully falling back to WebGLRenderer via `createBestRenderer()`.
 */

import {
  Color,
  Frustum,
  Matrix4,
  Sphere,
  Vector2,
  Vector3,
  WebGPUCoordinateSystem,
  type ColorRepresentation,
} from '../../math/index.js';
import type { BufferGeometry } from '../../core/BufferGeometry.js';
import { BackSide, DoubleSide } from '../../core/constants.js';
import type { Object3D } from '../../core/Object3D.js';
import type { Material } from '../../materials/Material.js';
import type { Fog } from '../../scenes/Fog.js';
import type { FogExp2 } from '../../scenes/FogExp2.js';
import type { Scene } from '../../scenes/Scene.js';
import {
  WebGLRenderer,
  type RenderCameraLike,
  type RenderableObjectLike,
  type WebGLRendererParameters,
} from '../WebGLRenderer.js';
import type { LightLike } from '../webgl/WebGLRenderStates.js';
import {
  GPUBufferUsageFlags,
  VOXEL_FRUSTUM_CULL_WGSL,
  WebGPUCompute,
  type GPUBindGroupLike,
  type GPUBufferLike,
  type GPUDeviceLike,
  type WebGPUComputeKernel,
} from './WebGPUCompute.js';

interface GPUAdapterLike {
  requestDevice(descriptor?: unknown): Promise<GPUDeviceLike | null>;
}

interface GPUNavigatorLike {
  gpu?: {
    requestAdapter(options?: { powerPreference?: 'low-power' | 'high-performance' }): Promise<GPUAdapterLike | null>;
    getPreferredCanvasFormat(): string;
  };
}

interface GPUCanvasContextLike {
  configure(config: {
    device: GPUDeviceLike;
    format: string;
    alphaMode?: 'opaque' | 'premultiplied';
  }): void;
  getCurrentTexture(): { createView(): unknown };
  unconfigure?(): void;
}

interface GPUTextureLike {
  createView(): unknown;
  destroy(): void;
}

interface GPURenderPipelineLike {
  getBindGroupLayout(index: number): { label?: string };
}

interface GPURenderPassEncoderLike {
  setPipeline(pipeline: GPURenderPipelineLike): void;
  setBindGroup(index: number, bindGroup: GPUBindGroupLike): void;
  setVertexBuffer(slot: number, buffer: GPUBufferLike, offset?: number, size?: number): void;
  setIndexBuffer(buffer: GPUBufferLike, indexFormat: 'uint16' | 'uint32', offset?: number, size?: number): void;
  drawIndexed(indexCount: number, instanceCount?: number, firstIndex?: number, baseVertex?: number, firstInstance?: number): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
  end(): void;
}

export interface WebGPURendererParameters {
  canvas?: HTMLCanvasElement;
  powerPreference?: 'low-power' | 'high-performance';
  antialias?: boolean;
  alpha?: boolean;
  /** Optional injected WebGPU device (useful for headless tests or shared contexts) */
  device?: GPUDeviceLike;
  /** Optional injected WebGPU canvas context */
  context?: GPUCanvasContextLike;
  /** Optional preferred swapchain format (defaults to navigator.gpu.getPreferredCanvasFormat() or 'bgra8unorm') */
  format?: string;
}

export interface WebGPUInfo {
  memory: {
    geometries: number;
    buffers: number;
  };
  render: {
    frame: number;
    calls: number;
    triangles: number;
    culled: number;
  };
  autoReset: boolean;
  reset(): void;
}

/**
 * Built-in WGSL Voxel Surface Pipeline:
 * Supports vertex positions, normals, vertex colors, GPU instancing (per-instance
 * matrix + color storage buffers), scene lights (Ambient, Hemisphere, Directional,
 * Point, Spot), alpha-test, and both linear Fog and exponential FogExp2.
 */
export const VOXEL_SURFACE_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewProj: mat4x4<f32>,
  model: mat4x4<f32>,
  cameraPos: vec4<f32>,       // xyz = camera world pos, w = fogNear (or fogDensity for FogExp2)
  sunDir: vec4<f32>,          // xyz = normalized sun/dir light dir, w = fogFar
  sunColor: vec4<f32>,        // rgb = dir light color * intensity, a = pointLightEnabled (0/1)
  ambientSky: vec4<f32>,      // rgb = ambient + hemi sky color, a = fogMode (0=none, 1=linear, 2=exp2)
  hemiGround: vec4<f32>,      // rgb = hemi ground color, a = useInstancing (0/1)
  baseColor: vec4<f32>,       // rgb = material tint, a = opacity
  fogColor: vec4<f32>,        // rgb = fog color, a = alphaTest
  pointLightPos: vec4<f32>,   // xyz = primary point/spot light world pos, w = distance
  pointLightColor: vec4<f32>, // rgb = point/spot light color, a = decay
  spotLightDir: vec4<f32>,    // xyz = spot direction (light->target negated), w = coneCos
  spotParams: vec4<f32>,      // x = penumbraCos, y = isSpotLight, z = isLit, w = useInstanceColor
};

@group(0) @binding(0) var<uniform> uFrame: FrameUniforms;
@group(0) @binding(1) var<storage, read> instanceMatrices: array<mat4x4<f32>>;
@group(0) @binding(2) var<storage, read> instanceColors: array<vec4<f32>>;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec3<f32>,
};

struct VertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) vertColor: vec3<f32>,
  @location(2) worldPos: vec3<f32>,
  @location(3) fogDist: f32,
};

@vertex
fn vs_main(in: VertexInput, @builtin(instance_index) instanceIdx: u32) -> VertexOutput {
  var out: VertexOutput;
  var modelMat = uFrame.model;
  var vColor = in.color;
  if (uFrame.hemiGround.a > 0.5) {
    modelMat = uFrame.model * instanceMatrices[instanceIdx];
    if (uFrame.spotParams.w > 0.5) {
      vColor = vColor * instanceColors[instanceIdx].rgb;
    }
  }
  let worldPos = modelMat * vec4<f32>(in.position, 1.0);
  out.clipPos = uFrame.viewProj * worldPos;
  let n = (modelMat * vec4<f32>(in.normal, 0.0)).xyz;
  let nLen = max(length(n), 1e-5);
  out.worldNormal = n / nLen;
  out.vertColor = vColor;
  out.worldPos = worldPos.xyz;
  out.fogDist = distance(worldPos.xyz, uFrame.cameraPos.xyz);
  return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  if (uFrame.fogColor.a > 0.0 && uFrame.baseColor.a < uFrame.fogColor.a) {
    discard;
  }

  let albedo = uFrame.baseColor.rgb * in.vertColor;
  var color = albedo;

  if (uFrame.spotParams.z > 0.5) {
    let n = normalize(in.worldNormal);
    let sun = normalize(uFrame.sunDir.xyz);
    let ndotl = max(dot(n, sun), 0.0);
    let hemi = mix(uFrame.hemiGround.rgb, uFrame.ambientSky.rgb, n.y * 0.5 + 0.5);
    var totalLight = hemi + uFrame.sunColor.rgb * ndotl;

    if (uFrame.sunColor.a > 0.5) {
      let lVec = uFrame.pointLightPos.xyz - in.worldPos;
      let dist = max(length(lVec), 1e-5);
      let lDir = lVec / dist;
      var atten = 1.0;
      if (uFrame.pointLightPos.w > 0.0) {
        let ratio = clamp(1.0 - pow(dist / uFrame.pointLightPos.w, 4.0), 0.0, 1.0);
        atten = pow(ratio, max(uFrame.pointLightColor.a, 0.0001));
      } else if (uFrame.pointLightColor.a > 0.0) {
        atten = 1.0 / (pow(dist, uFrame.pointLightColor.a) + 1.0);
      }
      if (uFrame.spotParams.y > 0.5) {
        let angleCos = dot(lDir, normalize(uFrame.spotLightDir.xyz));
        atten = atten * smoothstep(uFrame.spotLightDir.w, uFrame.spotParams.x, angleCos);
      }
      totalLight = totalLight + uFrame.pointLightColor.rgb * max(dot(n, lDir), 0.0) * atten;
    }
    color = albedo * totalLight;
  }

  let fogMode = uFrame.ambientSky.a;
  if (fogMode > 1.5) {
    let d = uFrame.cameraPos.w * in.fogDist;
    let fogFactor = clamp(1.0 - exp(-d * d), 0.0, 1.0);
    color = mix(color, uFrame.fogColor.rgb, fogFactor);
  } else if (fogMode > 0.5) {
    let fogFactor = clamp(
      (in.fogDist - uFrame.cameraPos.w) / max(1.0, uFrame.sunDir.w - uFrame.cameraPos.w),
      0.0,
      1.0
    );
    color = mix(color, uFrame.fogColor.rgb, fogFactor);
  }

  return vec4<f32>(color, uFrame.baseColor.a);
}
`;

interface CachedGeometryGPU {
  vertexBuffer: GPUBufferLike;
  indexBuffer: GPUBufferLike | null;
  indexFormat: 'uint16' | 'uint32';
  indexCount: number;
  vertexCount: number;
  posVersion: number;
  normVersion: number;
  colorVersion: number;
  indexVersion: number;
}

interface CachedInstanceGPU {
  matrixBuffer: GPUBufferLike;
  colorBuffer: GPUBufferLike;
  matrixVersion: number;
  colorVersion: number;
  capacity: number;
}

type PrimitiveTopology = 'triangle-list' | 'line-list' | 'line-strip' | 'point-list';
type CullMode = 'back' | 'front' | 'none';

const _projScreenMatrix = new Matrix4();
const _webgpuViewProj = new Matrix4();
// Maps WebGL clip space z in [-1, 1] -> WebGPU clip space z in [0, 1]
const _webglToWebgpuClip = new Matrix4().set(
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 0.5, 0.5,
  0, 0, 0, 1,
);
const _frustum = new Frustum();
const _sphere = new Sphere();
const _camPos = new Vector3();
const _tmpVec = new Vector3();
const _tmpTarget = new Vector3();

function createFallbackCanvas(): HTMLCanvasElement {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = 300;
    canvas.height = 150;
    return canvas;
  }
  return {
    width: 300,
    height: 150,
    style: { width: '', height: '' },
    getContext: () => null,
  } as unknown as HTMLCanvasElement;
}

/**
 * Checks whether the current runtime exposes the WebGPU API (`navigator.gpu`).
 */
export function isWebGPUSupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  const gpu = (navigator as unknown as GPUNavigatorLike).gpu;
  return Boolean(gpu && typeof gpu.requestAdapter === 'function');
}

export class WebGPURenderer {
  readonly isWebGPURenderer = true;
  readonly domElement: HTMLCanvasElement;
  readonly info: WebGPUInfo;
  readonly capabilities = {
    isWebGPU: true,
    computeShaders: true,
    indirectDraw: true,
  };

  compute: WebGPUCompute | null = null;
  sunDirection = new Vector3(0.45, 0.82, 0.36).normalize();
  autoClear = true;

  private _device: GPUDeviceLike | null = null;
  private _context: GPUCanvasContextLike | null = null;
  private _format = 'bgra8unorm';
  private _shaderModule: unknown = null;
  private _pipeline: GPURenderPipelineLike | null = null;
  private _pipelines = new Map<string, GPURenderPipelineLike>();
  private _depthTexture: GPUTextureLike | null = null;
  private _uniformBuffers: GPUBufferLike[] = [];
  private _fallbackInstanceMatrixBuffer: GPUBufferLike | null = null;
  private _fallbackInstanceColorBuffer: GPUBufferLike | null = null;
  private _geometryCache = new WeakMap<BufferGeometry, CachedGeometryGPU>();
  private _trackedGeometries = new Set<CachedGeometryGPU>();
  private _instanceCache = new WeakMap<RenderableObjectLike, CachedInstanceGPU>();
  private _trackedInstances = new Set<CachedInstanceGPU>();

  // GPU frustum culling compute kernel & reusable buffers
  private _cullKernel: WebGPUComputeKernel | null = null;
  private _cullUniformBuf: GPUBufferLike | null = null;
  private _cullBoundsBuf: GPUBufferLike | null = null;
  private _cullArgsBuf: GPUBufferLike | null = null;
  private _cullCapacity = 0;

  private _width: number;
  private _height: number;
  private _pixelRatio = 1;
  private _clearColor = new Color(0x87ceeb);
  private _clearAlpha = 1;
  private _initialized = false;
  private _disposed = false;
  private readonly _params: WebGPURendererParameters;

  // 80 floats = 320 bytes (fits cleanly inside 512-byte uniform buffer)
  private readonly _uniformScratch = new Float32Array(80);
  private readonly _drawQueue: RenderableObjectLike[] = [];
  private readonly _lightsQueue: LightLike[] = [];

  constructor(parameters: WebGPURendererParameters = {}) {
    this._params = parameters;
    this.domElement = parameters.canvas ?? createFallbackCanvas();
    this._width = this.domElement.width || 300;
    this._height = this.domElement.height || 150;

    const infoRender = { frame: 0, calls: 0, triangles: 0, culled: 0 };
    const infoMemory = { geometries: 0, buffers: 0 };
    this.info = {
      memory: infoMemory,
      render: infoRender,
      autoReset: true,
      reset() {
        infoRender.calls = 0;
        infoRender.triangles = 0;
        infoRender.culled = 0;
      },
    };
  }

  get isInitialized(): boolean {
    return this._initialized;
  }

  getDevice(): GPUDeviceLike | null {
    return this._device;
  }

  /** Returns the last converted WebGPU clip-space view-projection matrix (useful for tests/debugging). */
  getLastViewProjectionMatrix(target = new Matrix4()): Matrix4 {
    return target.copy(_webgpuViewProj);
  }

  async init(): Promise<boolean> {
    if (this._initialized) return true;
    if (this._disposed) return false;

    const nav = typeof navigator !== 'undefined' ? (navigator as unknown as GPUNavigatorLike) : null;
    let device = this._params.device ?? null;

    if (!device) {
      if (!nav?.gpu || typeof nav.gpu.requestAdapter !== 'function') {
        return false;
      }
      const adapter = await nav.gpu.requestAdapter({
        powerPreference: this._params.powerPreference ?? 'high-performance',
      });
      if (!adapter) return false;
      device = await adapter.requestDevice();
      if (!device) return false;
    }

    const context =
      this._params.context ??
      (typeof this.domElement.getContext === 'function'
        ? (this.domElement.getContext('webgpu') as unknown as GPUCanvasContextLike | null)
        : null);

    if (!context) return false;

    const format =
      this._params.format ??
      (nav?.gpu && typeof nav.gpu.getPreferredCanvasFormat === 'function'
        ? nav.gpu.getPreferredCanvasFormat()
        : 'bgra8unorm');

    context.configure({
      device,
      format,
      alphaMode: this._params.alpha ? 'premultiplied' : 'opaque',
    });

    const shaderModule = device.createShaderModule({
      code: VOXEL_SURFACE_WGSL,
      label: 'voxl-webgpu-surface',
    });

    this._device = device;
    this._context = context;
    this._format = format;
    this._shaderModule = shaderModule;
    this._pipeline = this._getOrCreatePipeline('triangle-list', 'back', false, true);

    // 1-element fallback storage buffers for non-instanced draws
    const identityMat = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ]);
    this._fallbackInstanceMatrixBuffer = device.createBuffer({
      size: 64,
      usage: GPUBufferUsageFlags.STORAGE | GPUBufferUsageFlags.COPY_DST,
      label: 'voxl-webgpu-fallback-inst-mat',
    });
    device.queue.writeBuffer(this._fallbackInstanceMatrixBuffer, 0, identityMat);
    this.info.memory.buffers++;

    const whiteColor = new Float32Array([1, 1, 1, 1]);
    this._fallbackInstanceColorBuffer = device.createBuffer({
      size: 16,
      usage: GPUBufferUsageFlags.STORAGE | GPUBufferUsageFlags.COPY_DST,
      label: 'voxl-webgpu-fallback-inst-col',
    });
    device.queue.writeBuffer(this._fallbackInstanceColorBuffer, 0, whiteColor);
    this.info.memory.buffers++;

    this.compute = new WebGPUCompute(device);
    this._recreateDepthTexture();
    this._initialized = true;
    return true;
  }

  private _getOrCreatePipeline(
    topology: PrimitiveTopology,
    cullMode: CullMode,
    transparent: boolean,
    depthWrite: boolean,
  ): GPURenderPipelineLike {
    const key = `${topology}:${cullMode}:${transparent ? 1 : 0}:${depthWrite ? 1 : 0}`;
    const existing = this._pipelines.get(key);
    if (existing) return existing;

    const device = this._device!;
    const target: Record<string, unknown> = { format: this._format };
    if (transparent) {
      target.blend = {
        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      };
    }

    const pipeline = device.createRenderPipeline({
      label: `voxl-webgpu-pipeline-${key}`,
      layout: 'auto',
      vertex: {
        module: this._shaderModule,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 36, // 9 floats: pos(3) + normal(3) + color(3)
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x3' },
            ],
          },
        ],
      },
      fragment: {
        module: this._shaderModule,
        entryPoint: 'fs_main',
        targets: [target],
      },
      primitive: {
        topology,
        cullMode: topology === 'triangle-list' ? cullMode : 'none',
        frontFace: 'ccw',
      },
      depthStencil: {
        depthWriteEnabled: depthWrite,
        depthCompare: 'less',
        format: 'depth24plus',
      },
    }) as GPURenderPipelineLike;

    this._pipelines.set(key, pipeline);
    return pipeline;
  }

  private _recreateDepthTexture(): void {
    if (!this._device) return;
    if (this._depthTexture) {
      this._depthTexture.destroy();
      this._depthTexture = null;
    }
    const w = Math.max(1, Math.floor(this._width * this._pixelRatio));
    const h = Math.max(1, Math.floor(this._height * this._pixelRatio));
    this._depthTexture = this._device.createTexture({
      size: [w, h, 1],
      format: 'depth24plus',
      usage: 0x10, // GPUTextureUsage.RENDER_ATTACHMENT
      label: 'voxl-webgpu-depth',
    }) as GPUTextureLike;
  }

  setPixelRatio(value: number): void {
    if (!Number.isFinite(value) || value <= 0) return;
    this._pixelRatio = value;
    this.setSize(this._width, this._height, false);
  }

  getPixelRatio(): number {
    return this._pixelRatio;
  }

  setSize(width: number, height: number, updateStyle = true): void {
    this._width = Math.max(1, Math.floor(width));
    this._height = Math.max(1, Math.floor(height));
    const bufferW = Math.max(1, Math.floor(this._width * this._pixelRatio));
    const bufferH = Math.max(1, Math.floor(this._height * this._pixelRatio));
    this.domElement.width = bufferW;
    this.domElement.height = bufferH;
    if (updateStyle && this.domElement.style) {
      this.domElement.style.width = `${this._width}px`;
      this.domElement.style.height = `${this._height}px`;
    }
    if (this._initialized) {
      this._recreateDepthTexture();
    }
  }

  getSize(target: Vector2): Vector2 {
    return target.set(this._width, this._height);
  }

  setClearColor(color: ColorRepresentation, alpha = 1): void {
    this._clearColor.set(color);
    this._clearAlpha = alpha;
  }

  private _ensureUniformBuffer(slot: number): GPUBufferLike {
    if (slot < this._uniformBuffers.length) {
      return this._uniformBuffers[slot];
    }
    const device = this._device!;
    const buffer = device.createBuffer({
      size: 512,
      usage: GPUBufferUsageFlags.UNIFORM | GPUBufferUsageFlags.COPY_DST,
      label: `voxl-webgpu-uniform-${slot}`,
    });
    this._uniformBuffers.push(buffer);
    this.info.memory.buffers++;
    return buffer;
  }

  private _uploadInstances(object: RenderableObjectLike): CachedInstanceGPU | null {
    const matAttr = object.instanceMatrix;
    const count = Math.max(0, object.count ?? 0);
    if (!matAttr || count === 0) return null;

    const device = this._device!;
    const colAttr = object.instanceColor;
    const matVer = matAttr.version ?? 0;
    const colVer = colAttr?.version ?? -1;
    const existing = this._instanceCache.get(object);

    if (existing && existing.capacity >= count) {
      if (existing.matrixVersion !== matVer) {
        const src = matAttr.array as Float32Array;
        device.queue.writeBuffer(existing.matrixBuffer, 0, src.subarray(0, count * 16));
        existing.matrixVersion = matVer;
      }
      if (colAttr && existing.colorVersion !== colVer) {
        const padded = new Float32Array(count * 4);
        const src = colAttr.array;
        for (let i = 0; i < count; i++) {
          padded[i * 4] = src[i * 3];
          padded[i * 4 + 1] = src[i * 3 + 1];
          padded[i * 4 + 2] = src[i * 3 + 2];
          padded[i * 4 + 3] = 1;
        }
        device.queue.writeBuffer(existing.colorBuffer, 0, padded);
        existing.colorVersion = colVer;
      }
      return existing;
    }

    if (existing) {
      existing.matrixBuffer.destroy();
      existing.colorBuffer.destroy();
      this.info.memory.buffers = Math.max(0, this.info.memory.buffers - 2);
      this._trackedInstances.delete(existing);
    }

    const matBytes = Math.max(64, count * 64);
    const matrixBuffer = device.createBuffer({
      size: matBytes,
      usage: GPUBufferUsageFlags.STORAGE | GPUBufferUsageFlags.COPY_DST,
      label: 'voxl-webgpu-inst-mat',
    });
    const matSrc = matAttr.array as Float32Array;
    device.queue.writeBuffer(matrixBuffer, 0, matSrc.subarray(0, count * 16));
    this.info.memory.buffers++;

    const colBytes = Math.max(16, count * 16);
    const colorBuffer = device.createBuffer({
      size: colBytes,
      usage: GPUBufferUsageFlags.STORAGE | GPUBufferUsageFlags.COPY_DST,
      label: 'voxl-webgpu-inst-col',
    });
    const padded = new Float32Array(count * 4);
    if (colAttr) {
      const src = colAttr.array;
      for (let i = 0; i < count; i++) {
        padded[i * 4] = src[i * 3];
        padded[i * 4 + 1] = src[i * 3 + 1];
        padded[i * 4 + 2] = src[i * 3 + 2];
        padded[i * 4 + 3] = 1;
      }
    } else {
      padded.fill(1);
    }
    device.queue.writeBuffer(colorBuffer, 0, padded);
    this.info.memory.buffers++;

    const rec: CachedInstanceGPU = {
      matrixBuffer,
      colorBuffer,
      matrixVersion: matVer,
      colorVersion: colVer,
      capacity: count,
    };
    this._instanceCache.set(object, rec);
    this._trackedInstances.add(rec);
    return rec;
  }

  private _uploadGeometry(geometry: BufferGeometry): CachedGeometryGPU | null {
    const posAttr = geometry.attributes.position;
    if (!posAttr || posAttr.count === 0) return null;

    const normAttr = geometry.attributes.normal;
    const colorAttr = geometry.attributes.color;
    const idxAttr = geometry.index;

    const existing = this._geometryCache.get(geometry);
    const normVer = normAttr ? normAttr.version : -1;
    const colorVer = colorAttr ? colorAttr.version : -1;
    const idxVer = idxAttr ? idxAttr.version : -1;
    if (
      existing &&
      existing.posVersion === posAttr.version &&
      existing.normVersion === normVer &&
      existing.colorVersion === colorVer &&
      existing.indexVersion === idxVer
    ) {
      return existing;
    }

    if (existing) {
      existing.vertexBuffer.destroy();
      this.info.memory.buffers = Math.max(0, this.info.memory.buffers - 1);
      if (existing.indexBuffer) {
        existing.indexBuffer.destroy();
        this.info.memory.buffers = Math.max(0, this.info.memory.buffers - 1);
      }
      this._trackedGeometries.delete(existing);
    }

    const device = this._device!;
    const count = posAttr.count;

    // Interleave pos(3) + normal(3) + color(3) into tightly packed Float32Array
    const interleaved = new Float32Array(count * 9);
    const posArr = posAttr.array;
    const normArr = normAttr?.array;
    const colorArr = colorAttr?.array;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const o = i * 9;
      interleaved[o] = posArr[i3];
      interleaved[o + 1] = posArr[i3 + 1];
      interleaved[o + 2] = posArr[i3 + 2];

      if (normArr) {
        interleaved[o + 3] = normArr[i3];
        interleaved[o + 4] = normArr[i3 + 1];
        interleaved[o + 5] = normArr[i3 + 2];
      } else {
        interleaved[o + 3] = 0;
        interleaved[o + 4] = 1;
        interleaved[o + 5] = 0;
      }

      if (colorArr) {
        interleaved[o + 6] = colorArr[i3];
        interleaved[o + 7] = colorArr[i3 + 1];
        interleaved[o + 8] = colorArr[i3 + 2];
      } else {
        interleaved[o + 6] = 1;
        interleaved[o + 7] = 1;
        interleaved[o + 8] = 1;
      }
    }

    const vertexBuffer = device.createBuffer({
      size: Math.max(16, (interleaved.byteLength + 3) & ~3),
      usage: GPUBufferUsageFlags.VERTEX | GPUBufferUsageFlags.COPY_DST,
      label: 'voxl-webgpu-vbo',
    });
    device.queue.writeBuffer(vertexBuffer, 0, interleaved);
    this.info.memory.buffers++;

    let indexBuffer: GPUBufferLike | null = null;
    let indexFormat: 'uint16' | 'uint32' = 'uint16';
    let indexCount = 0;

    if (idxAttr && idxAttr.count > 0) {
      indexCount = idxAttr.count;
      const isUint32 = idxAttr.array instanceof Uint32Array;
      indexFormat = isUint32 ? 'uint32' : 'uint16';
      const typedIdx = isUint32
        ? (idxAttr.array as Uint32Array)
        : idxAttr.array instanceof Uint16Array
          ? idxAttr.array
          : new Uint16Array(idxAttr.array);
      const byteSize = Math.max(4, (typedIdx.byteLength + 3) & ~3);
      indexBuffer = device.createBuffer({
        size: byteSize,
        usage: GPUBufferUsageFlags.INDEX | GPUBufferUsageFlags.COPY_DST,
        label: 'voxl-webgpu-ibo',
      });
      if (typedIdx.byteLength === byteSize) {
        device.queue.writeBuffer(indexBuffer, 0, typedIdx);
      } else {
        const padded = new Uint8Array(byteSize);
        padded.set(new Uint8Array(typedIdx.buffer, typedIdx.byteOffset, typedIdx.byteLength));
        device.queue.writeBuffer(indexBuffer, 0, padded);
      }
      this.info.memory.buffers++;
    }

    const record: CachedGeometryGPU = {
      vertexBuffer,
      indexBuffer,
      indexFormat,
      indexCount,
      vertexCount: count,
      posVersion: posAttr.version,
      normVersion: normVer,
      colorVersion: colorVer,
      indexVersion: idxVer,
    };
    this._geometryCache.set(geometry, record);
    this._trackedGeometries.add(record);
    this.info.memory.geometries = this._trackedGeometries.size;
    return record;
  }

  /**
   * GPU-driven chunk frustum + distance culling via `VOXEL_FRUSTUM_CULL_WGSL`.
   * Accepts a packed Float32Array of 8 floats per chunk (`minX, minY, minZ, indexCount, maxX, maxY, maxZ, firstIndex`),
   * dispatches the WebGPU compute shader, and returns the indirect draw arguments storage buffer.
   */
  cullChunksGPU(
    chunkBounds: Float32Array,
    camera: RenderCameraLike,
    maxDistance = 10000,
  ): GPUBufferLike | null {
    if (!this._initialized || !this.compute) return null;
    const chunkCount = Math.floor(chunkBounds.length / 8);
    if (chunkCount <= 0) return null;

    if (!this._cullKernel) {
      this._cullKernel = this.compute.createKernel(
        VOXEL_FRUSTUM_CULL_WGSL,
        'main',
        'voxl-webgpu-frustum-cull',
      );
      this._cullUniformBuf = this.compute.createUniformBuffer(128, 'voxl-cull-uniforms');
    }

    if (chunkCount > this._cullCapacity) {
      if (this._cullBoundsBuf) this.compute.destroyBuffer(this._cullBoundsBuf);
      if (this._cullArgsBuf) this.compute.destroyBuffer(this._cullArgsBuf);
      this._cullCapacity = chunkCount;
      this._cullBoundsBuf = this.compute.createStorageBuffer(
        chunkCount * 8 * 4,
        0,
        'voxl-cull-bounds',
      );
      this._cullArgsBuf = this.compute.createStorageBuffer(
        chunkCount * 5 * 4,
        GPUBufferUsageFlags.INDIRECT,
        'voxl-cull-indirect-args',
      );
    }

    _projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreenMatrix);
    _camPos.setFromMatrixPosition(camera.matrixWorld);

    const uniformData = new ArrayBuffer(128);
    const f32 = new Float32Array(uniformData);
    const u32 = new Uint32Array(uniformData);
    for (let p = 0; p < 6; p++) {
      const plane = _frustum.planes[p];
      f32[p * 4] = plane.normal.x;
      f32[p * 4 + 1] = plane.normal.y;
      f32[p * 4 + 2] = plane.normal.z;
      f32[p * 4 + 3] = plane.constant;
    }
    f32[24] = _camPos.x;
    f32[25] = _camPos.y;
    f32[26] = _camPos.z;
    f32[27] = maxDistance * maxDistance;
    u32[28] = chunkCount;

    this.compute.writeBuffer(this._cullUniformBuf!, f32);
    this.compute.writeBuffer(this._cullBoundsBuf!, chunkBounds.subarray(0, chunkCount * 8));

    this.compute.dispatch(
      this._cullKernel,
      [
        { binding: 0, resource: { buffer: this._cullUniformBuf! } },
        { binding: 1, resource: { buffer: this._cullBoundsBuf! } },
        { binding: 2, resource: { buffer: this._cullArgsBuf! } },
      ],
      Math.ceil(chunkCount / 64),
    );

    return this._cullArgsBuf;
  }

  private _collectScene(object: Object3D): void {
    if (!object.visible) return;
    const maybeLight = object as LightLike;
    if (maybeLight.isLight) {
      this._lightsQueue.push(maybeLight);
    } else {
      const renderable = object as RenderableObjectLike;
      if (
        (renderable.isMesh ||
          renderable.isSprite ||
          renderable.isLine ||
          renderable.isLineSegments ||
          renderable.isPoints) &&
        renderable.geometry &&
        renderable.material
      ) {
        if (object.frustumCulled) {
          const geo = renderable.geometry;
          if (geo.boundingSphere === null) geo.computeBoundingSphere();
          if (geo.boundingSphere !== null) {
            _sphere.copy(geo.boundingSphere).applyMatrix4(object.matrixWorld);
            if (!_frustum.intersectsSphere(_sphere)) {
              this.info.render.culled++;
              return;
            }
          }
        }
        this._drawQueue.push(renderable);
      }
    }
    const children = object.children;
    for (let i = 0; i < children.length; i++) {
      this._collectScene(children[i]);
    }
  }

  render(scene: Scene, camera: RenderCameraLike): void {
    if (!this._initialized || !this._device || !this._context || !this._pipeline || !this._depthTexture) {
      return;
    }

    if (this.info.autoReset) {
      this.info.reset();
    }
    this.info.render.frame++;

    if (scene.matrixWorldAutoUpdate) scene.updateMatrixWorld();
    if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld();

    // Extract frustum in camera's native clip space before converting z to WebGPU [0, 1]
    _projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreenMatrix);
    if (camera.coordinateSystem === WebGPUCoordinateSystem) {
      _webgpuViewProj.copy(_projScreenMatrix);
    } else {
      _webgpuViewProj.multiplyMatrices(_webglToWebgpuClip, _projScreenMatrix);
    }
    _camPos.setFromMatrixPosition(camera.matrixWorld);

    this._drawQueue.length = 0;
    this._lightsQueue.length = 0;
    this._collectScene(scene);

    // Resolve scene lights (falling back to default sun/sky lighting if scene has no lights)
    let ambR = 0, ambG = 0, ambB = 0;
    let skyR = 0, skyG = 0, skyB = 0;
    let gndR = 0, gndG = 0, gndB = 0;
    let hasDir = false, hasHemi = false, hasAmb = false;
    let dirX = this.sunDirection.x, dirY = this.sunDirection.y, dirZ = this.sunDirection.z;
    let dirR = 0.95, dirG = 0.90, dirB = 0.80;
    let hasPointOrSpot = 0;
    let ptX = 0, ptY = 0, ptZ = 0, ptDist = 0, ptDecay = 2;
    let ptR = 0, ptG = 0, ptB = 0;
    let isSpot = 0, spotDirX = 0, spotDirY = 1, spotDirZ = 0, spotConeCos = 0.5, spotPenumbraCos = 0.5;

    for (let i = 0; i < this._lightsQueue.length; i++) {
      const l = this._lightsQueue[i];
      const intensity = l.intensity ?? 1;
      if (l.isAmbientLight) {
        hasAmb = true;
        ambR += l.color.r * intensity;
        ambG += l.color.g * intensity;
        ambB += l.color.b * intensity;
      } else if (l.isHemisphereLight) {
        hasHemi = true;
        skyR += l.color.r * intensity;
        skyG += l.color.g * intensity;
        skyB += l.color.b * intensity;
        if (l.groundColor) {
          gndR += l.groundColor.r * intensity;
          gndG += l.groundColor.g * intensity;
          gndB += l.groundColor.b * intensity;
        }
      } else if (l.isDirectionalLight && !hasDir) {
        hasDir = true;
        _tmpVec.setFromMatrixPosition(l.matrixWorld);
        if (l.target) {
          _tmpTarget.setFromMatrixPosition(l.target.matrixWorld);
          _tmpVec.sub(_tmpTarget);
        }
        if (_tmpVec.lengthSq() > 1e-10) _tmpVec.normalize();
        dirX = _tmpVec.x;
        dirY = _tmpVec.y;
        dirZ = _tmpVec.z;
        dirR = l.color.r * intensity;
        dirG = l.color.g * intensity;
        dirB = l.color.b * intensity;
      } else if ((l.isPointLight || l.isSpotLight) && !hasPointOrSpot) {
        hasPointOrSpot = 1;
        _tmpVec.setFromMatrixPosition(l.matrixWorld);
        ptX = _tmpVec.x;
        ptY = _tmpVec.y;
        ptZ = _tmpVec.z;
        ptR = l.color.r * intensity;
        ptG = l.color.g * intensity;
        ptB = l.color.b * intensity;
        ptDist = l.distance ?? 0;
        ptDecay = l.decay ?? 2;
        if (l.isSpotLight) {
          isSpot = 1;
          if (l.target) {
            _tmpTarget.setFromMatrixPosition(l.target.matrixWorld);
            _tmpVec.sub(_tmpTarget);
          }
          if (_tmpVec.lengthSq() > 1e-10) _tmpVec.normalize();
          spotDirX = _tmpVec.x;
          spotDirY = _tmpVec.y;
          spotDirZ = _tmpVec.z;
          const angle = l.angle ?? Math.PI / 3;
          const penumbra = Math.max(0, Math.min(1, l.penumbra ?? 0));
          spotConeCos = Math.cos(angle);
          spotPenumbraCos = Math.cos(angle * (1 - penumbra));
        }
      }
    }

    if (!hasAmb && !hasHemi && !hasDir && !hasPointOrSpot) {
      // Preserve bright default voxel lighting when scene has no explicit light objects
      skyR = 0.48; skyG = 0.56; skyB = 0.66;
      gndR = 0.28; gndG = 0.31; gndB = 0.36;
    } else {
      skyR += ambR; skyG += ambG; skyB += ambB;
      gndR += ambR; gndG += ambG; gndB += ambB;
      if (!hasDir) {
        dirR = 0; dirG = 0; dirB = 0;
      }
    }

    const bgColor =
      scene.background && (scene.background as Color).isColor
        ? (scene.background as Color)
        : this._clearColor;

    const fog = scene.fog as (Partial<Fog> & Partial<FogExp2>) | null;
    let fogMode = 0;
    let fogParam0 = 50;
    let fogFar = 300;
    const fogR = fog?.color?.r ?? bgColor.r;
    const fogG = fog?.color?.g ?? bgColor.g;
    const fogB = fog?.color?.b ?? bgColor.b;
    if (fog && fog.color) {
      if (fog.isFogExp2) {
        fogMode = 2;
        fogParam0 = fog.density ?? 0.00025;
      } else {
        fogMode = 1;
        fogParam0 = fog.near ?? 50;
        fogFar = fog.far ?? 300;
      }
    }

    const encoder = this._device.createCommandEncoder({ label: 'voxl-webgpu-frame' });
    const colorView = this._context.getCurrentTexture().createView();
    const depthView = this._depthTexture.createView();

    const pass = encoder.beginRenderPass({
      label: 'voxl-webgpu-main-pass',
      colorAttachments: [
        {
          view: colorView,
          clearValue: {
            r: bgColor.r,
            g: bgColor.g,
            b: bgColor.b,
            a: this._clearAlpha,
          },
          loadOp: this.autoClear ? 'clear' : 'load',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    }) as GPURenderPassEncoderLike;

    const u = this._uniformScratch;
    const vp = _webgpuViewProj.elements;
    for (let j = 0; j < 16; j++) u[j] = vp[j];

    let activePipeline: GPURenderPipelineLike | null = null;

    for (let i = 0; i < this._drawQueue.length; i++) {
      const obj = this._drawQueue[i];
      const mat = (Array.isArray(obj.material) ? obj.material[0] : obj.material) as
        | (Material & {
            color?: Color;
            opacity?: number;
            isMeshBasicMaterial?: boolean;
            isLineBasicMaterial?: boolean;
            isPointsMaterial?: boolean;
            isSpriteMaterial?: boolean;
          })
        | undefined;
      if (!mat || !mat.visible) continue;

      const geo = obj.geometry!;
      const gpuGeo = this._uploadGeometry(geo);
      if (!gpuGeo) continue;

      const instances = obj.isInstancedMesh ? Math.max(0, obj.count ?? 0) : 1;
      if (instances === 0) continue;

      let instBufs: CachedInstanceGPU | null = null;
      if (obj.isInstancedMesh) {
        instBufs = this._uploadInstances(obj);
        if (!instBufs) continue;
      }

      const topology: PrimitiveTopology = obj.isLineSegments
        ? 'line-list'
        : obj.isLine
          ? 'line-strip'
          : obj.isPoints
            ? 'point-list'
            : 'triangle-list';
      const cullMode: CullMode =
        mat.side === DoubleSide ? 'none' : mat.side === BackSide ? 'front' : 'back';
      const pipeline = this._getOrCreatePipeline(
        topology,
        cullMode,
        Boolean(mat.transparent),
        mat.depthWrite !== false,
      );
      if (pipeline !== activePipeline) {
        pass.setPipeline(pipeline);
        activePipeline = pipeline;
      }

      const m = obj.matrixWorld.elements;
      for (let j = 0; j < 16; j++) u[16 + j] = m[j];

      u[32] = _camPos.x;
      u[33] = _camPos.y;
      u[34] = _camPos.z;
      u[35] = fogParam0;

      u[36] = dirX;
      u[37] = dirY;
      u[38] = dirZ;
      u[39] = fogFar;

      u[40] = dirR;
      u[41] = dirG;
      u[42] = dirB;
      u[43] = hasPointOrSpot;

      u[44] = skyR;
      u[45] = skyG;
      u[46] = skyB;
      u[47] = mat.fog !== false ? fogMode : 0;

      u[48] = gndR;
      u[49] = gndG;
      u[50] = gndB;
      u[51] = instBufs ? 1 : 0;

      u[52] = mat.color ? mat.color.r : 1;
      u[53] = mat.color ? mat.color.g : 1;
      u[54] = mat.color ? mat.color.b : 1;
      u[55] = mat.opacity ?? 1;

      u[56] = fogR;
      u[57] = fogG;
      u[58] = fogB;
      u[59] = mat.alphaTest ?? 0;

      u[60] = ptX;
      u[61] = ptY;
      u[62] = ptZ;
      u[63] = ptDist;

      u[64] = ptR;
      u[65] = ptG;
      u[66] = ptB;
      u[67] = ptDecay;

      u[68] = spotDirX;
      u[69] = spotDirY;
      u[70] = spotDirZ;
      u[71] = spotConeCos;

      const isUnlit = Boolean(
        mat.isLineBasicMaterial || mat.isPointsMaterial || mat.isSpriteMaterial,
      );
      u[72] = spotPenumbraCos;
      u[73] = isSpot;
      u[74] = isUnlit ? 0 : 1;
      u[75] = instBufs && obj.instanceColor ? 1 : 0;

      const uniformBuffer = this._ensureUniformBuffer(i);
      this._device.queue.writeBuffer(uniformBuffer, 0, u);

      const bindGroup = this._device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          {
            binding: 1,
            resource: { buffer: instBufs ? instBufs.matrixBuffer : this._fallbackInstanceMatrixBuffer! },
          },
          {
            binding: 2,
            resource: { buffer: instBufs ? instBufs.colorBuffer : this._fallbackInstanceColorBuffer! },
          },
        ],
        label: `voxl-webgpu-bg-${i}`,
      });

      pass.setBindGroup(0, bindGroup);
      pass.setVertexBuffer(0, gpuGeo.vertexBuffer);

      const dr = geo.drawRange;
      if (gpuGeo.indexBuffer && gpuGeo.indexCount > 0) {
        const start = Math.max(0, Math.min(gpuGeo.indexCount, dr.start));
        const end = Math.max(start, Math.min(gpuGeo.indexCount, dr.start + dr.count));
        const drawCount = end - start;
        if (drawCount === 0) continue;
        pass.setIndexBuffer(gpuGeo.indexBuffer, gpuGeo.indexFormat);
        pass.drawIndexed(drawCount, instances, start, 0, 0);
        if (topology === 'triangle-list') {
          this.info.render.triangles += Math.floor((drawCount / 3) * instances);
        }
      } else {
        const start = Math.max(0, Math.min(gpuGeo.vertexCount, dr.start));
        const end = Math.max(start, Math.min(gpuGeo.vertexCount, dr.start + dr.count));
        const drawCount = end - start;
        if (drawCount === 0) continue;
        pass.draw(drawCount, instances, start, 0);
        if (topology === 'triangle-list') {
          this.info.render.triangles += Math.floor((drawCount / 3) * instances);
        }
      }
      this.info.render.calls++;
    }

    pass.end();
    this._device.queue.submit([encoder.finish()]);
    this._drawQueue.length = 0;
    this._lightsQueue.length = 0;
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._initialized = false;
    this.compute?.dispose();
    this.compute = null;
    this._cullKernel = null;
    this._cullUniformBuf = null;
    this._cullBoundsBuf = null;
    this._cullArgsBuf = null;
    this._cullCapacity = 0;
    for (const rec of this._trackedGeometries) {
      rec.vertexBuffer.destroy();
      rec.indexBuffer?.destroy();
    }
    this._trackedGeometries.clear();
    for (const inst of this._trackedInstances) {
      inst.matrixBuffer.destroy();
      inst.colorBuffer.destroy();
    }
    this._trackedInstances.clear();
    for (const buf of this._uniformBuffers) {
      buf.destroy();
    }
    this._uniformBuffers.length = 0;
    this._fallbackInstanceMatrixBuffer?.destroy();
    this._fallbackInstanceMatrixBuffer = null;
    this._fallbackInstanceColorBuffer?.destroy();
    this._fallbackInstanceColorBuffer = null;
    this._depthTexture?.destroy();
    this._depthTexture = null;
    this._pipelines.clear();
    this._shaderModule = null;
    this._context?.unconfigure?.();
    this._context = null;
    this._device = null;
    this._pipeline = null;
    this.info.memory.geometries = 0;
    this.info.memory.buffers = 0;
  }
}

export interface CreateBestRendererOptions extends WebGLRendererParameters {
  /** Attempt WebGPU first and fall back to WebGL2 if unavailable (default: true) */
  preferWebGPU?: boolean;
  /** Optional injected WebGPU device/context for testing */
  webgpuDevice?: GPUDeviceLike;
  webgpuContext?: GPUCanvasContextLike;
}

export type BestRendererResult =
  | { backend: 'webgpu'; renderer: WebGPURenderer }
  | { backend: 'webgl2'; renderer: WebGLRenderer };

/**
 * Automatically selects the highest-performance graphics backend supported by
 * the browser: initializes WebGPU when `preferWebGPU` is enabled and available,
 * and seamlessly falls back to WebGLRenderer (WebGL2) otherwise.
 */
export async function createBestRenderer(
  options: CreateBestRendererOptions = {},
): Promise<BestRendererResult> {
  const preferWebGPU = options.preferWebGPU !== false;
  if (preferWebGPU && (options.webgpuDevice || isWebGPUSupported())) {
    try {
      const gpuRenderer = new WebGPURenderer({
        canvas: options.canvas,
        powerPreference:
          options.powerPreference === 'low-power' ? 'low-power' : 'high-performance',
        antialias: options.antialias,
        alpha: options.alpha,
        device: options.webgpuDevice,
        context: options.webgpuContext,
      });
      const ok = await gpuRenderer.init();
      if (ok) {
        return { backend: 'webgpu', renderer: gpuRenderer };
      }
      gpuRenderer.dispose();
    } catch {
      // Fall through cleanly to WebGL2
    }
  }

  return {
    backend: 'webgl2',
    renderer: new WebGLRenderer(options),
  };
}
