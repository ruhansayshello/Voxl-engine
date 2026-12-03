# VOXL Engine

Standalone, zero-dependency TypeScript WebGL2 & WebGPU voxel rendering engine extracted cleanly into `src/engine/`.

## Architecture

Everything in the engine is exported from a single entry point:

```ts
import * as Voxl from './src/engine';
```

### Core Modules (`src/engine/`)

| Module | Exports & Responsibilities |
| :--- | :--- |
| `src/engine/math/` | `Vector2`, `Vector3`, `Vector4`, `Matrix3`, `Matrix4`, `Quaternion`, `Euler`, `Color`, `Box3`, `Sphere`, `Plane`, `Ray`, `Frustum` (bulk `cullChunkArray`), `MathUtils` |
| `src/engine/core/` | `Object3D`, `Group`, `Mesh`, `BufferGeometry`, `BufferAttribute`, `InstancedBufferAttribute`, `Clock`, `EventDispatcher` |
| `src/engine/cameras/` | `Camera`, `PerspectiveCamera`, `OrthographicCamera` |
| `src/engine/lights/` | `AmbientLight`, `HemisphereLight`, `DirectionalLight`, `PointLight`, `SpotLight` |
| `src/engine/geometries/` | `BoxGeometry`, `PlaneGeometry`, `SphereGeometry`, `CylinderGeometry`, `ConeGeometry`, `RingGeometry`, `TorusGeometry`, `EdgesGeometry` |
| `src/engine/materials/` | `Material`, `MeshBasicMaterial`, `MeshLambertMaterial`, `MeshStandardMaterial`, `MeshPhysicalMaterial`, `MeshPhongMaterial`, `ShaderMaterial`, `LineBasicMaterial`, `PointsMaterial`, `SpriteMaterial` |
| `src/engine/objects/` | `InstancedMesh` (with FIFO `recycleInstance`), `Line`, `LineSegments`, `Points`, `Sprite`, `GridHelper`, `Raycaster` |
| `src/engine/scenes/` | `Scene`, `Fog`, `FogExp2` |
| `src/engine/textures/` | `Texture`, `CanvasTexture`, `DataTexture`, `DepthTexture` |
| `src/engine/renderers/` | `WebGLRenderer` (WebGL2 state-cached backend, VAO caching, Early-Z front-to-back chunk sorting, scale-space multi-pass RTE), `WebGLRenderTarget`, `WebGPURenderer`, `WebGPUCompute` |
| `src/engine/postprocessing/` | `EffectComposer`, `RenderPass`, `ShaderPass`, `OutputPass`, `CopyShader`, `FullScreenQuad` |
| `src/engine/voxel/` | `buildVoxelChunkGeometry`, `raycastVoxels` (3D DDA), `ChunkBatchRenderer` (1-draw-call merged terrain), `GPUChunkCuller`, `HorizonOcclusionCuller`, `VoxelPotatoShader` |
| `src/engine/world/` | `VoxelWorld` (Structure-of-Arrays chunk, rigid-body, debris, and event tables with optional `SharedArrayBuffer` surface slabs) |
| `src/engine/perf/` | `PerfProfiler`, `DynamicResolutionScaler` |
| `src/engine/ui/` | `Signal`, `createSignal`, `createComputed`, `el`, `UILifecycleScope`, `InGameHud`, `projectWorldToScreen` |

## Development & Tests

```bash
# Start VOXL Engine Usage Guide & live preview on port 3000
npm run dev

# Build production bundle
npm run build

# Typecheck
npm run lint

# Run all engine and docs unit tests
npm test
```
