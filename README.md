# voxljs (`@voxl`)

**Zero-dependency TypeScript WebGL2 & WebGPU voxel game engine.**

`voxljs` is a standalone, zero-dependency 3D and voxel rendering engine built from first principles on top of raw WebGL2 and WebGPU (`navigator.gpu`). It includes greedy binary meshing, incremental sub-chunk updates, 6-channel flood-fill lighting, analytical silhouette shadows, volumetric light shafts (`SilhouetteLightVolumes`), swept AABB voxel physics, spatial WebAudio, and deterministic client-server multiplayer.

---

## Installation

```bash
npm install voxljs
```

```ts
import * as Voxl from 'voxljs';
```

Tree-shakable named imports are also supported (`"sideEffects": false`):

```ts
import {
  Scene,
  PerspectiveCamera,
  WebGLRenderer,
  VoxelWorld,
  VoxelMesher,
  VoxelSilhouetteShadows,
  SilhouetteLightVolumes,
  VoxelPhysics,
} from 'voxljs';
```

---

## Zero-Dependency Architecture

- **0 runtime dependencies**: Pure TypeScript compiled to native ES2022 modules (`dist/index.js` + `dist/index.d.ts`).
- **Dual Backend (`WebGLRenderer` & `WebGPURenderer`)**: Raw WebGL2 state machine with VAO caching, UBOs, instanced rendering, and automatic WGSL compute/render pipeline path when WebGPU is available.
- **Data-Oriented Voxel Pipeline**:
  - Contiguous `Uint8Array` / `Uint16Array` flat 3D arrays (`16×16×16` sub-chunks) for L1/L2 cache locality.
  - Binary greedy face merging with per-vertex ambient occlusion, 4-bit sun + RGB blocklight packing, and zero-allocation buffer pooling.
  - Analytical **`VoxelSilhouetteShadows`** & **`SilhouetteLightVolumes`**: Event-driven silhouette edge projection, volumetric god-ray shafts, and 1-bounce floor GI cards without expensive shadow maps or per-pixel raymarching.

---

## Measured Benchmarks

| Subsystem / Hardware | Measured Performance | Notes |
| :--- | :--- | :--- |
| **Sub-Chunk Greedy Meshing** | **`1.13 ms`** | `16×16×16` sub-chunk rebuild with AO & 6-channel lighting |
| **Partial GPU Buffer Update** | **`0.007 ms`** | Localized `gl.bufferSubData` sub-slice upload on block edit |
| **Intel Pentium (Integrated GPU)** | **`59 FPS`** | Balanced preset, silhouette shadows + greedy chunk batching |
| **Intel Core i5 (Integrated GPU)** | **`450 FPS`** | Uncapped frame rate on standard voxel terrain scene |

---

## Quick Start

```ts
import * as Voxl from 'voxljs';

// 1. Create renderer, scene, and camera
const canvas = document.querySelector('canvas')!;
const renderer = new Voxl.WebGLRenderer({ canvas, antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);

const scene = new Voxl.Scene();
const camera = new Voxl.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.1, 500);
camera.position.set(16, 24, 32);
camera.lookAt(new Voxl.Vector3(8, 8, 8));

// 2. Populate a 16x16x16 voxel chunk and build a greedy mesh
const chunk = new Voxl.VoxelChunk(16);
for (let x = 0; x < 16; x++) {
  for (let z = 0; z < 16; z++) {
    const height = 4 + Math.floor(Math.sin(x * 0.35) * 2 + Math.cos(z * 0.35) * 2);
    for (let y = 0; y < height; y++) {
      chunk.set(x, y, z, y === height - 1 ? 2 : 1);
    }
  }
}

const geometry = Voxl.VoxelMesher.buildChunkGeometry(chunk, (id) =>
  id === 2 ? [0.28, 0.72, 0.34] : [0.48, 0.44, 0.4]
);
const material = new Voxl.LambertMaterial({ vertexColors: true });
const terrainMesh = new Voxl.Mesh(geometry, material);
scene.add(terrainMesh);

// 3. Render loop
function animate() {
  requestAnimationFrame(animate);
  renderer.render(scene, camera);
}
animate();
```

---

## Scripts

- `npm run dev` — Start the interactive docs, benchmark suite, and micro-voxel sandbox on `http://localhost:3000`
- `npm run build:lib` — Compile `src/engine` into `./dist` (`index.js`, `index.d.ts`, and sourcemaps)
- `npm test` — Run the full engine & world mesher unit test suite
- `npm run lint` — Type-check the repository with `tsc --noEmit`

---

## License

[MIT](./LICENSE)
