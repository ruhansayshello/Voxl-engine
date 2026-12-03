export type EngineModuleCategory =
  | 'all'
  | 'voxel'
  | 'render'
  | 'scene'
  | 'ui'
  | 'math'
  | 'perf';

export interface CategoryOption {
  id: EngineModuleCategory;
  label: string;
}

export interface EngineModuleDoc {
  id: string;
  name: string;
  path: string;
  category: Exclude<EngineModuleCategory, 'all'>;
  summary: string;
  exports: string[];
  snippet: string;
}

export interface QuickStartStep {
  number: string;
  title: string;
  description: string;
  code: string;
}

export interface ArchitectureLayerDoc {
  number: string;
  title: string;
  summary: string;
  highlights: string;
}

export const ENGINE_CATEGORIES: readonly CategoryOption[] = [
  { id: 'all', label: 'All' },
  { id: 'voxel', label: 'Voxel' },
  { id: 'render', label: 'Render' },
  { id: 'scene', label: 'Scene' },
  { id: 'ui', label: 'UI' },
  { id: 'math', label: 'Math' },
  { id: 'perf', label: 'Perf' },
];

export const QUICK_START_STEPS: readonly QuickStartStep[] = [
  {
    number: '01',
    title: 'Initialize the Renderer & Scene',
    description:
      'Import directly from @voxl (or ./src/engine). Create a WebGL2 renderer, scene, perspective camera, and balanced key/hemisphere lights.',
    code: `import {
  Scene,
  PerspectiveCamera,
  WebGLRenderer,
  HemisphereLight,
  DirectionalLight,
  Color,
  ACESFilmicToneMapping,
} from '@voxl';

const renderer = new WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);

const scene = new Scene();
scene.background = new Color(0x0f1722);

const camera = new PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 300);
camera.position.set(26, 20, 26);
camera.lookAt(8, 6, 8);

scene.add(new HemisphereLight(0x9ec5fe, 0x24303f, 0.85));
const sun = new DirectionalLight(0xfff1d6, 1.35);
sun.position.set(24, 38, 18);
scene.add(sun);`,
  },
  {
    number: '02',
    title: 'Store Voxels in VoxelWorld & Mesh Chunks',
    description:
      'Use VoxelWorld for flat Structure-of-Arrays chunk storage, then call buildVoxelChunkGeometry to produce face-culled geometry with smooth 4-sample vertex ambient occlusion.',
    code: `import {
  VoxelWorld,
  encodeChunkId,
  buildVoxelChunkGeometry,
  VOXEL_MAT_GRASS,
  VOXEL_MAT_STONE,
} from '@voxl';

const world = new VoxelWorld({ chunkX: 16, chunkY: 32, chunkZ: 16 });
world.acquireChunkSlot(encodeChunkId(0, 0), 0, 0, 0);

for (let x = 2; x < 14; x++) {
  for (let z = 2; z < 14; z++) {
    world.setVoxel(x, 0, z, 2); // Stone base
    world.setVoxel(x, 1, z, 1); // Grass top
  }
}

const palette = {
  1: { color: 0x62aa4a, topColor: 0x72be56, shaderMatId: VOXEL_MAT_GRASS },
  2: { color: 0x7e8894, shaderMatId: VOXEL_MAT_STONE },
};

const chunkGeo = buildVoxelChunkGeometry({
  getVoxel: (x, y, z) => world.getVoxel(x, y, z),
  originX: 0, originY: 0, originZ: 0,
  sizeX: 16, sizeY: 32, sizeZ: 16,
  palette,
  bakeAO: true,
});`,
  },
  {
    number: '03',
    title: 'Batch Terrain in One Draw Call & Render',
    description:
      'Feed meshed chunks into ChunkBatchRenderer with VoxelPotatoShader (or MeshLambertMaterial) to frustum-cull and merge visible terrain into a single GPU draw call.',
    code: `import { ChunkBatchRenderer, createVoxelPotatoMaterial } from '@voxl';

const batcher = new ChunkBatchRenderer({
  maxVertexCount: 131072,
  material: createVoxelPotatoMaterial({
    fogEnabled: true,
    fogColor: 0x0f1722,
    fogNear: 35,
    fogFar: 110,
  }),
});

batcher.addChunk({
  id: '0,0',
  geometry: chunkGeo,
  position: { x: 0, y: 0, z: 0 },
});
scene.add(batcher.mesh);

function frame() {
  batcher.update(null, camera, renderer, scene);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
frame();`,
  },
];

export const ENGINE_API_MODULES: readonly EngineModuleDoc[] = [
  {
    id: 'voxel-world',
    name: 'VoxelWorld (SoA)',
    path: 'src/engine/world/VoxelWorld.ts',
    category: 'voxel',
    summary:
      'Structure-of-Arrays flat TypedArray tables for chunks, voxel damage, rigid bodies, instanced debris, and event queues with optional SharedArrayBuffer surface slabs.',
    exports: [
      'VoxelWorld',
      'encodeChunkId',
      'getActiveVoxelWorld',
      'setActiveVoxelWorld',
    ],
    snippet: `import { VoxelWorld, encodeChunkId } from '@voxl';

const world = new VoxelWorld({ chunkX: 16, chunkY: 32, chunkZ: 16, maxDebris: 1000 });
world.acquireChunkSlot(encodeChunkId(0, 0), 0, 0, 0);
world.setVoxel(4, 8, 4, 3);
world.damageVoxel(4, 8, 4, 120, 'explosion');`,
  },
  {
    id: 'voxel-mesher',
    name: 'VoxelMesher & DDA Raycaster',
    path: 'src/engine/voxel/VoxelMesher.ts',
    category: 'voxel',
    summary:
      'Face-culled voxel chunk mesher with 4-sample smooth vertex ambient occlusion, anisotropic quad diagonal flipping, LOD stamping, and 3D DDA voxel picking.',
    exports: ['buildVoxelChunkGeometry', 'raycastVoxels'],
    snippet: `import { buildVoxelChunkGeometry, raycastVoxels } from '@voxl';

const geo = buildVoxelChunkGeometry({
  getVoxel: (x, y, z) => world.getVoxel(x, y, z),
  originX: 0, originY: 0, originZ: 0,
  sizeX: 16, sizeY: 32, sizeZ: 16,
  palette,
  bakeAO: true,
});

const hit = raycastVoxels(cameraPos, rayDir, 64, (x, y, z) => world.getVoxel(x, y, z));`,
  },
  {
    id: 'chunk-batch-renderer',
    name: 'ChunkBatchRenderer',
    path: 'src/engine/voxel/ChunkBatchRenderer.ts',
    category: 'voxel',
    summary:
      'Frustum-culls chunks and merges visible chunk geometry into pre-allocated dynamic GPU buffers with tight bufferSubData ranges, rendering terrain in one draw call.',
    exports: ['ChunkBatchRenderer'],
    snippet: `import { ChunkBatchRenderer, createVoxelPotatoMaterial } from '@voxl';

const batcher = new ChunkBatchRenderer({
  maxVertexCount: 262144,
  material: createVoxelPotatoMaterial({ fogEnabled: true }),
});
batcher.addChunk({ id: '0,0', geometry, position: { x: 0, y: 0, z: 0 } });
batcher.update(null, camera, renderer, scene);`,
  },
  {
    id: 'voxel-potato-shader',
    name: 'VoxelPotatoShader, Shadows & Light Volumes',
    path: 'src/engine/voxel/VoxelPotatoShader.ts',
    category: 'voxel',
    summary:
      'Single-pass stylized voxel shader, event-driven VoxelSilhouetteShadows, and zero-raymarch SilhouetteLightVolumes (volumetric GodRayShaftMesh sunbeams, stained-glass floor projection, and 1-bounce fake GI).',
    exports: [
      'createVoxelPotatoMaterial',
      'createDefaultVoxelMaterialPalette',
      'setVoxelMaterialPaletteEntry',
      'VoxelSilhouetteShadows',
      'SilhouetteLightVolumes',
      'GodRayShaftMesh',
      'VOXEL_GRAPHICS_PRESETS',
    ],
    snippet: `import { createVoxelPotatoMaterial, setVoxelMaterialPaletteEntry, VOXEL_MAT_METAL } from '@voxl';

const material = createVoxelPotatoMaterial({
  fogEnabled: true,
  fogColor: 0x162230,
  fogNear: 45,
  fogFar: 145,
});
setVoxelMaterialPaletteEntry(material, VOXEL_MAT_METAL, 0xcbd7e4, 0.95, 0.85, 1.65);`,
  },
  {
    id: 'gpu-horizon-cullers',
    name: 'GPUChunkCuller & HorizonOcclusionCuller',
    path: 'src/engine/voxel/GPUChunkCuller.ts',
    category: 'voxel',
    summary:
      'WebGL2 Transform Feedback hardware frustum culler with automatic CPU fallback, paired with a horizon occlusion culler that skips low chunks hidden behind ridges.',
    exports: ['GPUChunkCuller', 'HorizonOcclusionCuller'],
    snippet: `import { GPUChunkCuller, HorizonOcclusionCuller } from '@voxl';

const gpuCuller = new GPUChunkCuller(renderer.context);
const horizonCuller = new HorizonOcclusionCuller({ minCullDistance: 32 });`,
  },
  {
    id: 'webgl-renderer',
    name: 'WebGLRenderer (WebGL2 Backend)',
    path: 'src/engine/renderers/WebGLRenderer.ts',
    category: 'render',
    summary:
      'State-mirrored WebGL2 backend with VAO caching, per-material program caches, Early-Z front-to-back terrain sorting, scale-space multi-pass RTE, and depth pre-pass.',
    exports: ['WebGLRenderer', 'WebGLRenderTarget'],
    snippet: `import { WebGLRenderer, ACESFilmicToneMapping } from '@voxl';

const renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = ACESFilmicToneMapping;
renderer.render(scene, camera);`,
  },
  {
    id: 'webgpu-renderer',
    name: 'WebGPURenderer & WebGPUCompute',
    path: 'src/engine/renderers/webgpu/WebGPURenderer.ts',
    category: 'render',
    summary:
      'WGSL surface renderer and compute pipeline for GPU frustum culling and DDA raymarching, with createBestRenderer automatic capability detection.',
    exports: ['WebGPURenderer', 'WebGPUCompute', 'createBestRenderer'],
    snippet: `import { createBestRenderer } from '@voxl';

const { renderer, backend } = await createBestRenderer({ canvas });
console.log('Initialized backend:', backend); // 'webgpu' | 'webgl2'`,
  },
  {
    id: 'postprocessing',
    name: 'EffectComposer Post-Processing',
    path: 'src/engine/postprocessing/EffectComposer.ts',
    category: 'render',
    summary:
      'Zero-per-frame-allocation ping-pong framebuffer pipeline supporting RenderPass, custom ShaderPass filters, OutputPass, disabled-pass skipping, and blitFramebuffer.',
    exports: ['EffectComposer', 'RenderPass', 'ShaderPass', 'OutputPass', 'CopyShader'],
    snippet: `import { EffectComposer, RenderPass, ShaderPass, OutputPass } from '@voxl';

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
composer.addPass(new ShaderPass(customVignetteShader));
composer.addPass(new OutputPass());
composer.render();`,
  },
  {
    id: 'scene-graph-objects',
    name: 'Scene Graph, Instancing & Lights',
    path: 'src/engine/core/Object3D.ts',
    category: 'scene',
    summary:
      'Hierarchical Object3D/Group/Mesh/Scene graph with Fog, Perspective/Orthographic cameras, Directional/Hemisphere/Point lights, and FIFO-recycled InstancedMesh.',
    exports: [
      'Scene',
      'Object3D',
      'Group',
      'Mesh',
      'InstancedMesh',
      'PerspectiveCamera',
      'DirectionalLight',
      'HemisphereLight',
      'Fog',
    ],
    snippet: `import { Scene, InstancedMesh, BoxGeometry, MeshLambertMaterial } from '@voxl';

const scene = new Scene();
const debrisMesh = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshLambertMaterial(), 512);
debrisMesh.setMaxCount(512);
scene.add(debrisMesh);`,
  },
  {
    id: 'materials-textures',
    name: 'Materials & Textures',
    path: 'src/engine/materials/index.ts',
    category: 'scene',
    summary:
      'Built-in MeshBasic, MeshLambert, MeshStandard, MeshPhysical, LineBasic, Points, Sprite, and custom GLSL ShaderMaterial with Texture, CanvasTexture, DataTexture, and DepthTexture.',
    exports: [
      'MeshLambertMaterial',
      'MeshStandardMaterial',
      'ShaderMaterial',
      'LineBasicMaterial',
      'CanvasTexture',
      'DataTexture',
    ],
    snippet: `import { LineSegments, EdgesGeometry, BoxGeometry, LineBasicMaterial } from '@voxl';

const wire = new LineSegments(
  new EdgesGeometry(new BoxGeometry(1.02, 1.02, 1.02)),
  new LineBasicMaterial({ color: 0x38bdf8 }),
);`,
  },
  {
    id: 'voxl-native-ui',
    name: 'Native UI Engine & InGameHud',
    path: 'src/engine/ui/index.ts',
    category: 'ui',
    summary:
      'Zero-dependency O(1) reactive Signal system, retained-mode DOM builder, and 3D-to-2D camera-projected InGameHud synchronized with the render loop.',
    exports: [
      'Signal',
      'createSignal',
      'createComputed',
      'el',
      'UILifecycleScope',
      'InGameHud',
      'projectWorldToScreen',
    ],
    snippet: `import { createSignal, el, InGameHud, Vector3 } from '@voxl';

const fpsSignal = createSignal('60 FPS');
const readout = el('span', { className: 'hud-fps' }, fpsSignal);
const hud = new InGameHud();
hud.setMarker({ id: 'tower', label: 'Watchtower', worldPosition: new Vector3(12, 14, 12) });
hud.syncWithCamera(camera, width, height);`,
  },
  {
    id: 'math-spatial',
    name: 'Math & Spatial Primitives',
    path: 'src/engine/math/index.ts',
    category: 'math',
    summary:
      'Zero-dependency 3D math library including Vector2/3/4 (with int32 voxel packing), Matrix3/4, Quaternion, Euler, Color, Box3, Sphere, Plane, Ray, and bulk Frustum culling.',
    exports: [
      'Vector3',
      'Matrix4',
      'Quaternion',
      'Color',
      'Frustum',
      'Box3',
      'Sphere',
      'Ray',
      'MathUtils',
    ],
    snippet: `import { Frustum, Matrix4 } from '@voxl';

const frustum = new Frustum();
const projScreen = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
frustum.setFromProjectionMatrix(projScreen);
const visibleIndices = frustum.cullChunkArray(chunkRecords);`,
  },
  {
    id: 'perf-profiler',
    name: 'PerfProfiler & DynamicResolutionScaler',
    path: 'src/engine/perf/PerfProfiler.ts',
    category: 'perf',
    summary:
      'Zero-allocation rolling frame-time, draw-call, triangle, physics, and meshing profiler alongside an automatic GPU frame-time dynamic resolution scaler.',
    exports: ['PerfProfiler', 'perfProfiler', 'DynamicResolutionScaler'],
    snippet: `import { perfProfiler, DynamicResolutionScaler } from '@voxl';

perfProfiler.beginFrame();
// ... step simulation & render ...
perfProfiler.endFrame({ frameDeltaMs, renderMs, visibleChunks });
const snap = perfProfiler.getSnapshot();`,
  },
];

export const ARCHITECTURE_LAYERS: readonly ArchitectureLayerDoc[] = [
  {
    number: '01',
    title: 'Math & Spatial Core',
    summary:
      'Allocation-conscious vectors, matrices, quaternions, bounding volumes, and bulk frustum culling.',
    highlights: 'src/engine/math · src/engine/constants.ts',
  },
  {
    number: '02',
    title: 'Scene Graph & Renderers',
    summary:
      'Object3D hierarchy, cameras, lights, materials, textures, WebGL2 & WebGPU backends, and EffectComposer.',
    highlights: 'src/engine/core · renderers · postprocessing',
  },
  {
    number: '03',
    title: 'Voxel World & Meshing',
    summary:
      'Structure-of-Arrays chunk tables, AO face-culled mesher, 3D DDA raycaster, horizon/GPU cullers, and 1-draw-call batching.',
    highlights: 'src/engine/world · src/engine/voxel',
  },
  {
    number: '04',
    title: 'Profiling & Native UI',
    summary:
      'Rolling frame-time profiler, dynamic resolution scaling, reactive Signals, DOM builder, and world-projected HUD.',
    highlights: 'src/engine/perf · src/engine/ui',
  },
];

export function filterApiModules(
  modules: readonly EngineModuleDoc[],
  category: EngineModuleCategory,
  query: string
): EngineModuleDoc[] {
  const normalizedQuery = query.trim().toLowerCase();

  return modules.filter((mod) => {
    if (category !== 'all' && mod.category !== category) {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }
    const searchable = [
      mod.name,
      mod.path,
      mod.category,
      mod.summary,
      ...mod.exports,
    ]
      .join(' ')
      .toLowerCase();

    return searchable.includes(normalizedQuery);
  });
}
