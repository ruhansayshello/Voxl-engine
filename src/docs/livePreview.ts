import {
  ACESFilmicToneMapping,
  ChunkBatchRenderer,
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PerspectiveCamera,
  Scene,
  SilhouetteLightVolumes,
  VOXEL_MAT_DIRT,
  VOXEL_MAT_GLASS,
  VOXEL_MAT_GRASS,
  VOXEL_MAT_METAL,
  VOXEL_MAT_STONE,
  VOXEL_MAT_WOOD,
  VoxelSilhouetteShadows,
  VoxelWorld,
  WebGLRenderer,
  buildVoxelChunkGeometry,
  createVoxelPotatoMaterial,
  encodeChunkId,
  type Material,
  type VoxelMesherPaletteEntry,
} from '../engine';

export type PreviewShaderMode = 'potato' | 'lambert' | 'wireframe';

export interface PreviewStats {
  voxels: number;
  vertices: number;
  drawCalls: number;
  softwareGl: boolean;
}

export interface LivePreviewController {
  setShaderMode: (mode: PreviewShaderMode) => void;
  resetCamera: () => void;
  dispose: () => void;
}

export const PREVIEW_CHUNK_X = 24;
export const PREVIEW_CHUNK_Y = 24;
export const PREVIEW_CHUNK_Z = 24;

export const PREVIEW_BLOCKS = {
  AIR: 0,
  GRASS: 1,
  DIRT: 2,
  STONE: 3,
  WOOD: 4,
  METAL: 5,
  CRYSTAL: 6,
} as const;

export const PREVIEW_PALETTE: Record<number, VoxelMesherPaletteEntry> = {
  [PREVIEW_BLOCKS.GRASS]: {
    color: 0x5ca647,
    topColor: 0x6fbe56,
    bottomColor: 0x7c593c,
    shaderMatId: VOXEL_MAT_GRASS,
  },
  [PREVIEW_BLOCKS.DIRT]: {
    color: 0x855e40,
    shaderMatId: VOXEL_MAT_DIRT,
  },
  [PREVIEW_BLOCKS.STONE]: {
    color: 0x7d8895,
    topColor: 0x8e99a6,
    shaderMatId: VOXEL_MAT_STONE,
  },
  [PREVIEW_BLOCKS.WOOD]: {
    color: 0x9b6b42,
    topColor: 0xb07c4f,
    shaderMatId: VOXEL_MAT_WOOD,
  },
  [PREVIEW_BLOCKS.METAL]: {
    color: 0xb4c2d1,
    topColor: 0xcbd7e5,
    shaderMatId: VOXEL_MAT_METAL,
  },
  [PREVIEW_BLOCKS.CRYSTAL]: {
    color: 0xf59e0b,
    topColor: 0xfbbf24,
    shaderMatId: VOXEL_MAT_GLASS,
    emissiveBoost: 1.25,
  },
};

/**
 * Pure deterministic floating-island voxel generator used by the live VOXL preview.
 * Sculpts a tapered stone underside, terraced grass plateau, timber watchtower, and amber beacon.
 */
export function populateDemoIsland(world: VoxelWorld): number {
  world.acquireChunkSlot(encodeChunkId(0, 0), 0, 0, 0);

  const cx = PREVIEW_CHUNK_X / 2;
  const cz = PREVIEW_CHUNK_Z / 2;
  let placed = 0;

  const setBlock = (x: number, y: number, z: number, id: number): void => {
    if (
      x < 0 ||
      x >= PREVIEW_CHUNK_X ||
      y < 0 ||
      y >= PREVIEW_CHUNK_Y ||
      z < 0 ||
      z >= PREVIEW_CHUNK_Z
    ) {
      return;
    }
    const prev = world.getVoxel(x, y, z);
    if (prev === 0 && id !== 0) placed++;
    if (prev !== 0 && id === 0) placed--;
    world.setVoxel(x, y, z, id);
  };

  // Sculpted floating island with tapered rock underside and terraced top
  for (let x = 2; x < PREVIEW_CHUNK_X - 2; x++) {
    for (let z = 2; z < PREVIEW_CHUNK_Z - 2; z++) {
      const dx = (x - cx + 0.5) / 8.8;
      const dz = (z - cz + 0.5) / 8.8;
      const radial = Math.sqrt(dx * dx + dz * dz);
      const ridge =
        Math.sin(x * 0.42) * 0.12 +
        Math.cos(z * 0.37) * 0.12 +
        Math.sin((x + z) * 0.25) * 0.08;

      if (radial + ridge > 1.02) continue;

      const surfaceY =
        radial < 0.48 ? 10 : radial < 0.78 ? 9 : 8;
      const depth = Math.max(
        2,
        Math.round((1.05 - radial) * 7.5 + Math.cos(x * 0.6 - z * 0.5) * 1.1)
      );
      const bottomY = Math.max(1, surfaceY - depth);

      for (let y = bottomY; y <= surfaceY; y++) {
        if (y === surfaceY) {
          setBlock(x, y, z, PREVIEW_BLOCKS.GRASS);
        } else if (y >= surfaceY - 1) {
          setBlock(x, y, z, PREVIEW_BLOCKS.DIRT);
        } else {
          setBlock(x, y, z, PREVIEW_BLOCKS.STONE);
        }
      }
    }
  }

  // Stepped stone plinth + timber watchtower + steel frame + glowing amber beacon
  const tx = 10;
  const tz = 10;
  for (let x = tx; x <= tx + 3; x++) {
    for (let z = tz; z <= tz + 3; z++) {
      setBlock(x, 11, z, PREVIEW_BLOCKS.STONE);
    }
  }

  for (let y = 12; y <= 16; y++) {
    setBlock(tx, y, tz, PREVIEW_BLOCKS.WOOD);
    setBlock(tx + 3, y, tz, PREVIEW_BLOCKS.WOOD);
    setBlock(tx, y, tz + 3, PREVIEW_BLOCKS.WOOD);
    setBlock(tx + 3, y, tz + 3, PREVIEW_BLOCKS.WOOD);
  }

  // Watchtower deck & parapet
  for (let x = tx - 1; x <= tx + 4; x++) {
    for (let z = tz - 1; z <= tz + 4; z++) {
      const isEdge = x === tx - 1 || x === tx + 4 || z === tz - 1 || z === tz + 4;
      setBlock(x, 16, z, isEdge ? PREVIEW_BLOCKS.METAL : PREVIEW_BLOCKS.WOOD);
    }
  }

  // Amber crystal beacon core
  for (let x = tx + 1; x <= tx + 2; x++) {
    for (let z = tz + 1; z <= tz + 2; z++) {
      setBlock(x, 17, z, PREVIEW_BLOCKS.METAL);
      setBlock(x, 18, z, PREVIEW_BLOCKS.CRYSTAL);
      setBlock(x, 19, z, PREVIEW_BLOCKS.CRYSTAL);
    }
  }

  // Small stepped stone arch and stylized voxel tree for silhouette variety
  for (let y = 10; y <= 13; y++) {
    setBlock(6, y, 15, PREVIEW_BLOCKS.WOOD);
  }
  for (let x = 5; x <= 7; x++) {
    for (let z = 14; z <= 16; z++) {
      setBlock(x, 14, z, PREVIEW_BLOCKS.GRASS);
      if (Math.abs(x - 6) + Math.abs(z - 15) <= 1) {
        setBlock(x, 15, z, PREVIEW_BLOCKS.GRASS);
      }
    }
  }

  // Stepped masonry outcrop on opposite flank
  for (let y = 10; y <= 12; y++) {
    setBlock(16, y, 7, PREVIEW_BLOCKS.STONE);
    setBlock(17, y, 7, PREVIEW_BLOCKS.STONE);
  }
  setBlock(16, 13, 7, PREVIEW_BLOCKS.METAL);

  return placed;
}

function detectSoftwareWebGL(gl: WebGL2RenderingContext | null): boolean {
  if (!gl) return true;
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '')
      : String(gl.getParameter(gl.RENDERER) || '');
    return /swiftshader|llvmpipe|software|basic render driver|mesa/i.test(renderer);
  } catch {
    return false;
  }
}

export function mountVoxlLivePreview(
  mountEl: HTMLElement,
  onStats?: (stats: PreviewStats) => void
): LivePreviewController | null {
  mountEl.innerHTML = '';

  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ antialias: true, alpha: false });
  } catch {
    renderFallbackMessage(mountEl);
    return null;
  }

  const gl = renderer.context as WebGL2RenderingContext | null;
  if (!gl) {
    renderer.dispose();
    renderFallbackMessage(mountEl);
    return null;
  }

  const softwareGl = detectSoftwareWebGL(gl);
  const canvas = renderer.domElement;
  canvas.className = 'preview-canvas';
  canvas.setAttribute('data-testid', 'voxl-preview-canvas');
  canvas.setAttribute('aria-label', 'Interactive VOXL WebGL2 voxel island preview');
  mountEl.appendChild(canvas);

  renderer.setPixelRatio(softwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  const bgHex = 0x101620;
  const scene = new Scene();
  scene.background = new Color(bgHex);
  scene.fog = new Fog(bgHex, 34, 95);

  const camera = new PerspectiveCamera(44, 16 / 10, 0.2, 220);

  // Warm key light + cool sky/ground fill
  scene.add(new HemisphereLight(0xa5c8f0, 0x263241, 0.92));
  const sun = new DirectionalLight(0xfff0d4, 1.38);
  sun.position.set(28, 42, 22);
  scene.add(sun);

  const world = new VoxelWorld({
    chunkX: PREVIEW_CHUNK_X,
    chunkY: PREVIEW_CHUNK_Y,
    chunkZ: PREVIEW_CHUNK_Z,
  });
  const voxelCount = populateDemoIsland(world);

  const chunkGeo = buildVoxelChunkGeometry({
    getVoxel: (x, y, z) => world.getVoxel(x, y, z),
    originX: 0,
    originY: 0,
    originZ: 0,
    sizeX: PREVIEW_CHUNK_X,
    sizeY: PREVIEW_CHUNK_Y,
    sizeZ: PREVIEW_CHUNK_Z,
    palette: PREVIEW_PALETTE,
    bakeAO: true,
    encodeColorInVertices: true,
  });

  const potatoMat = createVoxelPotatoMaterial({
    fogEnabled: true,
    fogColor: bgHex,
    fogNear: 34,
    fogFar: 95,
    rimIntensity: 0.42,
  });
  const lambertMat = new MeshLambertMaterial({
    vertexColors: true,
  });
  const wireframeMat = new MeshBasicMaterial({
    color: 0xf59e0b,
    wireframe: true,
  });

  const batcher = new ChunkBatchRenderer({
    maxVertexCount: 65536,
    material: potatoMat,
  });
  batcher.addChunk({
    id: 'island-0,0',
    geometry: chunkGeo,
    position: { x: 0, y: 0, z: 0 },
  });
  scene.add(batcher.mesh);

  const silhouetteShadows = new VoxelSilhouetteShadows({
    getVoxel: (x, y, z) => world.getVoxel(x, y, z),
    sunDirection: sun.position.clone().normalize(),
    preset: 'balanced',
    flattenCasterToGround: true,
    minCasterY: 11,
  });
  silhouetteShadows.registerSlice('island-0,0', {
    originX: 0,
    originY: 10,
    originZ: 0,
    sizeX: PREVIEW_CHUNK_X,
    sizeY: PREVIEW_CHUNK_Y - 10,
    sizeZ: PREVIEW_CHUNK_Z,
  });
  silhouetteShadows.update();
  scene.add(silhouetteShadows.mesh);

  const lightVolumes = new SilhouetteLightVolumes({
    getVoxel: (x, y, z) => world.getVoxel(x, y, z),
    isTranslucent: (id) => id === PREVIEW_BLOCKS.CRYSTAL,
    getTranslucentColor: () => 0xfbbf24,
    sunDirection: sun.position.clone().normalize(),
    preset: 'balanced',
  });
  lightVolumes.registerSlice('island-0,0', {
    originX: 0,
    originY: 10,
    originZ: 0,
    sizeX: PREVIEW_CHUNK_X,
    sizeY: PREVIEW_CHUNK_Y - 10,
    sizeZ: PREVIEW_CHUNK_Z,
  });
  lightVolumes.update();
  scene.add(lightVolumes.group);

  const defaultOrbit = {
    yaw: 0.72,
    pitch: 0.42,
    radius: 31,
    targetX: PREVIEW_CHUNK_X * 0.5,
    targetY: 11.2,
    targetZ: PREVIEW_CHUNK_Z * 0.5,
  };

  let yaw = defaultOrbit.yaw;
  let pitch = defaultOrbit.pitch;
  let radius = defaultOrbit.radius;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let disposed = false;
  let rafId = 0;

  const updateCamera = (): void => {
    const cosPitch = Math.cos(pitch);
    camera.position.set(
      defaultOrbit.targetX + Math.sin(yaw) * cosPitch * radius,
      defaultOrbit.targetY + Math.sin(pitch) * radius,
      defaultOrbit.targetZ + Math.cos(yaw) * cosPitch * radius
    );
    camera.lookAt(defaultOrbit.targetX, defaultOrbit.targetY, defaultOrbit.targetZ);
    camera.updateMatrixWorld(true);
  };

  const renderFrame = (): void => {
    if (disposed) return;
    updateCamera();
    batcher.update(null, camera, renderer, scene);
    renderer.render(scene, camera);
    onStats?.({
      voxels: voxelCount,
      vertices: batcher.mergedVertexCount,
      drawCalls: Math.max(1, batcher.drawCallsLastFrame),
      softwareGl,
    });
  };

  const resize = (): void => {
    if (disposed) return;
    const width = Math.max(320, Math.floor(mountEl.clientWidth || 640));
    const height = Math.max(260, Math.floor(mountEl.clientHeight || 400));
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    renderFrame();
  };

  const onPointerDown = (e: PointerEvent): void => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    yaw -= dx * 0.008;
    pitch = Math.max(0.12, Math.min(1.25, pitch + dy * 0.006));
    renderFrame();
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    canvas.releasePointerCapture?.(e.pointerId);
  };

  const onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    radius = Math.max(18, Math.min(48, radius + e.deltaY * 0.02));
    renderFrame();
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => resize())
      : null;
  resizeObserver?.observe(mountEl);

  resize();

  // Gentle auto-orbit only on hardware GPUs when user does not prefer reduced motion.
  // Software WebGL (headless Chromium / SwiftShader) renders cleanly on demand.
  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  if (!softwareGl && !prefersReducedMotion) {
    let lastTs = performance.now();
    const tick = (now: number): void => {
      if (disposed) return;
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      if (!dragging) {
        yaw += dt * 0.16;
        renderFrame();
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  const materialMap: Record<PreviewShaderMode, Material> = {
    potato: potatoMat,
    lambert: lambertMat,
    wireframe: wireframeMat,
  };

  return {
    setShaderMode(mode: PreviewShaderMode): void {
      if (disposed) return;
      const nextMat = materialMap[mode];
      batcher.mergedMaterial = nextMat;
      batcher.mesh.material = nextMat;
      renderFrame();
    },
    resetCamera(): void {
      if (disposed) return;
      yaw = defaultOrbit.yaw;
      pitch = defaultOrbit.pitch;
      radius = defaultOrbit.radius;
      renderFrame();
    },
    dispose(): void {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      chunkGeo.dispose();
      batcher.dispose();
      silhouetteShadows.dispose();
      lightVolumes.dispose();
      potatoMat.dispose();
      lambertMat.dispose();
      wireframeMat.dispose();
      renderer.dispose();
    },
  };
}

function renderFallbackMessage(mountEl: HTMLElement): void {
  const box = document.createElement('div');
  box.className = 'preview-fallback';
  box.textContent =
    'WebGL2 context unavailable in this browser. VOXL engine APIs remain accessible via window.VOXL.';
  mountEl.appendChild(box);
}
