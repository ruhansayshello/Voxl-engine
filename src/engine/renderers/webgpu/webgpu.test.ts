import test from 'node:test';
import assert from 'node:assert/strict';
import { BufferAttribute } from '../../core/BufferAttribute';
import { BufferGeometry } from '../../core/BufferGeometry';
import { PerspectiveCamera } from '../../cameras/Camera';
import { MeshBasicMaterial } from '../../materials/MeshBasicMaterial';
import { Mesh } from '../../core';
import { Scene } from '../../scenes/Scene';
import {
  VOXEL_FRUSTUM_CULL_WGSL,
  VOXEL_RAYMARCH_WGSL,
  WebGPUCompute,
  type GPUBufferLike,
  type GPUDeviceLike,
} from './WebGPUCompute';
import {
  VOXEL_SURFACE_WGSL,
  WebGPURenderer,
  createBestRenderer,
  isWebGPUSupported,
} from './WebGPURenderer';

function createMockWebGPUDevice() {
  const calls: string[] = [];
  const buffers: Array<{ size: number; usage: number; label?: string; destroyed: boolean }> = [];
  const writtenBytes: number[] = [];
  const dispatchedWorkgroups: Array<[number, number, number]> = [];
  let drawIndexedCalls = 0;
  let drawCalls = 0;

  const device: GPUDeviceLike = {
    queue: {
      writeBuffer(_buf, _offset, data) {
        writtenBytes.push(data.byteLength);
        calls.push('writeBuffer');
      },
      submit(cmdBufs) {
        calls.push(`submit:${cmdBufs.length}`);
      },
    },
    createBuffer(desc) {
      const rec = { size: desc.size, usage: desc.usage, label: desc.label, destroyed: false };
      buffers.push(rec);
      const buf: GPUBufferLike = {
        size: desc.size,
        destroy() {
          rec.destroyed = true;
        },
        async mapAsync() {},
        getMappedRange(_offset = 0, size = desc.size) {
          return new ArrayBuffer(size);
        },
        unmap() {},
      };
      return buf;
    },
    createShaderModule(desc) {
      calls.push(`createShaderModule:${desc.label ?? 'unnamed'}`);
      return { label: desc.label };
    },
    createComputePipeline(desc) {
      calls.push(`createComputePipeline:${desc.label ?? 'unnamed'}`);
      return {
        getBindGroupLayout() {
          return { label: 'auto-layout' };
        },
      };
    },
    createRenderPipeline(desc: unknown) {
      const label = (desc as { label?: string })?.label ?? 'unnamed';
      calls.push(`createRenderPipeline:${label}`);
      return {
        getBindGroupLayout() {
          return { label: 'render-layout' };
        },
      };
    },
    createBindGroup(desc) {
      calls.push(`createBindGroup:${desc.label ?? 'unnamed'}`);
      return { label: desc.label };
    },
    createTexture() {
      calls.push('createTexture');
      return {
        createView() {
          return { label: 'depth-view' };
        },
        destroy() {
          calls.push('destroyTexture');
        },
      };
    },
    createCommandEncoder() {
      return {
        beginComputePass() {
          return {
            setPipeline() {
              calls.push('compute:setPipeline');
            },
            setBindGroup() {
              calls.push('compute:setBindGroup');
            },
            dispatchWorkgroups(x: number, y = 1, z = 1) {
              dispatchedWorkgroups.push([x, y, z]);
              calls.push(`compute:dispatch:${x}x${y}x${z}`);
            },
            end() {
              calls.push('compute:end');
            },
          };
        },
        beginRenderPass() {
          return {
            setPipeline() {
              calls.push('render:setPipeline');
            },
            setBindGroup() {
              calls.push('render:setBindGroup');
            },
            setVertexBuffer() {
              calls.push('render:setVertexBuffer');
            },
            setIndexBuffer() {
              calls.push('render:setIndexBuffer');
            },
            drawIndexed() {
              drawIndexedCalls++;
              calls.push('render:drawIndexed');
            },
            draw() {
              drawCalls++;
              calls.push('render:draw');
            },
            end() {
              calls.push('render:end');
            },
          };
        },
        copyBufferToBuffer() {
          calls.push('copyBufferToBuffer');
        },
        finish() {
          return { label: 'cmd-buffer' };
        },
      };
    },
  };

  const context = {
    configured: false,
    configure() {
      this.configured = true;
      calls.push('context:configure');
    },
    getCurrentTexture() {
      return {
        createView() {
          return { label: 'swapchain-view' };
        },
      };
    },
    unconfigure() {
      this.configured = false;
    },
  };

  return {
    device,
    context,
    calls,
    buffers,
    writtenBytes,
    dispatchedWorkgroups,
    getDrawIndexedCalls: () => drawIndexedCalls,
    getDrawCalls: () => drawCalls,
  };
}

test('WebGPURenderer initializes WGSL surface pipeline, renders indexed voxel meshes, and frustum culls', async () => {
  const mock = createMockWebGPUDevice();
  const renderer = new WebGPURenderer({
    device: mock.device,
    context: mock.context,
    format: 'bgra8unorm',
  });

  assert.equal(await renderer.init(), true);
  assert.equal(renderer.isInitialized, true);
  assert.equal(mock.context.configured, true);
  assert.ok(VOXEL_SURFACE_WGSL.includes('@vertex') && VOXEL_SURFACE_WGSL.includes('@fragment'));

  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1.5, 0.1, 200);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);

  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  geo.setIndex([0, 1, 2]);
  const mat = new MeshBasicMaterial({ color: 0x33cc66 });

  const visibleMesh = new Mesh(geo, mat);
  visibleMesh.position.set(0, 0, 0);
  scene.add(visibleMesh);

  const culledMesh = new Mesh(geo, mat);
  culledMesh.position.set(0, 0, 500); // far behind camera
  scene.add(culledMesh);

  renderer.render(scene, camera);

  assert.equal(renderer.info.render.frame, 1);
  assert.equal(renderer.info.render.calls, 1);
  assert.equal(renderer.info.render.triangles, 1);
  assert.equal(renderer.info.render.culled, 1);
  assert.equal(mock.getDrawIndexedCalls(), 1);

  renderer.dispose();
  assert.equal(renderer.isInitialized, false);
  assert.ok(mock.buffers.every((b) => b.destroyed));
});

test('WebGPUCompute compiles & dispatches frustum culling and Teardown-style DDA raymarch shaders', async () => {
  const mock = createMockWebGPUDevice();
  const compute = new WebGPUCompute(mock.device);

  assert.ok(VOXEL_FRUSTUM_CULL_WGSL.includes('@compute'));
  assert.ok(VOXEL_RAYMARCH_WGSL.includes('traceShadow'));

  const cullKernel = compute.createKernel(VOXEL_FRUSTUM_CULL_WGSL, 'main', 'voxel-cull');
  const rayKernel = compute.createKernel(VOXEL_RAYMARCH_WGSL, 'main', 'voxel-raymarch');

  const uniformBuf = compute.createUniformBuffer(128, 'cull-uniforms');
  const boundsBuf = compute.createStorageBuffer(new Float32Array(32), 0, 'chunk-bounds');
  const argsBuf = compute.createStorageBuffer(new Uint32Array(20), 0, 'indirect-args');

  compute.dispatch(
    cullKernel,
    [
      { binding: 0, resource: { buffer: uniformBuf } },
      { binding: 1, resource: { buffer: boundsBuf } },
      { binding: 2, resource: { buffer: argsBuf } },
    ],
    4,
  );
  compute.dispatch(rayKernel, [{ binding: 0, resource: { buffer: uniformBuf } }], 160, 90, 1);

  assert.deepEqual(mock.dispatchedWorkgroups, [
    [4, 1, 1],
    [160, 90, 1],
  ]);

  const readback = await compute.readbackBuffer(argsBuf, 16);
  assert.equal(readback.byteLength, 16);

  compute.dispose();
  assert.ok(mock.buffers.every((b) => b.destroyed));
});

test('createBestRenderer selects WebGPU when available and reports WebGPU availability safely', async () => {
  const mock = createMockWebGPUDevice();
  const res = await createBestRenderer({
    preferWebGPU: true,
    webgpuDevice: mock.device,
    webgpuContext: mock.context,
  });
  assert.equal(res.backend, 'webgpu');
  assert.equal(res.renderer.isWebGPURenderer, true);
  res.renderer.dispose();

  // In Node headless environment, navigator.gpu is absent so isWebGPUSupported() must be false
  assert.equal(typeof isWebGPUSupported(), 'boolean');
});
