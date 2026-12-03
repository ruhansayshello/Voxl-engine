/**
 * WebGPUCompute — General-Purpose WGSL Compute Pipeline & Voxel Compute Shaders
 *
 * Enables GPU-driven culling, indirect draw compaction, and Teardown-style
 * brick-grid DDA voxel raymarching on WebGPU devices without external type deps.
 */

export const GPUBufferUsageFlags = {
  MAP_READ: 0x0001,
  MAP_WRITE: 0x0002,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  INDEX: 0x0010,
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
  INDIRECT: 0x0100,
  QUERY_RESOLVE: 0x0200,
} as const;

export const GPUMapModeFlags = {
  READ: 0x0001,
  WRITE: 0x0002,
} as const;

export interface GPUBufferLike {
  size: number;
  destroy(): void;
  mapAsync?(mode: number, offset?: number, size?: number): Promise<void>;
  getMappedRange?(offset?: number, size?: number): ArrayBuffer;
  unmap?(): void;
}

export interface GPUShaderModuleLike {
  label?: string;
}

export interface GPUBindGroupLayoutLike {
  label?: string;
}

export interface GPUBindGroupLike {
  label?: string;
}

export interface GPUComputePipelineLike {
  getBindGroupLayout(index: number): GPUBindGroupLayoutLike;
}

export interface GPUComputePassEncoderLike {
  setPipeline(pipeline: GPUComputePipelineLike): void;
  setBindGroup(index: number, bindGroup: GPUBindGroupLike): void;
  dispatchWorkgroups(workgroupCountX: number, workgroupCountY?: number, workgroupCountZ?: number): void;
  end(): void;
}

export interface GPUCommandEncoderLike {
  beginComputePass(descriptor?: { label?: string }): GPUComputePassEncoderLike;
  beginRenderPass(descriptor: unknown): unknown;
  copyBufferToBuffer(
    source: GPUBufferLike,
    sourceOffset: number,
    destination: GPUBufferLike,
    destinationOffset: number,
    size: number,
  ): void;
  finish(): unknown;
}

export interface GPUQueueLike {
  writeBuffer(
    buffer: GPUBufferLike,
    bufferOffset: number,
    data: ArrayBufferView | ArrayBuffer,
    dataOffset?: number,
    size?: number,
  ): void;
  submit(commandBuffers: unknown[]): void;
}

export interface GPUDeviceLike {
  queue: GPUQueueLike;
  createBuffer(descriptor: {
    size: number;
    usage: number;
    mappedAtCreation?: boolean;
    label?: string;
  }): GPUBufferLike;
  createShaderModule(descriptor: { code: string; label?: string }): GPUShaderModuleLike;
  createComputePipeline(descriptor: {
    layout: 'auto' | unknown;
    compute: { module: GPUShaderModuleLike; entryPoint: string };
    label?: string;
  }): GPUComputePipelineLike;
  createBindGroup(descriptor: {
    layout: GPUBindGroupLayoutLike;
    entries: Array<{ binding: number; resource: unknown }>;
    label?: string;
  }): GPUBindGroupLike;
  createCommandEncoder(descriptor?: { label?: string }): GPUCommandEncoderLike;
  createRenderPipeline(descriptor: unknown): unknown;
  createTexture(descriptor: unknown): unknown;
  destroy?(): void;
}

/**
 * Built-in WGSL Compute Shader #1:
 * GPU Frustum + Distance Culling for Indirect Voxel Chunk Draws.
 * Evaluates 6 frustum planes against chunk AABBs in parallel and sets
 * `drawArgs[i].instanceCount = 1u` (visible) or `0u` (culled).
 */
export const VOXEL_FRUSTUM_CULL_WGSL = /* wgsl */ `
struct CullUniforms {
  planes: array<vec4<f32>, 6>,
  cameraPosMaxDistSq: vec4<f32>,
  chunkCount: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
};

struct ChunkBounds {
  minPos: vec4<f32>, // xyz = min, w = indexCount
  maxPos: vec4<f32>, // xyz = max, w = firstIndex
};

struct DrawIndexedIndirectArgs {
  indexCount: u32,
  instanceCount: u32,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};

@group(0) @binding(0) var<uniform> uCull: CullUniforms;
@group(0) @binding(1) var<storage, read> chunkBounds: array<ChunkBounds>;
@group(0) @binding(2) var<storage, read_write> drawArgs: array<DrawIndexedIndirectArgs>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= uCull.chunkCount) {
    return;
  }

  let bounds = chunkBounds[idx];
  let bMin = bounds.minPos.xyz;
  let bMax = bounds.maxPos.xyz;
  let center = 0.5 * (bMin + bMax);
  let delta = center - uCull.cameraPosMaxDistSq.xyz;
  let distSq = dot(delta, delta);

  var visible = distSq <= uCull.cameraPosMaxDistSq.w;
  if (visible) {
    for (var p: u32 = 0u; p < 6u; p = p + 1u) {
      let plane = uCull.planes[p];
      let pVertex = vec3<f32>(
        select(bMin.x, bMax.x, plane.x >= 0.0),
        select(bMin.y, bMax.y, plane.y >= 0.0),
        select(bMin.z, bMax.z, plane.z >= 0.0)
      );
      if (dot(plane.xyz, pVertex) + plane.w < 0.0) {
        visible = false;
        break;
      }
    }
  }

  drawArgs[idx].indexCount = u32(bounds.minPos.w);
  drawArgs[idx].instanceCount = select(0u, 1u, visible);
  drawArgs[idx].firstIndex = u32(bounds.maxPos.w);
  drawArgs[idx].baseVertex = 0;
  drawArgs[idx].firstInstance = idx;
}
`;

/**
 * Built-in WGSL Compute Shader #2:
 * Teardown-style Voxel DDA Raymarcher (Primary Ray + Sun Shadow Ray + Analytical Face Normals).
 * Operates on a flat 3D voxel palette grid (u32 material ID per voxel, 0 = air) and writes
 * shaded RGBA8 pixels to a 2D storage texture for ultra-high-FPS destructible voxel rendering.
 */
export const VOXEL_RAYMARCH_WGSL = /* wgsl */ `
struct RaymarchUniforms {
  invViewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,      // xyz = origin, w = maxSteps
  sunDir: vec4<f32>,         // xyz = normalized sun direction, w = shadowSteps
  gridDims: vec4<u32>,       // x, y, z = voxel grid size, w = 0
  resolution: vec4<f32>,     // x = width, y = height, z = 1/w, w = 1/h
};

@group(0) @binding(0) var<uniform> uRay: RaymarchUniforms;
@group(0) @binding(1) var<storage, read> voxelGrid: array<u32>;
@group(0) @binding(2) var<storage, read> paletteColors: array<vec4<f32>>;
@group(0) @binding(3) var outputTex: texture_storage_2d<rgba8unorm, write>;

fn sampleVoxel(p: vec3<i32>) -> u32 {
  let dims = vec3<i32>(uRay.gridDims.xyz);
  if (p.x < 0 || p.y < 0 || p.z < 0 || p.x >= dims.x || p.y >= dims.y || p.z >= dims.z) {
    return 0u;
  }
  let idx = p.x + dims.x * (p.y + dims.y * p.z);
  return voxelGrid[idx];
}

fn traceShadow(origin: vec3<f32>, dir: vec3<f32>, maxSteps: i32) -> f32 {
  var cell = vec3<i32>(floor(origin));
  let stepSign = vec3<i32>(sign(dir));
  let invDir = 1.0 / select(dir, vec3<f32>(1e-6), abs(dir) < vec3<f32>(1e-6));
  let tDelta = abs(invDir);
  let nextBoundary = vec3<f32>(cell) + max(vec3<f32>(stepSign), vec3<f32>(0.0));
  var tMax = (nextBoundary - origin) * invDir;

  for (var i: i32 = 0; i < maxSteps; i = i + 1) {
    if (tMax.x < tMax.y && tMax.x < tMax.z) {
      cell.x = cell.x + stepSign.x;
      tMax.x = tMax.x + tDelta.x;
    } else if (tMax.y < tMax.z) {
      cell.y = cell.y + stepSign.y;
      tMax.y = tMax.y + tDelta.y;
    } else {
      cell.z = cell.z + stepSign.z;
      tMax.z = tMax.z + tDelta.z;
    }
    if (sampleVoxel(cell) != 0u) {
      return 0.38;
    }
  }
  return 1.0;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let width = u32(uRay.resolution.x);
  let height = u32(uRay.resolution.y);
  if (gid.x >= width || gid.y >= height) {
    return;
  }

  let uv = (vec2<f32>(gid.xy) + 0.5) * uRay.resolution.zw;
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let worldFar = uRay.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let rayDir = normalize(worldFar.xyz / worldFar.w - uRay.cameraPos.xyz);
  let rayOrigin = uRay.cameraPos.xyz;

  var cell = vec3<i32>(floor(rayOrigin));
  let stepSign = vec3<i32>(sign(rayDir));
  let invDir = 1.0 / select(rayDir, vec3<f32>(1e-6), abs(rayDir) < vec3<f32>(1e-6));
  let tDelta = abs(invDir);
  let nextBoundary = vec3<f32>(cell) + max(vec3<f32>(stepSign), vec3<f32>(0.0));
  var tMax = (nextBoundary - rayOrigin) * invDir;
  var hitNormal = vec3<f32>(0.0, 1.0, 0.0);
  var hitMat: u32 = 0u;
  var hitT: f32 = 0.0;
  let maxSteps = i32(uRay.cameraPos.w);

  for (var i: i32 = 0; i < maxSteps; i = i + 1) {
    let mat = sampleVoxel(cell);
    if (mat != 0u) {
      hitMat = mat;
      break;
    }
    if (tMax.x < tMax.y && tMax.x < tMax.z) {
      hitT = tMax.x;
      cell.x = cell.x + stepSign.x;
      tMax.x = tMax.x + tDelta.x;
      hitNormal = vec3<f32>(-f32(stepSign.x), 0.0, 0.0);
    } else if (tMax.y < tMax.z) {
      hitT = tMax.y;
      cell.y = cell.y + stepSign.y;
      tMax.y = tMax.y + tDelta.y;
      hitNormal = vec3<f32>(0.0, -f32(stepSign.y), 0.0);
    } else {
      hitT = tMax.z;
      cell.z = cell.z + stepSign.z;
      tMax.z = tMax.z + tDelta.z;
      hitNormal = vec3<f32>(0.0, 0.0, -f32(stepSign.z));
    }
  }

  // Sky gradient fallback
  let skyT = clamp(rayDir.y * 0.5 + 0.5, 0.0, 1.0);
  var outColor = mix(vec3<f32>(0.76, 0.87, 0.96), vec3<f32>(0.24, 0.52, 0.86), skyT);

  if (hitMat != 0u) {
    let baseColor = paletteColors[hitMat & 255u].rgb;
    let sunDir = normalize(uRay.sunDir.xyz);
    let ndotl = max(dot(hitNormal, sunDir), 0.0);
    let hitPos = rayOrigin + rayDir * hitT + hitNormal * 0.02;
    let shadow = select(1.0, traceShadow(hitPos, sunDir, i32(uRay.sunDir.w)), ndotl > 0.0);
    let hemi = mix(vec3<f32>(0.24, 0.28, 0.34), vec3<f32>(0.42, 0.48, 0.56), hitNormal.y * 0.5 + 0.5);
    let lit = baseColor * (hemi + vec3<f32>(1.05, 0.98, 0.88) * ndotl * shadow);
    let fogFactor = clamp(1.0 - exp(-hitT * 0.0045), 0.0, 1.0);
    outColor = mix(lit, vec3<f32>(0.76, 0.87, 0.96), fogFactor);
  }

  textureStore(outputTex, vec2<i32>(gid.xy), vec4<f32>(outColor, 1.0));
}
`;

export interface WebGPUComputeKernel {
  readonly label: string;
  readonly entryPoint: string;
  readonly pipeline: GPUComputePipelineLike;
  readonly module: GPUShaderModuleLike;
}

export class WebGPUCompute {
  private readonly device: GPUDeviceLike;
  private readonly allocatedBuffers = new Set<GPUBufferLike>();

  constructor(device: GPUDeviceLike) {
    this.device = device;
  }

  createKernel(
    wgslCode: string,
    entryPoint = 'main',
    label = 'voxl-compute-kernel',
  ): WebGPUComputeKernel {
    const module = this.device.createShaderModule({ code: wgslCode, label });
    const pipeline = this.device.createComputePipeline({
      layout: 'auto',
      compute: { module, entryPoint },
      label,
    });
    return { label, entryPoint, pipeline, module };
  }

  createStorageBuffer(
    dataOrByteLength: ArrayBufferView | number,
    extraUsage = 0,
    label = 'voxl-storage-buffer',
  ): GPUBufferLike {
    const rawBytes =
      typeof dataOrByteLength === 'number'
        ? dataOrByteLength
        : dataOrByteLength.byteLength;
    const alignedSize = Math.max(16, (rawBytes + 3) & ~3);
    const buffer = this.device.createBuffer({
      size: alignedSize,
      usage:
        GPUBufferUsageFlags.STORAGE |
        GPUBufferUsageFlags.COPY_DST |
        GPUBufferUsageFlags.COPY_SRC |
        extraUsage,
      label,
    });
    this.allocatedBuffers.add(buffer);
    if (typeof dataOrByteLength !== 'number') {
      this.device.queue.writeBuffer(buffer, 0, dataOrByteLength);
    }
    return buffer;
  }

  createUniformBuffer(
    byteLength: number,
    label = 'voxl-uniform-buffer',
  ): GPUBufferLike {
    const alignedSize = Math.max(16, (byteLength + 15) & ~15);
    const buffer = this.device.createBuffer({
      size: alignedSize,
      usage: GPUBufferUsageFlags.UNIFORM | GPUBufferUsageFlags.COPY_DST,
      label,
    });
    this.allocatedBuffers.add(buffer);
    return buffer;
  }

  writeBuffer(buffer: GPUBufferLike, data: ArrayBufferView, offset = 0): void {
    this.device.queue.writeBuffer(buffer, offset, data);
  }

  dispatch(
    kernel: WebGPUComputeKernel,
    entries: Array<{ binding: number; resource: unknown }>,
    workgroupsX: number,
    workgroupsY = 1,
    workgroupsZ = 1,
  ): void {
    const layout = kernel.pipeline.getBindGroupLayout(0);
    const bindGroup = this.device.createBindGroup({
      layout,
      entries,
      label: `${kernel.label}-bindgroup`,
    });
    const encoder = this.device.createCommandEncoder({ label: `${kernel.label}-encoder` });
    const pass = encoder.beginComputePass({ label: `${kernel.label}-pass` });
    pass.setPipeline(kernel.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(
      Math.max(1, Math.ceil(workgroupsX)),
      Math.max(1, Math.ceil(workgroupsY)),
      Math.max(1, Math.ceil(workgroupsZ)),
    );
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  async readbackBuffer(srcBuffer: GPUBufferLike, byteLength = srcBuffer.size): Promise<Uint8Array> {
    const alignedSize = Math.max(4, (byteLength + 3) & ~3);
    const staging = this.device.createBuffer({
      size: alignedSize,
      usage: GPUBufferUsageFlags.MAP_READ | GPUBufferUsageFlags.COPY_DST,
      label: 'voxl-readback-staging',
    });
    const encoder = this.device.createCommandEncoder({ label: 'voxl-readback-encoder' });
    encoder.copyBufferToBuffer(srcBuffer, 0, staging, 0, alignedSize);
    this.device.queue.submit([encoder.finish()]);

    if (typeof staging.mapAsync === 'function' && typeof staging.getMappedRange === 'function') {
      await staging.mapAsync(GPUMapModeFlags.READ, 0, alignedSize);
      const copy = new Uint8Array(staging.getMappedRange(0, alignedSize)).slice(0, byteLength);
      staging.unmap?.();
      staging.destroy();
      return copy;
    }

    staging.destroy();
    return new Uint8Array(byteLength);
  }

  destroyBuffer(buffer: GPUBufferLike): void {
    buffer.destroy();
    this.allocatedBuffers.delete(buffer);
  }

  dispose(): void {
    for (const buf of this.allocatedBuffers) {
      buf.destroy();
    }
    this.allocatedBuffers.clear();
  }
}
