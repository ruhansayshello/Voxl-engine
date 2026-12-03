import {
  ACESFilmicToneMapping,
  BoxGeometry,
  BufferGeometry,
  ChunkBatchRenderer,
  Clock,
  CloudLODSystem,
  Color,
  DirectionalLight,
  DynamicResolutionScaler,
  EdgesGeometry,
  Fog,
  Group,
  HemisphereLight,
  InGameHud,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PerspectiveCamera,
  Quaternion,
  RemoteAvatarManager,
  Scene,
  SilhouetteLightVolumes,
  SpatialAudioEngine,
  Sphere,
  UILifecycleScope,
  VOXEL_GRAPHICS_PRESETS,
  Vector3,
  VolumeWakeField,
  VoxelDeltaStore,
  VoxelNetClient,
  VoxelParticleSystem,
  VoxelSilhouetteShadows,
  VoxelWorld,
  WebGLRenderer,
  createComputed,
  createSignal,
  createVoxelPotatoMaterial,
  detectDisconnectedIslands,
  el,
  perfProfiler,
  raycastVoxels,
  sanitizePlayerName,
  sanitizeRoomId,
  type BatchableChunk,
  type NetConnectionStatus,
  type NetVoxelEdit,
  type VoxelGraphicsPresetId,
} from '../engine';
import {
  BLOCKS,
  CHUNK_X,
  CHUNK_Z,
  CLEARING_Y_OFFSET_VOXELS,
  HOTBAR_SLOTS,
  InfiniteMicroVoxelStore,
  MICRO_VOXEL_PALETTE,
  MicroVoxelPlayer,
  SKY_PRESETS,
  VOXEL_SIZE,
  createSkyDome,
} from './microVoxelWorld';
import {
  AGGRESSIVE_LOD_TIERS,
  BIOME_LABELS,
  MICRO_VOXEL_BLOCK_REGISTRY,
  ProceduralTerrain,
  VIEW_DISTANCE_PRESETS,
  buildLodTerrainTileGeometry,
  computeNestedLodLayout,
  type ActiveTileDescriptor,
  type TerrainColumnSample,
} from './proceduralTerrain';
import { WorldMesherPool } from './worldMesherPool';
import { WorldWildlifeSystem } from './worldWildlife';

export interface MicroVoxelPlaygroundController {
  dispose: () => void;
}

const MAX_DEBRIS = 120;
const INITIAL_SEED = 4207;

interface CachedLod0Chunk {
  cx: number;
  cz: number;
  geo: BufferGeometry;
  entry: BatchableChunk;
}

interface CachedLodTile {
  level: number;
  tx: number;
  tz: number;
  geo: BufferGeometry;
  entry: BatchableChunk;
}

/**
 * Mounts the infinite Minecraft-style procedural voxel sandbox with a 5-tier nested clipmap LOD:
 * - LOD 0 (5cm editable micro-voxels, 14.4m x 14.4m ring) in `nearBatcher` (1 draw call)
 * - LOD 1..4 (30cm -> 90cm -> 2.7m -> 7.2m out to ~750m) in `lodBatcher` (1 draw call)
 * - Zero-hole swap-on-ready streaming, HorizonOcclusionCuller, DynamicResolutionScaler, grounded 5cm physics + optional Flight.
 */
export function mountMicroVoxelPlayground(
  hostEl: HTMLElement,
  onExit?: () => void,
): MicroVoxelPlaygroundController {
  const scope = new UILifecycleScope();

  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';

  const overlay = document.createElement('div');
  overlay.className = 'playground-overlay';
  overlay.setAttribute('data-testid', 'micro-voxel-playground');
  hostEl.appendChild(overlay);

  const exitSandbox = () => {
    if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
      document.exitPointerLock();
    }
    onExit?.();
  };

  // 1. Renderer tuned for iGPU + DynamicResolutionScaler
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  } catch (err) {
    const fallbackExit = el(
      'button',
      { type: 'button', className: 'playground-exit-btn', onClick: exitSandbox },
      'Back to Docs',
      scope
    );
    overlay.appendChild(fallbackExit);
    const msg = el(
      'div',
      { className: 'playground-error' },
      `WebGL2 unavailable: ${err instanceof Error ? err.message : String(err)}`,
      scope
    );
    overlay.appendChild(msg);
    return {
      dispose(): void {
        document.body.style.overflow = prevOverflow;
        scope.dispose();
        overlay.remove();
      },
    };
  }

  let cachedViewportW = window.innerWidth;
  let cachedViewportH = window.innerHeight;
  const basePixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
  renderer.basePixelRatio = basePixelRatio;
  renderer.setPixelRatio(basePixelRatio);
  renderer.setSize(cachedViewportW, cachedViewportH);
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.resolutionScaler = new DynamicResolutionScaler({
    targetFrameMs: 16.6,
    minScale: 0.6,
    maxScale: 1.0,
    stepDown: 0.1,
    stepUp: 0.05,
  });
  renderer.domElement.className = 'playground-canvas';
  overlay.appendChild(renderer.domElement);

  const initialViewPreset = VIEW_DISTANCE_PRESETS[0]; // Far 750m (5 LODs)
  const initialSky = SKY_PRESETS[0];
  const scene = new Scene();
  scene.background = new Color(initialSky.horizonHex);
  scene.fog = new Fog(initialSky.horizonHex, initialViewPreset.fogNear, initialViewPreset.fogFar);

  // Extended far plane (3000m) to render LOD 4 mountain horizons AND LOD 2 horizon clouds cleanly
  const camera = new PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 3000);

  // Sun direction shared across skybox, DirectionalLight, VoxelPotatoShader, and CloudLODSystem
  const sunDir = new Vector3(...initialSky.sunDir).normalize();
  const skyDome = createSkyDome(sunDir, 2750);
  scene.add(skyDome.mesh);

  const hemiLight = new HemisphereLight(
    initialSky.hemiSkyHex,
    initialSky.hemiGroundHex,
    initialSky.hemiIntensity
  );
  scene.add(hemiLight);
  const sun = new DirectionalLight(initialSky.sunTintHex, initialSky.sunIntensity);
  sun.position.copy(sunDir).multiplyScalar(120);
  scene.add(sun);

  // 2. Wireframe Target Highlight Box (5cm 1x1 or 15cm 3x3 brush)
  const highlightGeo = new EdgesGeometry(
    new BoxGeometry(VOXEL_SIZE * 1.03, VOXEL_SIZE * 1.03, VOXEL_SIZE * 1.03)
  );
  const highlightMat = new LineBasicMaterial({ color: 0x38bdf8 });
  const highlightBox = new LineSegments(highlightGeo, highlightMat);
  highlightBox.visible = false;
  scene.add(highlightBox);

  // 3. Procedural Minecraft-Style Terrain + Infinite 5cm Store + Debris SoA World
  let currentSeed = INITIAL_SEED;
  let terrain = new ProceduralTerrain({ seed: currentSeed, includeStarterClearing: true });
  let store = new InfiniteMicroVoxelStore(terrain);
  let spawnPoint = store.getSpawnPoint();

  const debrisWorld = new VoxelWorld({
    chunkX: 16,
    chunkY: 16,
    chunkZ: 16,
    maxChunks: 1,
    maxDebris: MAX_DEBRIS,
  });

  // 3b. Generic VolumeWakeField + 3-Tier RDR2 Volumetric CloudLODSystem (3 sky draw calls)
  const wakeField = new VolumeWakeField();
  const cloudSystem = new CloudLODSystem({
    wakeField,
    seed: currentSeed,
    cloudBaseY: 64,
    scaleMultiplier: 1.0,
    windVelocity: [2.4, 0.9],
    sunDir,
    sunColor: initialSky.sunTintHex,
    shadowColor: initialSky.shadowTintHex,
    horizonColor: initialSky.horizonHex,
    fogNear: initialViewPreset.fogNear,
    fogFar: 2400,
  });
  scene.add(cloudSystem.group);

  // 3c. Living World Wildlife & Ambient Ecosystem (soaring bird flocks, deer, rabbits, butterflies, fireflies & leaves)
  const wildlife = new WorldWildlifeSystem(scene, terrain, spawnPoint);

  // 4. Shared Stylized Voxel Shader (with shockwave fog clearing) + Dual Single-Draw-Call Batchers
  const batchMat = createVoxelPotatoMaterial({
    lightDir: sunDir,
    sunTint: initialSky.sunTintHex,
    shadowTint: initialSky.shadowTintHex,
    rimColor: initialSky.rimHex,
    rimIntensity: 0.28,
    fogEnabled: true,
    fogColor: initialSky.horizonHex,
    fogNear: initialViewPreset.fogNear,
    fogFar: initialViewPreset.fogFar,
    wakeField,
  });

  // Draw Call #1: Near editable 5cm micro-voxels (LOD 0, 9x9 = 81 chunks) with slot headroom for partial bufferSubData edits & zero-hole swap
  const nearBatcher = new ChunkBatchRenderer({
    maxVertexCount: 1450000,
    material: batchMat,
    slotHeadroomRatio: 1.25,
    frustumCulled: false,
  });
  scene.add(nearBatcher.mesh);

  // Draw Call #2: Smooth distant LOD rings (LOD 1..4 -> 30cm to 7.2m out to ~750m)
  const lodBatcher = new ChunkBatchRenderer({
    maxVertexCount: 960000,
    material: batchMat,
    slotHeadroomRatio: 1.25,
    frustumCulled: false,
  });
  scene.add(lodBatcher.mesh);

  // 5. Single-Draw-Call Falling 5cm Debris (InstancedMesh)
  const debrisGeo = new BoxGeometry(VOXEL_SIZE * 0.92, VOXEL_SIZE * 0.92, VOXEL_SIZE * 0.92);
  const debrisMat = new MeshLambertMaterial({ color: 0xffffff });
  const debrisMesh = new InstancedMesh(debrisGeo, debrisMat, MAX_DEBRIS);
  debrisMesh.count = 0;
  debrisMesh.frustumCulled = false;
  scene.add(debrisMesh);

  // 5a. Single-Draw-Call Instanced GPU Particle System (dust puffs + C4 fire/smoke/sparks)
  const particleSystem = new VoxelParticleSystem({
    maxParticles: 560,
    baseSize: 0.08,
  });
  scene.add(particleSystem.mesh);

  // 5a-2. Procedural 3D Spatial Audio Engine (auto-unlocked on first gesture) + Delta World Store
  const spatialAudio = new SpatialAudioEngine({ masterVolume: 0.42 });
  const deltaStore = new VoxelDeltaStore({ prefix: 'voxl:sandbox:v1:' });
  let saveEditsTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleDeltaSave = (): void => {
    if (saveEditsTimer !== null) clearTimeout(saveEditsTimer);
    saveEditsTimer = setTimeout(() => {
      saveEditsTimer = null;
      if (!disposed) {
        deltaStore.saveEdits(`seed:${currentSeed}`, store.edits);
      }
    }, 350);
  };
  const restoreSavedEditsForSeed = (seed: number): void => {
    const saved = deltaStore.loadEdits(`seed:${seed}`);
    for (let i = 0; i < saved.length; i++) {
      const e = saved[i];
      store.setVoxel(e.x, e.y, e.z, e.blockId);
    }
  };
  restoreSavedEditsForSeed(currentSeed);

  // 5a-3. Dedicated Second-Core Web Worker Pool for 5cm Chunk & Distant LOD 1..4 Meshing
  const worldMesher = new WorldMesherPool({
    seed: currentSeed,
    includeStarterClearing: true,
  });
  if (store.edits.size > 0) {
    worldMesher.syncWorld(currentSeed, true, store.edits);
  }

  // 5a-4. Event-Driven VoxelSilhouetteShadows (coarse 30cm grid around starter clearing, zero per-frame cost when static)
  const SHADOW_GRID_STEP = 6; // 6 * 5cm = 30cm coarse voxel scale
  const SHADOW_VOXEL_SCALE = VOXEL_SIZE * SHADOW_GRID_STEP;
  const GRAPHICS_PRESET_ORDER: readonly VoxelGraphicsPresetId[] = ['balanced', 'high', 'low'];
  const graphicsPresetSig = createSignal<VoxelGraphicsPresetId>('balanced');

  const silhouetteShadows = new VoxelSilhouetteShadows({
    getVoxel: (gx, gy, gz) =>
      store.getVoxel(
        gx * SHADOW_GRID_STEP,
        CLEARING_Y_OFFSET_VOXELS + gy * SHADOW_GRID_STEP,
        gz * SHADOW_GRID_STEP,
      ),
    isSolid: (id) => id !== BLOCKS.AIR && id !== BLOCKS.WATER,
    sunDirection: sunDir,
    voxelScale: SHADOW_VOXEL_SCALE,
    worldOffset: { x: 0, y: CLEARING_Y_OFFSET_VOXELS * VOXEL_SIZE, z: 0 },
    preset: 'balanced',
    flattenCasterToGround: true,
    minCasterY: 2,
    materialOptions: {
      fogEnabled: true,
      fogNear: initialViewPreset.fogNear,
      fogFar: initialViewPreset.fogFar,
    },
  });
  silhouetteShadows.registerSlice('clearing-core', {
    originX: -12,
    originY: 0,
    originZ: -12,
    sizeX: 24,
    sizeY: 16,
    sizeZ: 24,
  });
  silhouetteShadows.update(sunDir);
  scene.add(silhouetteShadows.mesh);

  const lightVolumes = new SilhouetteLightVolumes({
    getVoxel: (gx, gy, gz) =>
      store.getVoxel(
        gx * SHADOW_GRID_STEP,
        CLEARING_Y_OFFSET_VOXELS + gy * SHADOW_GRID_STEP,
        gz * SHADOW_GRID_STEP,
      ),
    isTranslucent: (id) => id === BLOCKS.LANTERN,
    isOpaque: (id) =>
      id !== BLOCKS.AIR &&
      id !== BLOCKS.WATER &&
      id !== BLOCKS.LANTERN,
    getTranslucentColor: () => 0xfbbf24,
    sunDirection: sunDir,
    voxelScale: SHADOW_VOXEL_SCALE,
    worldOffset: { x: 0, y: CLEARING_Y_OFFSET_VOXELS * VOXEL_SIZE, z: 0 },
    preset: 'balanced',
    shaftMaterialOptions: {
      fogEnabled: true,
      fogNear: initialViewPreset.fogNear,
      fogFar: initialViewPreset.fogFar,
    },
    bounceMaterialOptions: {
      fogEnabled: true,
      fogNear: initialViewPreset.fogNear,
      fogFar: initialViewPreset.fogFar,
    },
  });
  lightVolumes.registerSlice('clearing-core', {
    originX: -12,
    originY: 0,
    originZ: -12,
    sizeX: 24,
    sizeY: 16,
    sizeZ: 24,
  });
  lightVolumes.update(sunDir, 0);
  scene.add(lightVolumes.group);

  let editRevision = 0;
  const pendingWorkerEdits: NetVoxelEdit[] = [];
  const recordVoxelEdit = (vx: number, vy: number, vz: number, blockId: number): void => {
    store.setVoxel(vx, vy, vz, blockId);
    pendingWorkerEdits.push({ x: vx, y: vy, z: vz, blockId });
    editRevision++;
    // Enqueue into VoxelSilhouetteShadows & SilhouetteLightVolumes deferred breaking queues
    const gx = Math.floor(vx / SHADOW_GRID_STEP);
    const gy = Math.floor((vy - CLEARING_Y_OFFSET_VOXELS) / SHADOW_GRID_STEP);
    const gz = Math.floor(vz / SHADOW_GRID_STEP);
    silhouetteShadows.queueVoxelEdit(gx, gy, gz);
    lightVolumes.queueVoxelEdit(gx, gy, gz);
  };
  const flushWorkerEdits = (): void => {
    if (pendingWorkerEdits.length > 0) {
      worldMesher.pushEdits(pendingWorkerEdits);
      pendingWorkerEdits.length = 0;
    }
  };

  // 5b. Single-Draw-Call Ambient Campfire Embers + Forest Fireflies (Starter Clearing)
  const AMBIENT_COUNT = 36;
  const ambientGeo = new BoxGeometry(VOXEL_SIZE * 0.42, VOXEL_SIZE * 0.42, VOXEL_SIZE * 0.42);
  const ambientMat = new MeshBasicMaterial({ color: 0xffffff });
  const ambientMesh = new InstancedMesh(ambientGeo, ambientMat, AMBIENT_COUNT);
  ambientMesh.count = AMBIENT_COUNT;
  ambientMesh.frustumCulled = false;

  // 5c. Throwable & Detonatable C4 Satchel Charges (triggers voxel craters + VolumeWakeField shockwaves!)
  interface PlantedC4Charge {
    root: Group;
    pos: Vector3;
    vel: Vector3;
    stuck: boolean;
    plantedAt: number;
  }
  const MAX_C4_CHARGES = 12;
  const c4Charges: PlantedC4Charge[] = [];
  const c4CountSig = createSignal(0);
  const c4BodyGeo = new BoxGeometry(0.18, 0.08, 0.12);
  const c4StrapGeo = new BoxGeometry(0.19, 0.086, 0.032);
  const c4LedGeo = new BoxGeometry(0.034, 0.024, 0.034);
  const c4BodyMat = new MeshLambertMaterial({ color: 0x4d5d42 });
  const c4StrapMat = new MeshLambertMaterial({ color: 0x1e242b });
  const c4LedMat = new MeshBasicMaterial({ color: 0xff2a2a });
  let blastShake = 0;
  const ambientColor = new Color();
  for (let i = 0; i < AMBIENT_COUNT; i++) {
    ambientColor.setHex(i < 16 ? (i % 2 === 0 ? 0xff9f1c : 0xfde047) : 0xd9f99d);
    ambientMesh.setColorAt(i, ambientColor);
  }
  if (ambientMesh.instanceColor) ambientMesh.instanceColor.needsUpdate = true;
  scene.add(ambientMesh);

  // 6. Infinite Nested Clipmap LOD Streaming State (Off-Thread Worker Pool + Staged Atomic Swap)
  const lod0Chunks = new Map<string, CachedLod0Chunk>();
  const lodDistantTiles = new Map<string, CachedLodTile>();
  const stagedLod0 = new Map<string, CachedLod0Chunk>();
  const stagedDistant = new Map<string, CachedLodTile>();
  const dirtyLod0Queue = new Map<string, { cx: number; cz: number }>();
  const dirtyLodDistantQueue = new Map<string, ActiveTileDescriptor>();
  const editedLod0Queue = new Map<string, { cx: number; cz: number }>();
  const inFlightLod0 = new Set<string>();
  const inFlightDistant = new Set<string>();
  const inFlightEdits = new Set<string>();
  const pendingWantedLod0 = new Set<string>();
  const pendingWantedDistant = new Set<string>();
  const activeDistantDescriptors = new Map<string, ActiveTileDescriptor>();

  let displayedAnchorKey = '';
  let pendingTargetAnchorKey = '';
  let isInitialProgressiveFill = false;
  let activeLod0Count = 0;
  let activeDistantTileCount = 0;

  const viewPresetIdxSig = createSignal(0);
  const skyIndexSig = createSignal(0);
  const flyingSig = createSignal(false);
  const selectedBlockSig = createSignal<number>(BLOCKS.BRICK);
  const brushRadiusSig = createSignal<0 | 1>(0);
  const seedSig = createSignal(currentSeed);

  // 6b. Real-Time WebSocket Multiplayer (VoxelNetClient + 3D Avatars + Spatial Nametags)
  const urlParams = new URLSearchParams(window.location.search);
  const initialRoomId = sanitizeRoomId(urlParams.get('room'), 'lobby');
  const initialPlayerName = sanitizePlayerName(
    urlParams.get('name'),
    `Explorer-${Math.floor(100 + Math.random() * 900)}`,
  );

  const netStatusSig = createSignal<NetConnectionStatus>('connecting');
  const roomIdSig = createSignal<string>(initialRoomId);
  const playerCountSig = createSignal<number>(1);
  const roomPanelOpenSig = createSignal<boolean>(false);
  const copyFeedbackSig = createSignal<string>('Copy Invite Link');

  const avatarManager = new RemoteAvatarManager(scene);
  const nametagLayer = document.createElement('div');
  nametagLayer.className = 'playground-nametag-layer';
  overlay.appendChild(nametagLayer);
  const nametagHud = new InGameHud();
  nametagHud.mount(nametagLayer);
  nametagHud.setViewportSize(cachedViewportW, cachedViewportH);
  const nametagVecPool = new Map<string, Vector3>();

  const netClient = new VoxelNetClient({
    roomId: initialRoomId,
    playerName: initialPlayerName,
    initialSeed: currentSeed,
  });

  function wrapLod0Geometry(
    key: string,
    cx: number,
    cz: number,
    geometry: BufferGeometry,
    originY: number,
    minRidgeY: number
  ): CachedLod0Chunk {
    const worldX = cx * CHUNK_X * VOXEL_SIZE;
    const worldZ = cz * CHUNK_Z * VOXEL_SIZE;
    const box = geometry.boundingBox;
    const halfX = CHUNK_X * 0.5 * VOXEL_SIZE;
    const halfZ = CHUNK_Z * 0.5 * VOXEL_SIZE;
    const minY = box ? box.min.y : 0;
    const maxY = box ? box.max.y : 2;
    const midY = (minY + maxY) * 0.5;
    const halfY = Math.max(0.5, (maxY - minY) * 0.5);
    const sphere = new Sphere(
      new Vector3(worldX + halfX, originY + midY, worldZ + halfZ),
      Math.hypot(halfX, halfY, halfZ)
    );
    const entry: BatchableChunk = {
      id: key,
      geometry,
      position: { x: worldX, y: originY, z: worldZ },
      boundingSphere: sphere,
      minRidgeY,
      lodLevel: 0,
    };
    return { cx, cz, geo: geometry, entry };
  }

  function createLod0CachedChunkSync(key: string, cx: number, cz: number): CachedLod0Chunk {
    const built = store.buildLod0ChunkGeometry(cx, cz);
    return wrapLod0Geometry(key, cx, cz, built.geometry, built.originY, built.minRidgeY);
  }

  function wrapLodDistantGeometry(
    desc: ActiveTileDescriptor,
    geometry: BufferGeometry,
    minY: number,
    maxY: number,
    minRidgeY: number
  ): CachedLodTile {
    const tier = AGGRESSIVE_LOD_TIERS[desc.level];
    const halfSpan = tier.tileSpan * 0.5;
    const midY = (minY + maxY) * 0.5;
    const halfY = Math.max(1.0, (maxY - minY) * 0.5);
    const entry: BatchableChunk = {
      id: desc.key,
      geometry,
      position: { x: desc.worldMinX, y: 0, z: desc.worldMinZ },
      boundingSphere: new Sphere(
        new Vector3(desc.worldMinX + halfSpan, midY, desc.worldMinZ + halfSpan),
        Math.hypot(halfSpan, halfY, halfSpan)
      ),
      minRidgeY,
      lodLevel: Math.min(2, desc.level),
    };
    return {
      level: desc.level,
      tx: desc.tx,
      tz: desc.tz,
      geo: geometry,
      entry,
    };
  }

  function applyCompletedLod0Edit(key: string, next: CachedLod0Chunk): void {
    let used = false;
    const prev = lod0Chunks.get(key);
    if (prev) {
      // Partial gl.bufferSubData slot update — avoids full GPU buffer re-merge on voxel edits!
      prev.entry.position = next.entry.position;
      prev.entry.minRidgeY = next.entry.minRidgeY;
      nearBatcher.updateChunk(prev.entry, next.geo, next.entry.boundingSphere);
      prev.geo.dispose();
      prev.geo = next.geo;
      used = true;
    }
    const stagedPrev = stagedLod0.get(key);
    if (stagedPrev) {
      stagedPrev.geo.dispose();
      if (!used) {
        stagedLod0.set(key, next);
        used = true;
      } else {
        stagedLod0.delete(key);
      }
    }
    if (!used && pendingWantedLod0.has(key)) {
      stagedLod0.set(key, next);
      used = true;
    }
    if (!used) {
      next.geo.dispose();
    }
  }

  function areAllWantedLod0Staged(): boolean {
    if (dirtyLod0Queue.size > 0) return false;
    for (const key of pendingWantedLod0) {
      if (!lod0Chunks.has(key) && !stagedLod0.has(key)) return false;
    }
    return true;
  }

  function flushStagedLod0BootBatch(): void {
    if (stagedLod0.size === 0) return;
    for (const [key, staged] of stagedLod0) {
      if (pendingWantedLod0.has(key) && !lod0Chunks.has(key)) {
        lod0Chunks.set(key, staged);
        nearBatcher.addChunk(staged.entry);
      } else {
        staged.geo.dispose();
      }
    }
    stagedLod0.clear();
  }

  function dispatchEditRebuildToWorker(key: string, cx: number, cz: number): void {
    inFlightEdits.add(key);
    const reqGen = worldMesher.generation;
    worldMesher.requestLod0Chunk(key, cx, cz, 0).then((res) => {
      inFlightEdits.delete(key);
      if (!res) return;
      if (disposed || worldMesher.generation !== reqGen) {
        res.geometry.dispose();
        return;
      }
      const wrapped = wrapLod0Geometry(
        res.key,
        res.cx,
        res.cz,
        res.geometry,
        res.originY,
        res.minRidgeY
      );
      applyCompletedLod0Edit(res.key, wrapped);
    });
  }

  function dispatchStreamingChunkToWorker(key: string, cx: number, cz: number): void {
    if (inFlightLod0.has(key)) return;
    inFlightLod0.add(key);
    const reqGen = worldMesher.generation;
    worldMesher.requestLod0Chunk(key, cx, cz, 1).then((res) => {
      inFlightLod0.delete(key);
      if (!res) {
        if (
          !disposed &&
          worldMesher.generation === reqGen &&
          pendingWantedLod0.has(key) &&
          !lod0Chunks.has(key) &&
          !stagedLod0.has(key) &&
          !inFlightEdits.has(key)
        ) {
          dispatchStreamingChunkToWorker(key, cx, cz);
        }
        return;
      }
      if (disposed || worldMesher.generation !== reqGen || !pendingWantedLod0.has(key)) {
        res.geometry.dispose();
        return;
      }
      const wrapped = wrapLod0Geometry(
        res.key,
        res.cx,
        res.cz,
        res.geometry,
        res.originY,
        res.minRidgeY
      );
      const prevStaged = stagedLod0.get(key);
      if (prevStaged) prevStaged.geo.dispose();
      stagedLod0.set(key, wrapped);

      // During initial boot, commit all 72 background LOD-0 chunks in ONE single batch merge once ready
      if (isInitialProgressiveFill && areAllWantedLod0Staged()) {
        flushStagedLod0BootBatch();
      }
    });
  }

  function dispatchStreamingDistantTileToWorker(desc: ActiveTileDescriptor): void {
    const key = desc.key;
    if (inFlightDistant.has(key)) return;
    inFlightDistant.add(key);
    const reqGen = worldMesher.generation;
    worldMesher.requestLodTile(desc).then((res) => {
      inFlightDistant.delete(key);
      if (!res) {
        const wantedDesc = activeDistantDescriptors.get(key);
        if (
          !disposed &&
          worldMesher.generation === reqGen &&
          wantedDesc &&
          pendingWantedDistant.has(key) &&
          !lodDistantTiles.has(key) &&
          !stagedDistant.has(key)
        ) {
          dispatchStreamingDistantTileToWorker(wantedDesc);
        }
        return;
      }
      if (disposed || worldMesher.generation !== reqGen || !pendingWantedDistant.has(key)) {
        res.geometry.dispose();
        return;
      }
      const latestDesc = activeDistantDescriptors.get(key) ?? desc;
      const wrapped = wrapLodDistantGeometry(
        latestDesc,
        res.geometry,
        res.minY,
        res.maxY,
        res.minRidgeY
      );
      const prevStaged = stagedDistant.get(key);
      if (prevStaged) prevStaged.geo.dispose();
      stagedDistant.set(key, wrapped);
    });
  }

  function areAllWantedRingsStaged(): boolean {
    if (dirtyLod0Queue.size > 0 || dirtyLodDistantQueue.size > 0) return false;
    for (const key of pendingWantedLod0) {
      if (!lod0Chunks.has(key) && !stagedLod0.has(key)) return false;
    }
    for (const key of pendingWantedDistant) {
      if (!lodDistantTiles.has(key) && !stagedDistant.has(key)) return false;
    }
    return true;
  }

  function clearStagedCaches(): void {
    for (const c of stagedLod0.values()) c.geo.dispose();
    stagedLod0.clear();
    for (const t of stagedDistant.values()) t.geo.dispose();
    stagedDistant.clear();
    dirtyLod0Queue.clear();
    dirtyLodDistantQueue.clear();
    inFlightLod0.clear();
    inFlightDistant.clear();
  }

  function commitStagedRingSwap(): void {
    // 1. Atomic LOD-0 commit: pair outgoing & incoming chunks by vertex size to recycle VBO slots in-place via gl.bufferSubData
    const outgoingLod0: CachedLod0Chunk[] = [];
    for (const [key, cached] of lod0Chunks) {
      if (!pendingWantedLod0.has(key)) {
        outgoingLod0.push(cached);
        lod0Chunks.delete(key);
      }
    }
    const incomingLod0: Array<{ key: string; chunk: CachedLod0Chunk }> = [];
    for (const [key, staged] of stagedLod0) {
      if (pendingWantedLod0.has(key) && !lod0Chunks.has(key)) {
        incomingLod0.push({ key, chunk: staged });
      } else {
        staged.geo.dispose();
      }
    }
    stagedLod0.clear();

    if (outgoingLod0.length > 0 && incomingLod0.length > 0) {
      outgoingLod0.sort(
        (a, b) =>
          (nearBatcher.getChunkSlot(b.entry)?.vertexCapacity ?? b.geo.attributes.position?.count ?? 0) -
          (nearBatcher.getChunkSlot(a.entry)?.vertexCapacity ?? a.geo.attributes.position?.count ?? 0)
      );
      incomingLod0.sort(
        (a, b) => (b.chunk.geo.attributes.position?.count ?? 0) - (a.chunk.geo.attributes.position?.count ?? 0)
      );
    }

    const pairCount0 = Math.min(outgoingLod0.length, incomingLod0.length);
    for (let i = 0; i < pairCount0; i++) {
      const out = outgoingLod0[i];
      const inc = incomingLod0[i];
      lod0Chunks.set(inc.key, inc.chunk);
      nearBatcher.replaceChunk(out.entry, inc.chunk.entry);
      out.geo.dispose();
    }
    for (let i = pairCount0; i < outgoingLod0.length; i++) {
      nearBatcher.removeChunk(outgoingLod0[i].entry);
      outgoingLod0[i].geo.dispose();
    }
    for (let i = pairCount0; i < incomingLod0.length; i++) {
      const inc = incomingLod0[i];
      lod0Chunks.set(inc.key, inc.chunk);
      nearBatcher.addChunk(inc.chunk.entry);
    }

    // 2. Atomic Distant LOD commit: pair outgoing & incoming tiles by vertex size to recycle VBO slots in-place via gl.bufferSubData
    const outgoingDist: CachedLodTile[] = [];
    for (const [key, cached] of lodDistantTiles) {
      if (!pendingWantedDistant.has(key)) {
        outgoingDist.push(cached);
        lodDistantTiles.delete(key);
      }
    }
    const incomingDist: Array<{ key: string; tile: CachedLodTile }> = [];
    for (const [key, staged] of stagedDistant) {
      if (pendingWantedDistant.has(key) && !lodDistantTiles.has(key)) {
        incomingDist.push({ key, tile: staged });
      } else {
        staged.geo.dispose();
      }
    }
    stagedDistant.clear();

    if (outgoingDist.length > 0 && incomingDist.length > 0) {
      outgoingDist.sort(
        (a, b) =>
          (lodBatcher.getChunkSlot(b.entry)?.vertexCapacity ?? b.geo.attributes.position?.count ?? 0) -
          (lodBatcher.getChunkSlot(a.entry)?.vertexCapacity ?? a.geo.attributes.position?.count ?? 0)
      );
      incomingDist.sort(
        (a, b) => (b.tile.geo.attributes.position?.count ?? 0) - (a.tile.geo.attributes.position?.count ?? 0)
      );
    }

    const pairCountDist = Math.min(outgoingDist.length, incomingDist.length);
    for (let i = 0; i < pairCountDist; i++) {
      const out = outgoingDist[i];
      const inc = incomingDist[i];
      lodDistantTiles.set(inc.key, inc.tile);
      lodBatcher.replaceChunk(out.entry, inc.tile.entry);
      out.geo.dispose();
    }
    for (let i = pairCountDist; i < outgoingDist.length; i++) {
      lodBatcher.removeChunk(outgoingDist[i].entry);
      outgoingDist[i].geo.dispose();
    }
    for (let i = pairCountDist; i < incomingDist.length; i++) {
      const inc = incomingDist[i];
      lodDistantTiles.set(inc.key, inc.tile);
      lodBatcher.addChunk(inc.tile.entry);
    }

    isInitialProgressiveFill = false;
    displayedAnchorKey = pendingTargetAnchorKey;
  }

  function syncStreamingRings(px: number, pz: number, immediateBoot = false): void {
    const viewPreset = VIEW_DISTANCE_PRESETS[viewPresetIdxSig.value];
    const anchorSpan = AGGRESSIVE_LOD_TIERS[1].tileSpan; // 4.8m
    const anchorX = Math.floor(px / anchorSpan);
    const anchorZ = Math.floor(pz / anchorSpan);
    const nextAnchorKey = `${anchorX},${anchorZ}:${viewPreset.maxLodLevel}:${currentSeed}`;

    if (!immediateBoot && nextAnchorKey === pendingTargetAnchorKey) return;

    if (!immediateBoot && nextAnchorKey === displayedAnchorKey) {
      // Player stepped back into already-displayed anchor: cancel pending staging cleanly
      clearStagedCaches();
      worldMesher.cancelStaleStreamingJobs(pendingWantedLod0, pendingWantedDistant);
      pendingTargetAnchorKey = displayedAnchorKey;
      return;
    }

    pendingTargetAnchorKey = nextAnchorKey;
    const layout = computeNestedLodLayout(px, pz, viewPreset.maxLodLevel);

    // 1. Compute wanted LOD-0 chunks & stage only missing ones off-thread on Core 2
    pendingWantedLod0.clear();
    dirtyLod0Queue.clear();
    for (const c of layout.lod0Chunks) {
      pendingWantedLod0.add(c.key);
      if (!lod0Chunks.has(c.key) && !stagedLod0.has(c.key) && !inFlightLod0.has(c.key)) {
        dirtyLod0Queue.set(c.key, { cx: c.cx, cz: c.cz });
      }
    }
    for (const [key, staged] of stagedLod0) {
      if (!pendingWantedLod0.has(key)) {
        staged.geo.dispose();
        stagedLod0.delete(key);
      }
    }

    // 2. Compute wanted Distant LOD tiles & stage only missing ones off-thread on Core 2
    pendingWantedDistant.clear();
    dirtyLodDistantQueue.clear();
    activeDistantDescriptors.clear();
    for (const tile of layout.distantTiles) {
      pendingWantedDistant.add(tile.key);
      activeDistantDescriptors.set(tile.key, tile);
      if (!lodDistantTiles.has(tile.key) && !stagedDistant.has(tile.key) && !inFlightDistant.has(tile.key)) {
        dirtyLodDistantQueue.set(tile.key, tile);
      }
    }
    for (const [key, staged] of stagedDistant) {
      if (!pendingWantedDistant.has(key)) {
        staged.geo.dispose();
        stagedDistant.delete(key);
      }
    }

    // Drop any queued worker jobs that are no longer needed for this new anchor
    worldMesher.cancelStaleStreamingJobs(pendingWantedLod0, pendingWantedDistant);

    activeLod0Count = layout.lod0Chunks.length;
    activeDistantTileCount = layout.distantTiles.length;

    if (immediateBoot && lod0Chunks.size === 0) {
      // Build ONLY the immediate 3x3 underfoot chunks synchronously (~8ms) so player stands on solid ground on Frame 1,
      // and stream the remaining 72 LOD-0 chunks + 288 LOD 1..4 horizon tiles asynchronously from the second core!
      isInitialProgressiveFill = true;
      const pCx = Math.floor(px / (CHUNK_X * VOXEL_SIZE));
      const pCz = Math.floor(pz / (CHUNK_Z * VOXEL_SIZE));
      for (const [key, coords] of dirtyLod0Queue) {
        if (Math.abs(coords.cx - pCx) <= 1 && Math.abs(coords.cz - pCz) <= 1) {
          const cached = createLod0CachedChunkSync(key, coords.cx, coords.cz);
          lod0Chunks.set(key, cached);
          nearBatcher.addChunk(cached.entry);
          dirtyLod0Queue.delete(key);
        }
      }
    }

    // Flush any pending voxel edits to the worker before dispatching chunk/tile builds
    flushWorkerEdits();

    // Dispatch all remaining queued LOD-0 chunks & Distant LOD 1..4 tiles to Core 2
    for (const [key, coords] of dirtyLod0Queue) {
      dirtyLod0Queue.delete(key);
      dispatchStreamingChunkToWorker(key, coords.cx, coords.cz);
    }
    for (const [key, desc] of dirtyLodDistantQueue) {
      dirtyLodDistantQueue.delete(key);
      dispatchStreamingDistantTileToWorker(desc);
    }

    if (areAllWantedRingsStaged()) {
      commitStagedRingSwap();
    }
  }

  function clearAllChunkCaches(): void {
    clearStagedCaches();
    editedLod0Queue.clear();
    inFlightEdits.clear();
    pendingWantedLod0.clear();
    pendingWantedDistant.clear();
    activeDistantDescriptors.clear();
    isInitialProgressiveFill = false;

    for (const c of lod0Chunks.values()) {
      nearBatcher.removeChunk(c.entry);
      c.geo.dispose();
    }
    lod0Chunks.clear();

    for (const t of lodDistantTiles.values()) {
      lodBatcher.removeChunk(t.entry);
      t.geo.dispose();
    }
    lodDistantTiles.clear();
    displayedAnchorKey = '';
    pendingTargetAnchorKey = '';
  }

  function markLod0DirtyAt(vx: number, vz: number): void {
    const cx = Math.floor(vx / CHUNK_X);
    const cz = Math.floor(vz / CHUNK_Z);
    const addIfActive = (tx: number, tz: number) => {
      const k = `0:${tx},${tz}`;
      if (lod0Chunks.has(k) || stagedLod0.has(k)) {
        editedLod0Queue.set(k, { cx: tx, cz: tz });
      }
    };
    addIfActive(cx, cz);

    const lx = ((vx % CHUNK_X) + CHUNK_X) % CHUNK_X;
    const lz = ((vz % CHUNK_Z) + CHUNK_Z) % CHUNK_Z;
    if (lx === 0) addIfActive(cx - 1, cz);
    if (lx === CHUNK_X - 1) addIfActive(cx + 1, cz);
    if (lz === 0) addIfActive(cx, cz - 1);
    if (lz === CHUNK_Z - 1) addIfActive(cx, cz + 1);
  }

  // 7. Grounded Player Controller (Infinite Procedural Terrain + Optional Explorer Flight)
  const player = new MicroVoxelPlayer();
  player.reset(spawnPoint.x, spawnPoint.y, spawnPoint.z, spawnPoint.yaw, spawnPoint.pitch);

  // Build initial 750m horizon + 5cm clearing on mount
  syncStreamingRings(player.position.x, player.position.z, true);

  // 8. Reactive HUD, Controls & Hotbar
  const hudText = createSignal('VOXL 750m Procedural · Click canvas to look');
  const hudMetaText = createSignal('Biome: Meadow Plains · Seed #4207 · Walk');

  const syncFogAndAtmosphere = (): void => {
    const sky = SKY_PRESETS[skyIndexSig.value % SKY_PRESETS.length];
    const view = VIEW_DISTANCE_PRESETS[viewPresetIdxSig.value % VIEW_DISTANCE_PRESETS.length];
    skyDome.applyPreset(sky);
    sunDir.set(sky.sunDir[0], sky.sunDir[1], sky.sunDir[2]).normalize();
    sun.position.copy(sunDir).multiplyScalar(120);
    sun.color.setHex(sky.sunTintHex);
    sun.intensity = sky.sunIntensity;
    hemiLight.color.setHex(sky.hemiSkyHex);
    hemiLight.groundColor.setHex(sky.hemiGroundHex);
    hemiLight.intensity = sky.hemiIntensity;
    scene.background = new Color(sky.horizonHex);
    scene.fog = new Fog(sky.horizonHex, view.fogNear, view.fogFar);

    (batchMat.uniforms.uLightDir.value as Vector3).copy(sunDir);
    (batchMat.uniforms.uSunTint.value as Color).setHex(sky.sunTintHex);
    (batchMat.uniforms.uShadowTint.value as Color).setHex(sky.shadowTintHex);
    (batchMat.uniforms.uRimColor.value as Color).setHex(sky.rimHex);
    (batchMat.uniforms.uFogColor.value as Color).setHex(sky.horizonHex);
    batchMat.uniforms.uFogNear.value = view.fogNear;
    batchMat.uniforms.uFogFar.value = view.fogFar;
    batchMat.uniformsNeedUpdate = true;

    cloudSystem.applyAtmosphere({
      sunDir,
      sunColor: sky.sunTintHex,
      shadowColor: sky.shadowTintHex,
      horizonColor: sky.horizonHex,
      silverIntensity: sky.id === 'sunset' ? 1.18 : sky.id === 'twilight' ? 0.55 : 0.72,
      fogNear: view.fogNear,
      fogFar: 2400,
    });

    silhouetteShadows.material.uniforms.uFogNear.value = view.fogNear;
    silhouetteShadows.material.uniforms.uFogFar.value = view.fogFar;
    silhouetteShadows.material.uniformsNeedUpdate = true;
    silhouetteShadows.update(sunDir);

    lightVolumes.shaftMaterial.uniforms.uFogNear.value = view.fogNear;
    lightVolumes.shaftMaterial.uniforms.uFogFar.value = view.fogFar;
    lightVolumes.shaftMaterial.uniformsNeedUpdate = true;
    lightVolumes.bounceMaterial.uniforms.uFogNear.value = view.fogNear;
    lightVolumes.bounceMaterial.uniforms.uFogFar.value = view.fogFar;
    lightVolumes.bounceMaterial.uniformsNeedUpdate = true;
    lightVolumes.update(sunDir);
  };

  const cycleGraphicsPreset = (): void => {
    const curIdx = GRAPHICS_PRESET_ORDER.indexOf(graphicsPresetSig.value);
    const nextPreset = GRAPHICS_PRESET_ORDER[(curIdx + 1) % GRAPHICS_PRESET_ORDER.length];
    graphicsPresetSig.value = nextPreset;
    silhouetteShadows.applyGraphicsPreset(nextPreset);
    silhouetteShadows.update(sunDir);
    lightVolumes.applyGraphicsPreset(nextPreset);
    lightVolumes.update(sunDir);
  };

  const cycleSkyPreset = (): void => {
    skyIndexSig.value = (skyIndexSig.value + 1) % SKY_PRESETS.length;
    syncFogAndAtmosphere();
  };

  const cycleViewDistance = (): void => {
    viewPresetIdxSig.value = (viewPresetIdxSig.value + 1) % VIEW_DISTANCE_PRESETS.length;
    syncFogAndAtmosphere();
    syncStreamingRings(player.position.x, player.position.z, false);
  };

  const toggleFlyMode = (): void => {
    player.flying = !player.flying;
    flyingSig.value = player.flying;
    if (player.flying) {
      player.velocity.y = 3.5;
    }
  };

  const regenerateWorldWithSeed = (
    nextSeed: number,
    includeClearing: boolean,
    broadcastSeed = false,
  ): void => {
    currentSeed = nextSeed;
    seedSig.value = nextSeed;
    pendingWorkerEdits.length = 0;
    clearAllChunkCaches();
    terrain = new ProceduralTerrain({ seed: nextSeed, includeStarterClearing: includeClearing });
    store = new InfiniteMicroVoxelStore(terrain);
    restoreSavedEditsForSeed(nextSeed);
    worldMesher.syncWorld(nextSeed, includeClearing, store.edits);
    spawnPoint = store.getSpawnPoint();
    player.flying = false;
    flyingSig.value = false;
    player.reset(spawnPoint.x, spawnPoint.y, spawnPoint.z, spawnPoint.yaw, spawnPoint.pitch);
    wildlife.reset(terrain, spawnPoint);
    syncStreamingRings(player.position.x, player.position.z, true);
    if (broadcastSeed) {
      netClient.sendWorldSeed(nextSeed);
    }
  };

  const applyRemoteVoxelEdits = (edits: readonly NetVoxelEdit[]): void => {
    for (let i = 0; i < edits.length; i++) {
      const e = edits[i];
      recordVoxelEdit(e.x, e.y, e.z, e.blockId);
      markLod0DirtyAt(e.x, e.z);
    }
  };

  // Wire authoritative multiplayer events (idempotent & loop-safe: remote updates never re-emit)
  netClient.on('status', (status) => {
    netStatusSig.value = status;
    playerCountSig.value = netClient.getTotalPlayerCount();
    if (status !== 'connected') {
      nametagHud.clearMarkers();
      nametagVecPool.clear();
    }
  });

  let lastSyncedRoomId = initialRoomId;

  netClient.on('welcome', (msg) => {
    const switchedRoom = msg.roomId !== lastSyncedRoomId;
    lastSyncedRoomId = msg.roomId;
    roomIdSig.value = msg.roomId;
    playerCountSig.value = msg.players.length;
    if (msg.seed !== currentSeed) {
      regenerateWorldWithSeed(msg.seed, true, false);
    } else if (switchedRoom) {
      pendingWorkerEdits.length = 0;
      store.clearEdits();
      worldMesher.clearEdits();
      clearAllChunkCaches();
      syncStreamingRings(player.position.x, player.position.z, true);
    }
    if (msg.edits.length > 0) {
      applyRemoteVoxelEdits(msg.edits);
    }
  });

  netClient.on('player:joined', () => {
    playerCountSig.value = netClient.getTotalPlayerCount();
  });

  netClient.on('player:left', (playerId) => {
    nametagHud.removeMarker(playerId);
    nametagVecPool.delete(playerId);
    playerCountSig.value = netClient.getTotalPlayerCount();
  });

  netClient.on('voxel:batch', (msg) => {
    applyRemoteVoxelEdits(msg.edits);
  });

  netClient.on('world:seed', (msg) => {
    if (msg.seed !== currentSeed) {
      regenerateWorldWithSeed(msg.seed, true, false);
    } else {
      pendingWorkerEdits.length = 0;
      store.clearEdits();
      worldMesher.clearEdits();
      clearAllChunkCaches();
      syncStreamingRings(player.position.x, player.position.z, true);
    }
  });

  // Connect to live /ws multiplayer server immediately on sandbox mount
  netClient.connect();

  const generateNewSeed = (): void => {
    const nextSeed = ((currentSeed * 1664525 + 1013904223) >>> 0) % 90000 + 1000;
    regenerateWorldWithSeed(nextSeed, true, true);
  };

  const resetEntireWorld = (): void => {
    pendingWorkerEdits.length = 0;
    store.clearEdits();
    worldMesher.clearEdits();
    deltaStore.clearWorld(`seed:${currentSeed}`);
    clearAllChunkCaches();
    player.flying = false;
    flyingSig.value = false;
    player.reset(spawnPoint.x, spawnPoint.y, spawnPoint.z, spawnPoint.yaw, spawnPoint.pitch);
    syncStreamingRings(player.position.x, player.position.z, true);
  };

  const roomBtnLabel = createComputed(() => {
    const st = netStatusSig.value;
    const badge = st === 'connected' ? 'Online' : st === 'reconnecting' ? 'Reconnecting' : 'Connecting';
    return `MP [M]: ${badge} · #${roomIdSig.value} (${playerCountSig.value})`;
  }, [netStatusSig, roomIdSig, playerCountSig]);

  const viewLabel = createComputed(
    () => `View [V]: ${VIEW_DISTANCE_PRESETS[viewPresetIdxSig.value].label}`,
    [viewPresetIdxSig]
  );

  const flyLabel = createComputed(
    () => (flyingSig.value ? 'Mode [F]: Fly' : 'Mode [F]: Walk'),
    [flyingSig]
  );

  const skyLabel = createComputed(
    () => `Sky [T]: ${SKY_PRESETS[skyIndexSig.value].label}`,
    [skyIndexSig]
  );

  const graphicsLabel = createComputed(
    () => `Graphics [Q]: ${VOXEL_GRAPHICS_PRESETS[graphicsPresetSig.value].label}`,
    [graphicsPresetSig]
  );

  const brushLabel = createComputed(
    () => (brushRadiusSig.value === 0 ? 'Brush [B]: 5cm (1×1)' : 'Brush [B]: 15cm (3×3)'),
    [brushRadiusSig]
  );

  const roomInputEl = document.createElement('input');
  roomInputEl.type = 'text';
  roomInputEl.className = 'playground-room-input';
  roomInputEl.maxLength = 24;
  roomInputEl.value = initialRoomId;
  roomInputEl.placeholder = 'lobby';

  const nameInputEl = document.createElement('input');
  nameInputEl.type = 'text';
  nameInputEl.className = 'playground-room-input';
  nameInputEl.maxLength = 20;
  nameInputEl.value = initialPlayerName;
  nameInputEl.placeholder = 'Explorer';

  const joinRoomFromInputs = () => {
    const nextRoom = sanitizeRoomId(roomInputEl.value, 'lobby');
    const nextName = sanitizePlayerName(nameInputEl.value, initialPlayerName);
    roomInputEl.value = nextRoom;
    nameInputEl.value = nextName;
    roomIdSig.value = nextRoom;
    netClient.joinRoom(nextRoom, nextName, currentSeed);
    try {
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.set('room', nextRoom);
      window.history.replaceState(null, '', nextUrl.toString());
    } catch {
      // Ignore history restrictions in sandboxed iframes
    }
    roomPanelOpenSig.value = false;
  };

  const copyInviteLink = () => {
    try {
      const inviteUrl = new URL(window.location.href);
      inviteUrl.searchParams.set('room', roomIdSig.value);
      navigator.clipboard?.writeText(inviteUrl.toString()).catch(() => {});
      copyFeedbackSig.value = 'Copied Room Link!';
      setTimeout(() => {
        if (!disposed) copyFeedbackSig.value = 'Copy Invite Link';
      }, 1800);
    } catch {
      copyFeedbackSig.value = `Room: ${roomIdSig.value}`;
    }
  };

  const roomPanelClass = createComputed(
    () => (roomPanelOpenSig.value ? 'playground-room-panel open' : 'playground-room-panel'),
    [roomPanelOpenSig]
  );

  const roomPanelEl = el(
    'div',
    {
      className: roomPanelClass,
      onClick: (e) => e.stopPropagation(),
    },
    [
      el('div', { className: 'playground-room-title' }, 'Multiplayer Room (WebSocket /ws)'),
      el('label', { className: 'playground-room-label' }, ['Room Code', roomInputEl]),
      el('label', { className: 'playground-room-label' }, ['Display Name', nameInputEl]),
      el('div', { className: 'playground-room-actions' }, [
        el(
          'button',
          {
            type: 'button',
            className: 'playground-action-btn primary',
            onClick: () => joinRoomFromInputs(),
          },
          'Join Room',
          scope
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'playground-action-btn',
            onClick: () => copyInviteLink(),
          },
          copyFeedbackSig,
          scope
        ),
      ]),
    ],
    scope
  );
  roomPanelEl.addEventListener('mousedown', (e) => e.stopPropagation());
  overlay.appendChild(roomPanelEl);

  const topActionsEl = el(
    'div',
    { className: 'playground-top-actions' },
    [
      el(
        'button',
        {
          type: 'button',
          className: 'playground-action-btn mp',
          onClick: (e) => {
            e.stopPropagation();
            if (document.pointerLockElement === renderer.domElement) {
              document.exitPointerLock?.();
            }
            roomPanelOpenSig.value = !roomPanelOpenSig.value;
          },
        },
        roomBtnLabel,
        scope
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'playground-action-btn',
          onClick: (e) => {
            e.stopPropagation();
            cycleViewDistance();
          },
        },
        viewLabel,
        scope
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'playground-action-btn',
          onClick: (e) => {
            e.stopPropagation();
            toggleFlyMode();
          },
        },
        flyLabel,
        scope
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'playground-action-btn',
          onClick: (e) => {
            e.stopPropagation();
            if (c4Charges.length > 0) {
              detonateAllC4();
            } else {
              plantOrThrowC4();
            }
          },
        },
        createComputed(
          () => (c4CountSig.value > 0 ? `Detonate C4 [E] (${c4CountSig.value})` : 'Plant C4 [G]'),
          [c4CountSig]
        ),
        scope
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'playground-action-btn',
          onClick: (e) => {
            e.stopPropagation();
            cycleSkyPreset();
          },
        },
        skyLabel,
        scope
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'playground-action-btn',
          onClick: (e) => {
            e.stopPropagation();
            cycleGraphicsPreset();
          },
        },
        graphicsLabel,
        scope
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'playground-action-btn',
          onClick: (e) => {
            e.stopPropagation();
            generateNewSeed();
          },
        },
        'New Seed [N]',
        scope
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'playground-action-btn',
          onClick: (e) => {
            e.stopPropagation();
            resetEntireWorld();
          },
        },
        'Reset',
        scope
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'playground-action-btn primary',
          onClick: (e) => {
            e.stopPropagation();
            exitSandbox();
          },
        },
        'Back to Docs',
        scope
      ),
    ],
    scope
  );
  overlay.appendChild(topActionsEl);

  const hudEl = el(
    'div',
    { className: 'playground-hud' },
    [
      el('div', null, hudText, scope),
      el('div', { className: 'playground-hud-mat' }, hudMetaText, scope),
      el(
        'div',
        { className: 'playground-hud-sub' },
        'WASD move · Space jump/up · F fly (carve clouds) · G plant C4 · E detonate (fog shockwave) · V LOD · T sky · M MP · LMB/RMB edit'
      ),
    ],
    scope
  );

  const crosshairEl = el(
    'div',
    { className: 'playground-crosshair', ariaHidden: true },
    [
      el('div', { className: 'playground-crosshair-h' }),
      el('div', { className: 'playground-crosshair-v' }),
    ],
    scope
  );

  const hotbarButtons = HOTBAR_SLOTS.map((slot) => {
    const cls = createComputed(
      () => (selectedBlockSig.value === slot.blockId ? 'playground-slot active' : 'playground-slot'),
      [selectedBlockSig]
    );
    return el(
      'button',
      {
        type: 'button',
        className: cls,
        onClick: (e) => {
          e.stopPropagation();
          selectedBlockSig.value = slot.blockId;
        },
      },
      [
        el('span', { className: 'playground-slot-key' }, slot.key),
        el('span', { className: 'playground-slot-swatch', style: { backgroundColor: slot.swatch } }),
        el('span', { className: 'playground-slot-name' }, slot.label),
      ],
      scope
    );
  });

  const brushToggleBtn = el(
    'button',
    {
      type: 'button',
      className: 'playground-brush-btn',
      onClick: (e) => {
        e.stopPropagation();
        brushRadiusSig.value = brushRadiusSig.value === 0 ? 1 : 0;
      },
    },
    brushLabel,
    scope
  );

  const hotbarEl = el(
    'div',
    { className: 'playground-hotbar' },
    [...hotbarButtons, brushToggleBtn],
    scope
  );

  overlay.appendChild(hudEl);
  overlay.appendChild(crosshairEl);
  overlay.appendChild(hotbarEl);

  // 9. Controls & Zero-Allocation Scratch Vectors
  let isDragging = false;
  let dragDistance = 0;
  let lastMouseX = 0;
  let lastMouseY = 0;
  let disposed = false;
  let rafId = 0;

  const keys = new Set<string>();
  const eyePos = new Vector3();
  const rayOrigin = new Vector3();
  const rayDir = new Vector3();
  const debrisPos = new Vector3();
  const debrisQuat = new Quaternion();
  const debrisScale = new Vector3(1, 1, 1);
  const debrisMat4 = new Matrix4();
  const debrisColor = new Color();
  const playerColSample: TerrainColumnSample = {
    surfaceHeightM: 0,
    hasWater: false,
    waterHeightM: 0,
    biome: 'plains',
    surfaceBlock: BLOCKS.GRASS,
    subsurfaceBlock: BLOCKS.DIRT,
    deepBlock: BLOCKS.STONE,
    tintR: 1,
    tintG: 1,
    tintB: 1,
    clearingWeight: 0,
  };
  const MAX_REACH_VOXELS = 4.0 / VOXEL_SIZE; // 4.0m arm reach = 80 micro-voxels

  const getVoxelSafe = (vx: number, vy: number, vz: number): number => store.getVoxel(vx, vy, vz);

  let lastRayEyeX = NaN;
  let lastRayEyeY = NaN;
  let lastRayEyeZ = NaN;
  let lastRayYaw = NaN;
  let lastRayPitch = NaN;
  let lastRayEditCount = -1;
  let lastRaySeed = -1;
  let cachedRayHit: ReturnType<typeof raycastVoxels> = null;

  function castFromEye(force = false) {
    player.getEyePosition(eyePos);
    if (
      !force &&
      eyePos.x === lastRayEyeX &&
      eyePos.y === lastRayEyeY &&
      eyePos.z === lastRayEyeZ &&
      player.yaw === lastRayYaw &&
      player.pitch === lastRayPitch &&
      editRevision === lastRayEditCount &&
      currentSeed === lastRaySeed
    ) {
      return cachedRayHit;
    }
    lastRayEyeX = eyePos.x;
    lastRayEyeY = eyePos.y;
    lastRayEyeZ = eyePos.z;
    lastRayYaw = player.yaw;
    lastRayPitch = player.pitch;
    lastRayEditCount = editRevision;
    lastRaySeed = currentSeed;

    rayOrigin.set(eyePos.x / VOXEL_SIZE, eyePos.y / VOXEL_SIZE, eyePos.z / VOXEL_SIZE);
    rayDir.set(
      -Math.sin(player.yaw) * Math.cos(player.pitch),
      Math.sin(player.pitch),
      -Math.cos(player.yaw) * Math.cos(player.pitch)
    );
    cachedRayHit = raycastVoxels(rayOrigin, rayDir, MAX_REACH_VOXELS, getVoxelSafe);
    return cachedRayHit;
  }

  const integrityColSample: TerrainColumnSample = {
    surfaceHeightM: 0,
    hasWater: false,
    waterHeightM: 0,
    biome: 'plains',
    surfaceBlock: BLOCKS.GRASS,
    subsurfaceBlock: BLOCKS.DIRT,
    deepBlock: BLOCKS.STONE,
    tintR: 1,
    tintG: 1,
    tintB: 1,
    clearingWeight: 0,
  };

  function collapseFloatingIslandsAround(
    seeds: ReadonlyArray<{ x: number; y: number; z: number }>,
    syncedEdits: NetVoxelEdit[],
    maxIslandVoxels: number,
  ): void {
    if (seeds.length === 0) return;
    const islands = detectDisconnectedIslands({
      seeds,
      getVoxel: getVoxelSafe,
      isSolid: (id) => MICRO_VOXEL_BLOCK_REGISTRY.isSolid(id),
      isAnchored: (vx, vy, vz) => {
        terrain.sampleColumn((vx + 0.5) * VOXEL_SIZE, (vz + 0.5) * VOXEL_SIZE, integrityColSample);
        const groundVy = Math.floor(integrityColSample.surfaceHeightM / VOXEL_SIZE);
        return vy <= groundVy;
      },
      maxIslandVoxels,
      maxSearchRadius: 10,
    });

    for (let i = 0; i < islands.length; i++) {
      const island = islands[i];
      let spawned = 0;
      const sampleColor = MICRO_VOXEL_PALETTE[island.voxels[0]?.blockId]?.color ?? 0x94a3b8;
      particleSystem.emitBlockDust(
        {
          x: (island.centerX + 0.5) * VOXEL_SIZE,
          y: (island.centerY + 0.5) * VOXEL_SIZE,
          z: (island.centerZ + 0.5) * VOXEL_SIZE,
        },
        sampleColor,
        Math.min(18, 4 + island.voxels.length),
      );
      for (let v = 0; v < island.voxels.length; v++) {
        const vox = island.voxels[v];
        recordVoxelEdit(vox.x, vox.y, vox.z, BLOCKS.AIR);
        markLod0DirtyAt(vox.x, vox.z);
        if (syncedEdits.length < 768) {
          syncedEdits.push({ x: vox.x, y: vox.y, z: vox.z, blockId: BLOCKS.AIR });
        }
        if (spawned < 16 && (v % Math.max(1, Math.floor(island.voxels.length / 16)) === 0)) {
          const hex = MICRO_VOXEL_PALETTE[vox.blockId]?.color ?? 0x94a3b8;
          debrisWorld.spawnDebris(
            (vox.x + 0.5) * VOXEL_SIZE,
            (vox.y + 0.5) * VOXEL_SIZE,
            (vox.z + 0.5) * VOXEL_SIZE,
            (Math.random() - 0.5) * 1.4,
            0.4 + Math.random() * 1.1,
            (Math.random() - 0.5) * 1.4,
            hex,
            VOXEL_SIZE,
            3.4,
          );
          spawned++;
        }
      }
    }
  }

  function applyEdit(button: number): void {
    const hit = castFromEye();
    if (!hit) return;

    const isBreak = button === 0;
    const cx = isBreak ? hit.wx : hit.wx + hit.normalX;
    const cy = isBreak ? hit.wy : hit.wy + hit.normalY;
    const cz = isBreak ? hit.wz : hit.wz + hit.normalZ;
    const radius = brushRadiusSig.value;
    const placeMat = selectedBlockSig.value;

    let spawnedDebris = 0;
    let firstBrokenMat = BLOCKS.STONE as number;
    const syncedEdits: NetVoxelEdit[] = [];
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dz = -radius; dz <= radius; dz++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const tx = cx + dx;
          const ty = cy + dy;
          const tz = cz + dz;

          if (isBreak) {
            const prev = store.getVoxel(tx, ty, tz);
            if (prev === BLOCKS.AIR || prev === BLOCKS.WATER) continue;
            if (syncedEdits.length === 0) firstBrokenMat = prev;
            recordVoxelEdit(tx, ty, tz, BLOCKS.AIR);
            markLod0DirtyAt(tx, tz);
            syncedEdits.push({ x: tx, y: ty, z: tz, blockId: BLOCKS.AIR });

            if (spawnedDebris < 12) {
              const entry = MICRO_VOXEL_PALETTE[prev];
              const hex = entry?.color ?? 0x94a3b8;
              const jx = (Math.random() - 0.5) * 2.2;
              const jy = 1.0 + Math.random() * 2.0;
              const jz = (Math.random() - 0.5) * 2.2;
              debrisWorld.spawnDebris(
                (tx + 0.5) * VOXEL_SIZE,
                (ty + 0.5) * VOXEL_SIZE,
                (tz + 0.5) * VOXEL_SIZE,
                jx,
                jy,
                jz,
                hex,
                VOXEL_SIZE,
                3.2
              );
              spawnedDebris++;
            }
          } else {
            if (player.overlapsVoxel(tx, ty, tz)) continue;
            const prev = store.getVoxel(tx, ty, tz);
            if (prev === placeMat) continue;
            recordVoxelEdit(tx, ty, tz, placeMat);
            markLod0DirtyAt(tx, tz);
            syncedEdits.push({ x: tx, y: ty, z: tz, blockId: placeMat });
          }
        }
      }
    }
    if (syncedEdits.length > 0) {
      const worldPos = {
        x: (cx + 0.5) * VOXEL_SIZE,
        y: (cy + 0.5) * VOXEL_SIZE,
        z: (cz + 0.5) * VOXEL_SIZE,
      };
      if (isBreak) {
        const brokenHex = MICRO_VOXEL_PALETTE[firstBrokenMat]?.color ?? 0x94a3b8;
        particleSystem.emitBlockDust(worldPos, brokenHex, radius === 0 ? 8 : 16);
        spatialAudio.playBlockBreak(
          MICRO_VOXEL_BLOCK_REGISTRY.getSoundGroup(firstBrokenMat),
          worldPos,
        );
        // Check structural integrity right above the broken cut to drop tiny detached bits
        const r1 = radius + 1;
        collapseFloatingIslandsAround(
          [
            { x: cx, y: cy + r1, z: cz },
            { x: cx + r1, y: cy, z: cz },
            { x: cx - r1, y: cy, z: cz },
            { x: cx, y: cy, z: cz + r1 },
            { x: cx, y: cy, z: cz - r1 },
          ],
          syncedEdits,
          120,
        );
      } else {
        spatialAudio.playBlockPlace(
          MICRO_VOXEL_BLOCK_REGISTRY.getSoundGroup(placeMat),
          worldPos,
        );
      }
      netClient.sendVoxelEdits(syncedEdits);
      scheduleDeltaSave();
    }
  }

  function createC4MeshGroup(): Group {
    const root = new Group();
    const body = new Mesh(c4BodyGeo, c4BodyMat);
    const strapA = new Mesh(c4StrapGeo, c4StrapMat);
    strapA.position.set(0, 0, -0.028);
    const strapB = new Mesh(c4StrapGeo, c4StrapMat);
    strapB.position.set(0, 0, 0.028);
    const led = new Mesh(c4LedGeo, c4LedMat);
    led.position.set(0, 0.052, 0);
    root.add(body);
    root.add(strapA);
    root.add(strapB);
    root.add(led);
    return root;
  }

  function plantOrThrowC4(): void {
    // Recycle oldest planted C4 if already at cap
    if (c4Charges.length >= MAX_C4_CHARGES) {
      const oldest = c4Charges.shift();
      if (oldest) scene.remove(oldest.root);
    }

    const root = createC4MeshGroup();
    const hit = castFromEye();
    const pos = new Vector3();
    const vel = new Vector3();
    let stuck = false;

    if (hit) {
      pos.set(
        (hit.wx + 0.5 + hit.normalX * 0.9) * VOXEL_SIZE,
        (hit.wy + 0.5 + hit.normalY * 0.9) * VOXEL_SIZE,
        (hit.wz + 0.5 + hit.normalZ * 0.9) * VOXEL_SIZE,
      );
      stuck = true;
    } else {
      player.getEyePosition(eyePos);
      const fx = -Math.sin(player.yaw) * Math.cos(player.pitch);
      const fy = Math.sin(player.pitch);
      const fz = -Math.cos(player.yaw) * Math.cos(player.pitch);
      pos.set(eyePos.x + fx * 0.45, eyePos.y + fy * 0.45 - 0.1, eyePos.z + fz * 0.45);
      vel.set(fx * 10.5, fy * 10.5 + 2.4, fz * 10.5);
    }

    root.position.copy(pos);
    root.rotation.y = player.yaw;
    scene.add(root);
    c4Charges.push({ root, pos, vel, stuck, plantedAt: elapsed });
    c4CountSig.value = c4Charges.length;
    spatialAudio.playC4Beep(pos);
  }

  function detonateAllC4(): void {
    if (c4Charges.length === 0) return;

    const CRATER_RADIUS_VOXELS = 14; // 0.70m radius = 1.4m wide 5cm voxel crater!
    const r2 = CRATER_RADIUS_VOXELS * CRATER_RADIUS_VOXELS;
    const syncedEdits: NetVoxelEdit[] = [];

    for (let i = 0; i < c4Charges.length; i++) {
      const charge = c4Charges[i];
      scene.remove(charge.root);

      const cx = Math.floor(charge.pos.x / VOXEL_SIZE);
      const cy = Math.floor(charge.pos.y / VOXEL_SIZE);
      const cz = Math.floor(charge.pos.z / VOXEL_SIZE);

      // 1. Emit expanding VolumeWakeField shockwave dome + explosion fireball/smoke/sparks + 3D spatial boom!
      wakeField.emitShockwave(charge.pos, {
        startRadius: 1.0,
        maxRadius: 58.0,
        duration: 2.8,
        time: elapsed,
      });
      particleSystem.emitExplosionPlume(charge.pos, 1.15);
      spatialAudio.playExplosion(charge.pos, 1.05);
      wildlife.scareNear(charge.pos, 28.0);

      // 2. Carve ragged 5cm spherical crater + spray colored 5cm debris cubes
      let debrisBurst = 0;
      const rimSeeds: { x: number; y: number; z: number }[] = [];
      for (let dy = -CRATER_RADIUS_VOXELS; dy <= CRATER_RADIUS_VOXELS; dy++) {
        for (let dz = -CRATER_RADIUS_VOXELS; dz <= CRATER_RADIUS_VOXELS; dz++) {
          for (let dx = -CRATER_RADIUS_VOXELS; dx <= CRATER_RADIUS_VOXELS; dx++) {
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 > r2) continue;
            // Natural jagged crater shell near outer rim
            if (d2 > r2 * 0.72 && ((Math.imul(cx + dx, 73856093) ^ Math.imul(cy + dy, 19349663) ^ Math.imul(cz + dz, 83492791)) & 3) === 0) {
              continue;
            }
            const vx = cx + dx;
            const vy = cy + dy;
            const vz = cz + dz;
            const prev = store.getVoxel(vx, vy, vz);
            if (prev === BLOCKS.AIR || prev === BLOCKS.WATER) continue;

            recordVoxelEdit(vx, vy, vz, BLOCKS.AIR);
            markLod0DirtyAt(vx, vz);
            if (syncedEdits.length < 512) {
              syncedEdits.push({ x: vx, y: vy, z: vz, blockId: BLOCKS.AIR });
            }

            if (debrisBurst < 28 && (d2 > r2 * 0.35 || (dx + dy + dz) % 3 === 0)) {
              const entry = MICRO_VOXEL_PALETTE[prev];
              const hex = entry?.color ?? 0x94a3b8;
              const dist = Math.sqrt(d2) || 1;
              const spd = 4.5 + Math.random() * 6.5;
              debrisWorld.spawnDebris(
                (vx + 0.5) * VOXEL_SIZE,
                (vy + 0.5) * VOXEL_SIZE,
                (vz + 0.5) * VOXEL_SIZE,
                (dx / dist) * spd + (Math.random() - 0.5) * 2.5,
                Math.abs(dy / dist) * spd * 0.7 + 3.2 + Math.random() * 3.0,
                (dz / dist) * spd + (Math.random() - 0.5) * 2.5,
                hex,
                VOXEL_SIZE,
                3.6,
              );
              debrisBurst++;
            }
          }
        }
      }

      // 2b. Sample upper blast rim for disconnected floating overhangs/pillars and collapse them!
      const shellR = CRATER_RADIUS_VOXELS + 1;
      for (let ang = 0; ang < 12; ang++) {
        const theta = (ang / 12) * Math.PI * 2;
        rimSeeds.push({
          x: cx + Math.round(Math.cos(theta) * shellR),
          y: cy + Math.round(shellR * 0.5),
          z: cz + Math.round(Math.sin(theta) * shellR),
        });
      }
      rimSeeds.push({ x: cx, y: cy + shellR, z: cz });
      collapseFloatingIslandsAround(rimSeeds, syncedEdits, 220);

      // 3. Camera shake proportional to proximity to blast
      const camDist = Math.hypot(
        player.position.x - charge.pos.x,
        player.position.y - charge.pos.y,
        player.position.z - charge.pos.z,
      );
      const shakeBoost = Math.max(0.12, 0.75 / (1 + camDist * 0.08));
      blastShake = Math.min(1.0, blastShake + shakeBoost);
    }

    c4Charges.length = 0;
    c4CountSig.value = 0;

    if (syncedEdits.length > 0) {
      netClient.sendVoxelEdits(syncedEdits);
      scheduleDeltaSave();
    }
  }

  function syncDebrisInstancedMesh(): number {
    const active = debrisWorld.debrisActive;
    const pos = debrisWorld.debrisPositions;
    const quat = debrisWorld.debrisQuaternions;
    const col = debrisWorld.debrisColors;
    let instanceCount = 0;

    for (let i = 0; i < MAX_DEBRIS; i++) {
      if (active[i] !== 1) continue;
      const o3 = i * 3;
      const o4 = i * 4;
      debrisPos.set(pos[o3], pos[o3 + 1], pos[o3 + 2]);
      debrisQuat.set(quat[o4], quat[o4 + 1], quat[o4 + 2], quat[o4 + 3]);
      debrisMat4.compose(debrisPos, debrisQuat, debrisScale);
      debrisMesh.setMatrixAt(instanceCount, debrisMat4);
      debrisColor.setHex(col[i]);
      debrisMesh.setColorAt(instanceCount, debrisColor);
      instanceCount++;
    }

    debrisMesh.count = instanceCount;
    if (instanceCount > 0) {
      debrisMesh.instanceMatrix.needsUpdate = true;
      if (debrisMesh.instanceColor) debrisMesh.instanceColor.needsUpdate = true;
    }
    return instanceCount;
  }

  const onCanvasClick = () => {
    spatialAudio.unlock();
    if (document.pointerLockElement !== renderer.domElement && dragDistance < 4) {
      try {
        const res = renderer.domElement.requestPointerLock?.() as unknown as Promise<void> | undefined;
        res?.catch?.(() => {});
      } catch {
        // Sandboxed iframe fallback uses drag-to-look seamlessly
      }
    }
  };

  const onMouseDown = (e: MouseEvent) => {
    spatialAudio.unlock();
    if (e.target !== renderer.domElement) return;
    if (document.pointerLockElement === renderer.domElement) {
      applyEdit(e.button);
      return;
    }
    isDragging = true;
    dragDistance = 0;
    lastMouseX = e.clientX;
    lastMouseY = e.clientY;
    if (e.button === 2) {
      applyEdit(2);
    }
  };

  const onMouseUp = (e: MouseEvent) => {
    if (isDragging && document.pointerLockElement !== renderer.domElement && e.button === 0 && dragDistance < 4) {
      applyEdit(0);
    }
    isDragging = false;
  };

  const onMouseMove = (e: MouseEvent) => {
    if (document.pointerLockElement === renderer.domElement) {
      player.yaw -= e.movementX * 0.0022;
      player.pitch = Math.max(-1.45, Math.min(1.45, player.pitch - e.movementY * 0.0022));
      return;
    }
    if (isDragging) {
      const dx = e.clientX - lastMouseX;
      const dy = e.clientY - lastMouseY;
      dragDistance += Math.hypot(dx, dy);
      lastMouseX = e.clientX;
      lastMouseY = e.clientY;
      player.yaw -= dx * 0.004;
      player.pitch = Math.max(-1.45, Math.min(1.45, player.pitch - dy * 0.004));
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    spatialAudio.unlock();
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
      if (e.key === 'Enter') joinRoomFromInputs();
      if (e.key === 'Escape') roomPanelOpenSig.value = false;
      return;
    }
    keys.add(e.code);
    if (e.code === 'Space') e.preventDefault();
    for (const slot of HOTBAR_SLOTS) {
      if (e.key === slot.key) {
        selectedBlockSig.value = slot.blockId;
        return;
      }
    }
    if (e.code === 'KeyB') {
      brushRadiusSig.value = brushRadiusSig.value === 0 ? 1 : 0;
    } else if (e.code === 'KeyG') {
      plantOrThrowC4();
    } else if (e.code === 'KeyE') {
      detonateAllC4();
    } else if (e.code === 'KeyM') {
      if (document.pointerLockElement === renderer.domElement) {
        document.exitPointerLock?.();
      }
      roomPanelOpenSig.value = !roomPanelOpenSig.value;
    } else if (e.code === 'KeyT') {
      cycleSkyPreset();
    } else if (e.code === 'KeyQ') {
      cycleGraphicsPreset();
    } else if (e.code === 'KeyV') {
      cycleViewDistance();
    } else if (e.code === 'KeyF') {
      toggleFlyMode();
    } else if (e.code === 'KeyN') {
      generateNewSeed();
    } else if (e.code === 'KeyR') {
      player.flying = false;
      flyingSig.value = false;
      player.reset(spawnPoint.x, spawnPoint.y, spawnPoint.z, spawnPoint.yaw, spawnPoint.pitch);
      syncStreamingRings(player.position.x, player.position.z, true);
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    keys.delete(e.code);
  };

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
  };

  const onResize = () => {
    cachedViewportW = window.innerWidth;
    cachedViewportH = window.innerHeight;
    camera.aspect = cachedViewportW / cachedViewportH;
    camera.updateProjectionMatrix();
    renderer.setSize(cachedViewportW, cachedViewportH);
    nametagHud.setViewportSize(cachedViewportW, cachedViewportH);
  };

  renderer.domElement.addEventListener('click', onCanvasClick);
  window.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mouseup', onMouseUp);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  overlay.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('resize', onResize);

  // 10. Main Loop (Infinite LOD Streaming + Clouds + VolumeWakeField + C4 + Multiplayer)
  const clock = new Clock();
  let elapsed = 0;
  let hudTimer = 0;
  let smoothedFps = 60;
  let lastWakeEmitTime = -10;
  let lastFootstepBucket = 0;
  const lastWakeEmitPos = new Vector3(Infinity, Infinity, Infinity);
  const audioForward = new Vector3();
  const birdChirpPos = new Vector3();
  let nextBirdChirpTime = 4.2;

  function frame(): void {
    if (disposed) return;
    perfProfiler.beginFrame();
    const dt = Math.min(0.05, clock.getDelta());
    elapsed += dt;

    // Player physics step (infinite grounded walking or Explorer Flight)
    const forward = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
    const right = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
    const sprinting = keys.has('ShiftLeft') || keys.has('ShiftRight');
    player.step(
      dt,
      {
        forward,
        right,
        jump: keys.has('Space'),
        sprint: sprinting,
        descend: keys.has('KeyC') || keys.has('ControlLeft') || keys.has('ControlRight'),
      },
      getVoxelSafe
    );

    // Material-aware 3D footsteps synced to walking gait cycles
    if (player.grounded && !player.flying) {
      const horizSpeed = Math.hypot(player.velocity.x, player.velocity.z);
      if (horizSpeed > 0.65) {
        const bucket = Math.floor(player.walkBobPhase / Math.PI);
        if (bucket !== lastFootstepBucket) {
          lastFootstepBucket = bucket;
          const footBlock = getVoxelSafe(
            Math.floor(player.position.x / VOXEL_SIZE),
            Math.floor((player.position.y - 0.04) / VOXEL_SIZE),
            Math.floor(player.position.z / VOXEL_SIZE),
          );
          spatialAudio.playFootstep(
            MICRO_VOXEL_BLOCK_REGISTRY.getSoundGroup(footBlock),
            player.position,
            sprinting,
          );
        }
      }
    }

    // Step thrown C4 satchels (gravity + stick on solid voxel impact) & pulse armed red LED
    if (c4Charges.length > 0) {
      const ledOn = Math.sin(elapsed * 14.0) > 0;
      c4LedMat.color.setHex(ledOn ? 0xff2a2a : 0x450a0a);
      for (let i = 0; i < c4Charges.length; i++) {
        const c4 = c4Charges[i];
        if (!c4.stuck) {
          c4.vel.y -= 18.0 * dt;
          const nx = c4.pos.x + c4.vel.x * dt;
          const ny = c4.pos.y + c4.vel.y * dt;
          const nz = c4.pos.z + c4.vel.z * dt;
          const vx = Math.floor(nx / VOXEL_SIZE);
          const vy = Math.floor(ny / VOXEL_SIZE);
          const vz = Math.floor(nz / VOXEL_SIZE);
          const hitBlock = getVoxelSafe(vx, vy, vz);
          if (hitBlock !== BLOCKS.AIR && hitBlock !== BLOCKS.WATER) {
            c4.stuck = true;
            c4.vel.set(0, 0, 0);
          } else {
            c4.pos.set(nx, ny, nz);
            c4.root.position.copy(c4.pos);
            c4.root.rotation.x += dt * 4.5;
          }
        }
      }
    }

    // 1. Flush any voxel edits to Core 2 and dispatch priority-0 chunk rebuilds off-thread
    flushWorkerEdits();
    if (editedLod0Queue.size > 0) {
      for (const [key, coords] of editedLod0Queue) {
        editedLod0Queue.delete(key);
        dispatchEditRebuildToWorker(key, coords.cx, coords.cz);
      }
    }

    // 2. Stage nested LOD 0..4 ring shifts on the second core, then commit atomically in ONE frame (zero Z-fighting, zero holes!)
    syncStreamingRings(player.position.x, player.position.z, false);

    if (
      pendingTargetAnchorKey !== displayedAnchorKey &&
      areAllWantedRingsStaged()
    ) {
      commitStagedRingSwap();
    }

    // Position first-person camera at human eye height (1.50m above feet) + subtle C4 blast shake
    player.getEyePosition(eyePos);
    if (blastShake > 0.001) {
      blastShake = Math.max(0, blastShake - dt * 2.4);
      const mag = blastShake * blastShake * 0.16;
      camera.position.set(
        eyePos.x + Math.sin(elapsed * 53.0) * mag,
        eyePos.y + Math.cos(elapsed * 61.0) * mag,
        eyePos.z + Math.sin(elapsed * 47.0) * mag,
      );
    } else {
      camera.position.copy(eyePos);
    }
    const fwdX = -Math.sin(player.yaw);
    const fwdZ = -Math.cos(player.yaw);
    const lookX = fwdX * Math.cos(player.pitch);
    const lookY = Math.sin(player.pitch);
    const lookZ = fwdZ * Math.cos(player.pitch);
    camera.lookAt(
      camera.position.x + lookX,
      camera.position.y + lookY,
      camera.position.z + lookZ
    );
    camera.updateMatrixWorld(true);
    audioForward.set(lookX, lookY, lookZ);
    spatialAudio.updateListener(camera.position, audioForward);

    // Emit fly-through cloud wake tunnel points while flying through the sky
    if (player.flying && elapsed - lastWakeEmitTime >= 0.16) {
      const moved = Math.hypot(
        eyePos.x - lastWakeEmitPos.x,
        eyePos.y - lastWakeEmitPos.y,
        eyePos.z - lastWakeEmitPos.z,
      );
      if (moved >= 2.2) {
        wakeField.addWakePoint(eyePos, { radius: 8.5, healDuration: 6.5, time: elapsed });
        lastWakeEmitTime = elapsed;
        lastWakeEmitPos.copy(eyePos);
      }
    }

    // Advance VolumeWakeField expiration & sync uniforms across terrain fog + 3-tier CloudLODSystem
    wakeField.update(elapsed);
    wakeField.syncUniforms(batchMat.uniforms);
    skyDome.update(eyePos, elapsed);
    cloudSystem.update(dt, eyePos, elapsed);
    wildlife.update(
      dt,
      player.position,
      elapsed,
      SKY_PRESETS[skyIndexSig.value % SKY_PRESETS.length].id,
      sprinting
    );
    if (elapsed >= nextBirdChirpTime) {
      nextBirdChirpTime = elapsed + 5.0 + Math.random() * 4.5;
      const chirpAt = wildlife.sampleChirpPosition(eyePos, birdChirpPos);
      if (chirpAt) {
        spatialAudio.playBirdChirp(chirpAt);
      }
    }

    // Update starter clearing embers & forest fireflies only when player is near clearing
    const clearingOffsetY = CLEARING_Y_OFFSET_VOXELS * VOXEL_SIZE;
    const distToClearing = Math.hypot(player.position.x - 4.0, player.position.z - 4.0);
    if (distToClearing < 45) {
      ambientMesh.visible = true;
      const fireCx = 66 * VOXEL_SIZE;
      const fireCz = 108 * VOXEL_SIZE;
      const isTwilight = skyIndexSig.value === 2;
      for (let i = 0; i < AMBIENT_COUNT; i++) {
        if (i < 16) {
          const phase = (elapsed * (0.45 + (i % 5) * 0.08) + i * 0.21) % 1;
          const ang = elapsed * 1.4 + i * 1.7;
          const swirl = 0.08 + phase * 0.14;
          const s = (1 - phase * 0.75) * 0.9;
          debrisPos.set(
            fireCx + Math.cos(ang) * swirl,
            clearingOffsetY + 0.62 + phase * 1.35,
            fireCz + Math.sin(ang) * swirl
          );
          debrisScale.set(s, s, s);
        } else {
          const idx = i - 16;
          const baseX = 1.4 + ((idx * 1.37) % 5.4);
          const baseZ = 1.6 + ((idx * 2.13) % 5.0);
          const pulse = (isTwilight ? 1.15 : 0.7) * (0.65 + 0.35 * Math.sin(elapsed * 3.1 + idx * 1.9));
          debrisPos.set(
            baseX + Math.sin(elapsed * 0.65 + idx * 1.3) * 0.45,
            clearingOffsetY + 1.15 + Math.sin(elapsed * 1.1 + idx * 2.1) * 0.38,
            baseZ + Math.cos(elapsed * 0.55 + idx * 1.7) * 0.45
          );
          debrisScale.set(pulse, pulse, pulse);
        }
        debrisQuat.identity();
        debrisMat4.compose(debrisPos, debrisQuat, debrisScale);
        ambientMesh.setMatrixAt(i, debrisMat4);
      }
      debrisScale.set(1, 1, 1);
      ambientMesh.instanceMatrix.needsUpdate = true;
    } else {
      ambientMesh.visible = false;
    }

    // Step falling 5cm debris & instanced GPU particles with dynamic local ground floor
    terrain.sampleColumn(player.position.x, player.position.z, playerColSample);
    debrisWorld.step(dt, {
      integrateDebris: true,
      debrisGravity: -18.0,
      debrisFloorY: playerColSample.surfaceHeightM,
    });
    const activeDebris = syncDebrisInstancedMesh();
    particleSystem.update(dt, playerColSample.surfaceHeightM);

    // Update wireframe highlight box (5cm 1x1 or 15cm 3x3)
    const hit = castFromEye();
    if (hit) {
      const span = brushRadiusSig.value === 0 ? 1 : 3;
      highlightBox.visible = true;
      highlightBox.scale.set(span, span, span);
      highlightBox.position.set(
        (hit.wx + 0.5) * VOXEL_SIZE,
        (hit.wy + 0.5) * VOXEL_SIZE,
        (hit.wz + 0.5) * VOXEL_SIZE
      );
    } else {
      highlightBox.visible = false;
    }

    // Sync local player transform to multiplayer room (20Hz throttled + dirty-checked)
    netClient.sendLocalState(
      player.position.x,
      player.position.y,
      player.position.z,
      player.yaw,
      player.pitch,
      player.flying,
    );

    // Update smoothly interpolated 3D remote player avatars & floating nametag markers
    const remotePlayers = netClient.sampleRemotePlayers();
    avatarManager.sync(remotePlayers, dt, elapsed);
    for (let i = 0; i < remotePlayers.length; i++) {
      const rp = remotePlayers[i];
      let tagPos = nametagVecPool.get(rp.id);
      if (!tagPos) {
        tagPos = new Vector3();
        nametagVecPool.set(rp.id, tagPos);
      }
      tagPos.set(rp.x, rp.y + 1.92, rp.z);
      nametagHud.setMarker({
        id: rp.id,
        label: rp.name,
        sublabel: rp.flying ? 'Flying' : undefined,
        worldPosition: tagPos,
        color: `#${rp.colorHex.toString(16).padStart(6, '0')}`,
      });
    }

    const renderStart = performance.now();
    silhouetteShadows.update(sunDir);
    lightVolumes.update(sunDir, elapsed);
    nearBatcher.update(null, camera);
    lodBatcher.update(null, camera);
    renderer.render(scene, camera);
    nametagHud.syncWithCamera(camera);
    const renderMs = performance.now() - renderStart;

    const totalVisible = nearBatcher.visibleChunks.length + lodBatcher.visibleChunks.length;
    const totalVerts = nearBatcher.mergedVertexCount + lodBatcher.mergedVertexCount;

    perfProfiler.endFrame({
      frameDeltaMs: dt * 1000,
      physicsTotalMs: 0,
      physicsSteps: 1,
      renderMs,
      worldUpdateMs: 0,
      debrisUpdateMs: 0,
      activeBodies: 0,
      totalBodies: 0,
      activeDebris,
      visibleChunks: totalVisible,
      dirtyChunks: worldMesher.pendingCount,
    });

    if (dt > 0) {
      smoothedFps = smoothedFps * 0.9 + (1 / dt) * 0.1;
    }
    hudTimer += dt;
    if (hudTimer >= 0.2) {
      hudTimer = 0;
      const locked = document.pointerLockElement === renderer.domElement ? 'Mouse Locked' : 'Click to Lock';
      const scalePct = Math.round((renderer.resolutionScaler?.getScale() ?? 1) * 100);
      const viewPreset = VIEW_DISTANCE_PRESETS[viewPresetIdxSig.value];
      const biomeName = BIOME_LABELS[playerColSample.biome];
      const modeName = player.flying ? 'Fly' : 'Walk';
      const netLabel =
        netStatusSig.value === 'connected'
          ? `Online · #${roomIdSig.value} (${netClient.getTotalPlayerCount()}p · ${netClient.getRttMs()}ms)`
          : 'Reconnecting...';
      hudText.value = `${Math.round(smoothedFps)} FPS · ${viewPreset.label} · 2 terrain draws · ${totalVisible}/${activeLod0Count + activeDistantTileCount} tiles · ${totalVerts.toLocaleString()} verts · ${scalePct}% res · ${locked}`;
      hudMetaText.value = `Biome: ${biomeName} · Elev: ${player.position.y.toFixed(1)}m · Pos: (${Math.round(player.position.x)}, ${Math.round(player.position.z)}) · Seed #${seedSig.value} · ${modeName} · ${netLabel}`;
    }

    rafId = requestAnimationFrame(frame);
  }

  rafId = requestAnimationFrame(frame);

  return {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (document.pointerLockElement === renderer.domElement) {
        document.exitPointerLock?.();
      }
      renderer.domElement.removeEventListener('click', onCanvasClick);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      overlay.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('resize', onResize);

      for (const c4 of c4Charges) scene.remove(c4.root);
      c4Charges.length = 0;
      c4BodyGeo.dispose();
      c4StrapGeo.dispose();
      c4LedGeo.dispose();
      c4BodyMat.dispose();
      c4StrapMat.dispose();
      c4LedMat.dispose();
      if (saveEditsTimer !== null) {
        clearTimeout(saveEditsTimer);
        saveEditsTimer = null;
      }
      spatialAudio.dispose();
      particleSystem.dispose();
      wildlife.dispose();
      cloudSystem.dispose();
      worldMesher.dispose();

      netClient.dispose();
      avatarManager.dispose();
      nametagHud.dispose();
      nametagVecPool.clear();
      clearAllChunkCaches();
      skyDome.dispose();
      ambientGeo.dispose();
      ambientMat.dispose();
      ambientMesh.dispose();
      debrisGeo.dispose();
      debrisMat.dispose();
      debrisMesh.dispose();
      highlightGeo.dispose();
      highlightMat.dispose();
      nearBatcher.dispose();
      lodBatcher.dispose();
      silhouetteShadows.dispose();
      lightVolumes.dispose();
      batchMat.dispose();
      renderer.dispose();
      scope.dispose();
      document.body.style.overflow = prevOverflow;
      overlay.remove();
    },
  };
}
