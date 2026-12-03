import {
  BufferAttribute,
  BufferGeometry,
  Box3,
  Color,
  VOXEL_MAT_DEFAULT,
  VOXEL_MAT_DIRT,
  VOXEL_MAT_GLASS,
  VOXEL_MAT_GRASS,
  VOXEL_MAT_STONE,
  VOXEL_MAT_WOOD,
  Vector3,
  VoxelBlockRegistry,
  type VoxelMesherPaletteEntry,
} from '../engine';

// ============================================================================
// Block IDs & Data-Driven Block Registry (Shared by LOD 0..4, Physics & Audio)
// ============================================================================

export const BLOCKS = {
  AIR: 0,
  GRASS: 1,
  DIRT: 2,
  STONE: 3,
  WOOD: 4,
  LEAVES: 5,
  BRICK: 6,
  LANTERN: 7,
  WATER: 8,
  SAND: 9,
  SNOW: 10,
  PINE_LEAVES: 11,
  GRAVEL: 12,
  DARK_STONE: 13,
  JUNGLE_WOOD: 14,
  JUNGLE_LEAVES: 15,
  BIRCH_WOOD: 16,
  MOSSY_STONE: 17,
  VINE: 18,
  CACTUS: 19,
  FLOWER_RED: 20,
  FLOWER_YELLOW: 21,
  FLOWER_BLUE: 22,
  TALL_GRASS: 23,
  MUSHROOM: 24,
  LILY_PAD: 25,
} as const;

export const MICRO_VOXEL_BLOCK_REGISTRY = new VoxelBlockRegistry([
  {
    id: BLOCKS.GRASS,
    name: 'grass',
    color: 0x569c42,
    topColor: 0x6cb852,
    bottomColor: 0x7c593c,
    shaderMatId: VOXEL_MAT_GRASS,
    hardness: 0.6,
    blastResistance: 0.6,
    soundGroup: 'grass',
  },
  {
    id: BLOCKS.DIRT,
    name: 'dirt',
    color: 0x855e40,
    topColor: 0x926949,
    shaderMatId: VOXEL_MAT_DIRT,
    hardness: 0.5,
    blastResistance: 0.5,
    soundGroup: 'dirt',
  },
  {
    id: BLOCKS.STONE,
    name: 'stone',
    color: 0x828d99,
    topColor: 0x95a0ac,
    bottomColor: 0x67717c,
    shaderMatId: VOXEL_MAT_STONE,
    hardness: 1.5,
    blastResistance: 6.0,
    soundGroup: 'stone',
  },
  {
    id: BLOCKS.WOOD,
    name: 'wood',
    color: 0x94653e,
    topColor: 0xa8764c,
    bottomColor: 0x785030,
    shaderMatId: VOXEL_MAT_WOOD,
    hardness: 1.0,
    blastResistance: 2.0,
    soundGroup: 'wood',
  },
  {
    id: BLOCKS.LEAVES,
    name: 'leaves',
    color: 0x3b843e,
    topColor: 0x4da04e,
    bottomColor: 0x2d6831,
    shaderMatId: VOXEL_MAT_GRASS,
    hardness: 0.2,
    blastResistance: 0.2,
    soundGroup: 'leaves',
  },
  {
    id: BLOCKS.BRICK,
    name: 'brick',
    color: 0xb65d44,
    topColor: 0xc56b52,
    bottomColor: 0x914631,
    shaderMatId: VOXEL_MAT_STONE,
    hardness: 1.8,
    blastResistance: 6.0,
    soundGroup: 'stone',
  },
  {
    id: BLOCKS.LANTERN,
    name: 'lantern',
    color: 0xfbbf24,
    topColor: 0xfde68a,
    shaderMatId: VOXEL_MAT_GLASS,
    hardness: 0.4,
    blastResistance: 0.5,
    lightEmission: 15,
    emissiveBoost: 1.35,
    soundGroup: 'glass',
  },
  {
    id: BLOCKS.WATER,
    name: 'water',
    color: 0x2584bc,
    topColor: 0x38a3dc,
    shaderMatId: VOXEL_MAT_GLASS,
    solid: false,
    fluid: true,
    transparent: false,
    opaque: false,
    hardness: 0,
    blastResistance: 100,
    soundGroup: 'water',
  },
  {
    id: BLOCKS.SAND,
    name: 'sand',
    color: 0xd9c28c,
    topColor: 0xe6d09c,
    shaderMatId: VOXEL_MAT_DEFAULT,
    hardness: 0.5,
    blastResistance: 0.5,
    soundGroup: 'sand',
  },
  {
    id: BLOCKS.SNOW,
    name: 'snow',
    color: 0xedf4fc,
    topColor: 0xf8fbff,
    bottomColor: 0xcbd8e6,
    shaderMatId: VOXEL_MAT_DEFAULT,
    hardness: 0.3,
    blastResistance: 0.2,
    soundGroup: 'snow',
  },
  {
    id: BLOCKS.PINE_LEAVES,
    name: 'pine_leaves',
    color: 0x2a6638,
    topColor: 0x367d46,
    bottomColor: 0x1e4b28,
    shaderMatId: VOXEL_MAT_GRASS,
    hardness: 0.2,
    blastResistance: 0.2,
    soundGroup: 'leaves',
  },
  {
    id: BLOCKS.GRAVEL,
    name: 'gravel',
    color: 0x787d84,
    topColor: 0x8a8f96,
    shaderMatId: VOXEL_MAT_STONE,
    hardness: 0.6,
    blastResistance: 0.6,
    soundGroup: 'sand',
  },
  {
    id: BLOCKS.DARK_STONE,
    name: 'dark_stone',
    color: 0x5c6672,
    topColor: 0x6b7582,
    shaderMatId: VOXEL_MAT_STONE,
    hardness: 2.0,
    blastResistance: 7.0,
    soundGroup: 'stone',
  },
  {
    id: BLOCKS.JUNGLE_WOOD,
    name: 'jungle_wood',
    color: 0x6b4b2f,
    topColor: 0x7f5b3a,
    bottomColor: 0x523720,
    shaderMatId: VOXEL_MAT_WOOD,
    hardness: 1.1,
    blastResistance: 2.2,
    soundGroup: 'wood',
  },
  {
    id: BLOCKS.JUNGLE_LEAVES,
    name: 'jungle_leaves',
    color: 0x227c34,
    topColor: 0x2fa044,
    bottomColor: 0x185a24,
    shaderMatId: VOXEL_MAT_GRASS,
    hardness: 0.2,
    blastResistance: 0.2,
    soundGroup: 'leaves',
  },
  {
    id: BLOCKS.BIRCH_WOOD,
    name: 'birch_wood',
    color: 0xd9d4c7,
    topColor: 0xe6e1d5,
    bottomColor: 0x8a8376,
    shaderMatId: VOXEL_MAT_WOOD,
    hardness: 0.9,
    blastResistance: 1.8,
    soundGroup: 'wood',
  },
  {
    id: BLOCKS.MOSSY_STONE,
    name: 'mossy_stone',
    color: 0x617a65,
    topColor: 0x4f844c,
    bottomColor: 0x525d58,
    shaderMatId: VOXEL_MAT_STONE,
    hardness: 1.7,
    blastResistance: 6.5,
    soundGroup: 'stone',
  },
  {
    id: BLOCKS.VINE,
    name: 'vine',
    color: 0x2d823b,
    topColor: 0x3b9b49,
    bottomColor: 0x1f5e29,
    shaderMatId: VOXEL_MAT_GRASS,
    solid: false,
    opaque: false,
    hardness: 0.1,
    blastResistance: 0.1,
    soundGroup: 'leaves',
  },
  {
    id: BLOCKS.CACTUS,
    name: 'cactus',
    color: 0x398c42,
    topColor: 0x4ca655,
    bottomColor: 0x2a6931,
    shaderMatId: VOXEL_MAT_GRASS,
    hardness: 0.4,
    blastResistance: 0.4,
    soundGroup: 'leaves',
  },
  {
    id: BLOCKS.FLOWER_RED,
    name: 'flower_red',
    color: 0xd93b3e,
    topColor: 0xf25255,
    bottomColor: 0x3d8236,
    shaderMatId: VOXEL_MAT_GRASS,
    solid: false,
    opaque: false,
    hardness: 0.05,
    blastResistance: 0.05,
    soundGroup: 'leaves',
  },
  {
    id: BLOCKS.FLOWER_YELLOW,
    name: 'flower_yellow',
    color: 0xebbc28,
    topColor: 0xfbd54d,
    bottomColor: 0x3d8236,
    shaderMatId: VOXEL_MAT_GRASS,
    solid: false,
    opaque: false,
    hardness: 0.05,
    blastResistance: 0.05,
    soundGroup: 'leaves',
  },
  {
    id: BLOCKS.FLOWER_BLUE,
    name: 'flower_blue',
    color: 0x4a9ee8,
    topColor: 0x6cb8f8,
    bottomColor: 0x3d8236,
    shaderMatId: VOXEL_MAT_GRASS,
    solid: false,
    opaque: false,
    hardness: 0.05,
    blastResistance: 0.05,
    soundGroup: 'leaves',
  },
  {
    id: BLOCKS.TALL_GRASS,
    name: 'tall_grass',
    color: 0x49963b,
    topColor: 0x5eb24b,
    bottomColor: 0x37732c,
    shaderMatId: VOXEL_MAT_GRASS,
    solid: false,
    opaque: false,
    hardness: 0.05,
    blastResistance: 0.05,
    soundGroup: 'grass',
  },
  {
    id: BLOCKS.MUSHROOM,
    name: 'mushroom',
    color: 0xc94a38,
    topColor: 0xe3624f,
    bottomColor: 0xded2bd,
    shaderMatId: VOXEL_MAT_DEFAULT,
    solid: false,
    opaque: false,
    hardness: 0.1,
    blastResistance: 0.1,
    soundGroup: 'grass',
  },
  {
    id: BLOCKS.LILY_PAD,
    name: 'lily_pad',
    color: 0x328543,
    topColor: 0x43a154,
    bottomColor: 0x225e2e,
    shaderMatId: VOXEL_MAT_GRASS,
    solid: false,
    opaque: false,
    hardness: 0.05,
    blastResistance: 0.05,
    soundGroup: 'leaves',
  },
]);

export const MICRO_VOXEL_PALETTE: Record<number, VoxelMesherPaletteEntry> =
  MICRO_VOXEL_BLOCK_REGISTRY.toMesherPalette();

// ============================================================================
// Multi-Biome Procedural Terrain Generator (Infinite Space)
// ============================================================================

export type BiomeId =
  | 'plains'
  | 'forest'
  | 'jungle'
  | 'taiga'
  | 'desert'
  | 'mountains'
  | 'snowy_peaks'
  | 'beach'
  | 'river';

export const BIOME_LABELS: Record<BiomeId, string> = {
  plains: 'Meadow Plains',
  forest: 'Oak & Birch Forest',
  jungle: 'Tropical Jungle',
  taiga: 'Alpine Taiga',
  desert: 'Sunlit Dunes',
  mountains: 'Highland Cliffs',
  snowy_peaks: 'Snowy Peaks',
  beach: 'Palm Shore',
  river: 'River Valley',
};

export const SEA_LEVEL_M = 0.0;
export const CLEARING_CENTER_X = 4.0;
export const CLEARING_CENTER_Z = 4.0;
export const CLEARING_BASE_HEIGHT_M = 1.4; // Scenic low ridge overlooking river & mountains
export const TREE_GRID_STEP_M = 5.0; // Dense shared world-space tree grid across LOD 0..3
export const PROP_GRID_STEP_M = 2.4; // Ground-level flora, boulders, cacti, reeds & lily pads
export const LANDMARK_GRID_STEP_M = 46.0; // Ancient mossy stone ruins & stepped jungle temples

export interface TerrainColumnSample {
  /** Surface elevation in meters (continuous, quantizable to any LOD cell). */
  surfaceHeightM: number;
  /** True if this column sits below sea level and has water on top. */
  hasWater: boolean;
  /** Water surface elevation in meters (SEA_LEVEL_M when underwater). */
  waterHeightM: number;
  /** Biome classification at (wx, wz). */
  biome: BiomeId;
  /** Topmost solid surface block ID. */
  surfaceBlock: number;
  /** Subsurface block ID (dirt/sand/stone) for cliff walls. */
  subsurfaceBlock: number;
  /** Deep cliff bedrock/stone block ID. */
  deepBlock: number;
  /** Biome color tint multiplier (0.85..1.12) for organic foliage/grass variation. */
  tintR: number;
  tintG: number;
  tintB: number;
  /** 0..1 blend weight for the hand-crafted 5cm starting clearing (1 = inside clearing). */
  clearingWeight: number;
}

export type TreeSpecies = 'oak' | 'birch' | 'pine' | 'jungle' | 'palm';

export interface WorldTreeDescriptor {
  worldX: number;
  worldZ: number;
  groundY: number;
  type: TreeSpecies;
  heightM: number;
  canopyRadiusM: number;
  trunkRadiusM: number;
  leanX: number;
  leanZ: number;
  hasVines: boolean;
  seedHash: number;
  tintR: number;
  tintG: number;
  tintB: number;
}

export type WorldPropKind =
  | 'bush'
  | 'boulder'
  | 'fallen_log'
  | 'cactus'
  | 'reeds'
  | 'lily_pad'
  | 'flower_patch'
  | 'tall_grass'
  | 'mushroom_cluster';

export interface WorldPropDescriptor {
  worldX: number;
  worldZ: number;
  groundY: number;
  kind: WorldPropKind;
  radiusM: number;
  heightM: number;
  blockId: number;
  rotY: number;
  seedHash: number;
}

export type WorldLandmarkKind = 'jungle_temple' | 'mossy_ruin';

export interface WorldLandmarkDescriptor {
  worldX: number;
  worldZ: number;
  groundY: number;
  kind: WorldLandmarkKind;
  halfSizeM: number;
  heightM: number;
  seedHash: number;
}

export interface ProceduralTerrainConfig {
  seed: number;
  /** When true, gently blends the terrain around (4m, 4m) so the starter 5cm cottage clearing sits smoothly in the world. */
  includeStarterClearing?: boolean;
}

function hash2Int(x: number, z: number, seed: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(seed, 1442695041);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Fast deterministic 2D value noise returning [-1, 1]. */
function valueNoise2D(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = fade(x - ix);
  const fz = fade(z - iz);

  const a = hash2Int(ix, iz, seed);
  const b = hash2Int(ix + 1, iz, seed);
  const c = hash2Int(ix, iz + 1, seed);
  const d = hash2Int(ix + 1, iz + 1, seed);

  const v = lerp(lerp(a, b, fx), lerp(c, d, fx), fz);
  return v * 2.0 - 1.0;
}

function fbm2D(x: number, z: number, seed: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1.0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2D(x * freq, z * freq, seed + i * 1013);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

/** Ridged multifractal noise [0..1] for dramatic mountain spines & cliffs. */
function ridged2D(x: number, z: number, seed: number, octaves: number): number {
  let sum = 0;
  let amp = 0.55;
  let freq = 1.0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = 1.0 - Math.abs(valueNoise2D(x * freq, z * freq, seed + i * 2029));
    sum += amp * n * n;
    norm += amp;
    amp *= 0.48;
    freq *= 2.07;
  }
  return sum / norm;
}

const _scratchTreeCol: TerrainColumnSample = {
  surfaceHeightM: 0,
  hasWater: false,
  waterHeightM: SEA_LEVEL_M,
  biome: 'plains',
  surfaceBlock: BLOCKS.GRASS,
  subsurfaceBlock: BLOCKS.DIRT,
  deepBlock: BLOCKS.STONE,
  tintR: 1,
  tintG: 1,
  tintB: 1,
  clearingWeight: 0,
};

function packGridCellKey(cellX: number, cellZ: number): number {
  return (((cellX + 32768) & 0xffff) << 16) | ((cellZ + 32768) & 0xffff);
}

interface VoxelColumnCacheSlot {
  vx: number;
  vz: number;
  voxelSize: number;
  surfaceVy: number;
  waterVy: number;
  hasWater: boolean;
  surfaceBlock: number;
  subsurfaceBlock: number;
  deepBlock: number;
  maxFeatureVy: number;
  landmark: WorldLandmarkDescriptor | null;
  trees: WorldTreeDescriptor[];
  prop: WorldPropDescriptor | null;
}

const VOXEL_COL_CACHE_MASK = 1023;
const VOXEL_3D_CACHE_MASK = 8191;

export class ProceduralTerrain {
  readonly seed: number;
  readonly includeStarterClearing: boolean;

  private readonly _landmarkCache = new Map<number, WorldLandmarkDescriptor | null>();
  private readonly _treeCache = new Map<number, WorldTreeDescriptor | null>();
  private readonly _propCache = new Map<number, WorldPropDescriptor | null>();
  private readonly _voxelColCache: VoxelColumnCacheSlot[];
  private readonly _v3Vx = new Int32Array(VOXEL_3D_CACHE_MASK + 1).fill(0x7fffffff);
  private readonly _v3Vy = new Int32Array(VOXEL_3D_CACHE_MASK + 1).fill(0x7fffffff);
  private readonly _v3Vz = new Int32Array(VOXEL_3D_CACHE_MASK + 1).fill(0x7fffffff);
  private readonly _v3Val = new Uint8Array(VOXEL_3D_CACHE_MASK + 1);

  constructor(config: ProceduralTerrainConfig) {
    this.seed = config.seed | 0;
    this.includeStarterClearing = config.includeStarterClearing ?? true;
    this._voxelColCache = new Array<VoxelColumnCacheSlot>(VOXEL_COL_CACHE_MASK + 1);
    for (let i = 0; i <= VOXEL_COL_CACHE_MASK; i++) {
      this._voxelColCache[i] = {
        vx: 0x7fffffff,
        vz: 0x7fffffff,
        voxelSize: -1,
        surfaceVy: 0,
        waterVy: 0,
        hasWater: false,
        surfaceBlock: BLOCKS.GRASS,
        subsurfaceBlock: BLOCKS.DIRT,
        deepBlock: BLOCKS.STONE,
        maxFeatureVy: -0x7fffffff,
        landmark: null,
        trees: [],
        prop: null,
      };
    }
  }

  /**
   * Deterministic multi-biome terrain column evaluation at any world meter `(wx, wz)`.
   * Zero heap allocation alternative: pass `out` to reuse a single TerrainColumnSample object.
   */
  sampleColumn(wx: number, wz: number, out?: TerrainColumnSample): TerrainColumnSample {
    const res: TerrainColumnSample = out ?? {
      surfaceHeightM: 0,
      hasWater: false,
      waterHeightM: SEA_LEVEL_M,
      biome: 'plains',
      surfaceBlock: BLOCKS.GRASS,
      subsurfaceBlock: BLOCKS.DIRT,
      deepBlock: BLOCKS.STONE,
      tintR: 1,
      tintG: 1,
      tintB: 1,
      clearingWeight: 0,
    };

    const s = this.seed;

    // 1. Macro Continentalness (oceans/lakes -> plains -> foothills -> mountain ranges)
    const cont = fbm2D(wx * 0.0024, wz * 0.0024, s + 17, 4);
    // 2. Mountain Ridge Spine + Erosion
    const ridge = ridged2D(wx * 0.0038, wz * 0.0038, s + 911, 4);
    const detail = fbm2D(wx * 0.018, wz * 0.018, s + 4093, 3);
    const micro = valueNoise2D(wx * 0.065, wz * 0.065, s + 7919);

    // 3. Temperature & Moisture for distinct biomes
    const temp = fbm2D(wx * 0.0019 + 41.2, wz * 0.0019 - 17.8, s + 5501, 3);
    const moisture = fbm2D(wx * 0.0021 - 23.4, wz * 0.0021 + 61.7, s + 8231, 3);

    // 4. Winding rivers carved through lowlands
    const riverNoise = Math.abs(fbm2D(wx * 0.0034 + 11.3, wz * 0.0034 - 5.9, s + 3313, 3));
    const riverCarve = 1.0 - smoothstep(0.025, 0.115, riverNoise);

    // Compute raw height in meters (-7m lakebed up to +62m alpine peaks)
    const lowlandH = 2.6 + cont * 11.0 + detail * 3.4 + micro * 0.55;
    const mountainMask = smoothstep(0.10, 0.56, cont + ridge * 0.42);
    const mountainH = mountainMask * (ridge * 46.0 + Math.max(0, detail) * 10.0);

    // Terraced plateau stepping on medium-high slopes
    let heightM = lowlandH + mountainH;
    if (heightM > 8.0 && heightM < 32.0) {
      const stepY = Math.floor(heightM / 3.0) * 3.0;
      heightM = lerp(heightM, stepY + smoothstep(0.2, 0.8, (heightM - stepY) / 3.0) * 3.0, 0.28);
    }

    // Carve river valleys cleanly toward below sea level (softened in high mountains)
    const riverStrength = riverCarve * (1.0 - mountainMask * 0.78);
    if (riverStrength > 0.01) {
      heightM = lerp(heightM, -2.6 + micro * 0.4, riverStrength * 0.92);
    }

    // Smoothly blend starter 5cm clearing plateau around (4m, 4m) so cottage & pond meet seamlessly
    let clearingWeight = 0;
    let nearJungleBoost = 0;
    if (this.includeStarterClearing) {
      const cdx = wx - CLEARING_CENTER_X;
      const cdz = wz - CLEARING_CENTER_Z;
      const cDist = Math.hypot(cdx, cdz);
      if (cDist < 17.0) {
        clearingWeight = 1.0 - smoothstep(6.8, 16.5, cDist);
        heightM = lerp(heightM, CLEARING_BASE_HEIGHT_M, clearingWeight);
      }
      // Keep the nearby tropical jungle ridge (+X / -Z) gently lifted above river level so players discover dense jungle right away
      const jDist = Math.hypot(wx - 46.0, wz + 28.0);
      if (jDist < 42.0) {
        nearJungleBoost = 1.0 - smoothstep(22.0, 42.0, jDist);
        if (heightM < 3.4) {
          heightM = lerp(heightM, 3.4 + micro * 0.45, nearJungleBoost * 0.85);
        }
      }
    }

    const hasWater = heightM < SEA_LEVEL_M;
    const waterHeightM = SEA_LEVEL_M;

    // 5. Biome & Surface Material Classification
    let biome: BiomeId = 'plains';
    let surfaceBlock: number = BLOCKS.GRASS;
    let subsurfaceBlock: number = BLOCKS.DIRT;
    let deepBlock: number = BLOCKS.STONE;
    let tintR = 1.0;
    let tintG = 1.0;
    let tintB = 1.0;

    if (clearingWeight > 0.45) {
      biome = 'plains';
      surfaceBlock = BLOCKS.GRASS;
      subsurfaceBlock = BLOCKS.DIRT;
      deepBlock = BLOCKS.STONE;
      tintR = 1.02;
      tintG = 1.03;
      tintB = 0.96;
    } else if (hasWater) {
      biome = riverStrength > 0.35 ? 'river' : 'beach';
      surfaceBlock = heightM > -1.8 ? BLOCKS.SAND : BLOCKS.GRAVEL;
      subsurfaceBlock = BLOCKS.DIRT;
      deepBlock = BLOCKS.DARK_STONE;
    } else if (heightM < 1.15) {
      biome = 'beach';
      surfaceBlock = BLOCKS.SAND;
      subsurfaceBlock = BLOCKS.SAND;
      deepBlock = BLOCKS.STONE;
    } else if (heightM > 29.0 + temp * 5.0) {
      biome = 'snowy_peaks';
      surfaceBlock = BLOCKS.SNOW;
      subsurfaceBlock = BLOCKS.STONE;
      deepBlock = BLOCKS.DARK_STONE;
    } else if (heightM > 19.5 || mountainMask > 0.62) {
      biome = 'mountains';
      surfaceBlock = heightM > 23.0 ? BLOCKS.STONE : BLOCKS.GRAVEL;
      subsurfaceBlock = BLOCKS.STONE;
      deepBlock = BLOCKS.DARK_STONE;
    } else {
      const effTemp = temp + nearJungleBoost * 0.48;
      const effMoisture = moisture + nearJungleBoost * 0.55;

      if (effTemp > 0.24 && effMoisture < -0.05) {
        biome = 'desert';
        surfaceBlock = BLOCKS.SAND;
        subsurfaceBlock = BLOCKS.SAND;
        deepBlock = BLOCKS.STONE;
      } else if (effTemp < -0.16) {
        biome = 'taiga';
        surfaceBlock = heightM > 16.5 ? BLOCKS.SNOW : BLOCKS.GRASS;
        subsurfaceBlock = BLOCKS.DIRT;
        deepBlock = BLOCKS.STONE;
        tintR = 0.86;
        tintG = 0.96;
        tintB = 0.94;
      } else if (effTemp > 0.04 && effMoisture > 0.09) {
        biome = 'jungle';
        surfaceBlock = BLOCKS.GRASS;
        subsurfaceBlock = BLOCKS.DIRT;
        deepBlock = BLOCKS.MOSSY_STONE;
        tintR = 0.82;
        tintG = 1.06;
        tintB = 0.78;
      } else if (effMoisture > -0.05) {
        biome = 'forest';
        surfaceBlock = BLOCKS.GRASS;
        subsurfaceBlock = BLOCKS.DIRT;
        deepBlock = BLOCKS.STONE;
        tintR = 0.94;
        tintG = 1.03;
        tintB = 0.90;
      } else {
        biome = 'plains';
        surfaceBlock = BLOCKS.GRASS;
        subsurfaceBlock = BLOCKS.DIRT;
        deepBlock = BLOCKS.STONE;
        tintR = 1.04;
        tintG = 1.04;
        tintB = 0.92;
      }
    }

    res.surfaceHeightM = heightM;
    res.hasWater = hasWater;
    res.waterHeightM = waterHeightM;
    res.biome = biome;
    res.surfaceBlock = surfaceBlock;
    res.subsurfaceBlock = subsurfaceBlock;
    res.deepBlock = deepBlock;
    res.tintR = tintR;
    res.tintG = tintG;
    res.tintB = tintB;
    res.clearingWeight = clearingWeight;
    return res;
  }

  /**
   * World-space deterministic ancient ruin / stepped jungle temple query on a `LANDMARK_GRID_STEP_M` (46m) grid.
   */
  getLandmarkInGridCell(cellX: number, cellZ: number): WorldLandmarkDescriptor | null {
    const key = packGridCellKey(cellX, cellZ);
    const cached = this._landmarkCache.get(key);
    if (cached !== undefined) return cached;

    const computed = this._computeLandmarkInGridCell(cellX, cellZ);
    if (this._landmarkCache.size >= 4096) this._landmarkCache.clear();
    this._landmarkCache.set(key, computed);
    return computed;
  }

  private _computeLandmarkInGridCell(cellX: number, cellZ: number): WorldLandmarkDescriptor | null {
    const isHeroCell = this.includeStarterClearing && cellX === 0 && cellZ === -1;
    const r = hash2Int(cellX, cellZ, this.seed + 77317);
    if (!isHeroCell && r >= 0.30) return null;

    const jx = isHeroCell ? 0.68 : 0.25 + hash2Int(cellX, cellZ, this.seed + 81929) * 0.50;
    const jz = isHeroCell ? 0.56 : 0.25 + hash2Int(cellX, cellZ, this.seed + 91237) * 0.50;
    const worldX = (cellX + jx) * LANDMARK_GRID_STEP_M;
    const worldZ = (cellZ + jz) * LANDMARK_GRID_STEP_M;

    if (
      this.includeStarterClearing &&
      Math.hypot(worldX - CLEARING_CENTER_X, worldZ - CLEARING_CENTER_Z) < 19.0
    ) {
      return null;
    }

    const col = this.sampleColumn(worldX, worldZ, _scratchLandmarkCol);
    if (col.hasWater || col.clearingWeight > 0.15) return null;
    if (col.surfaceHeightM < 1.25 || col.surfaceHeightM > 19.5) return null;
    if (col.biome === 'snowy_peaks' || col.biome === 'mountains') return null;

    const kind: WorldLandmarkKind =
      col.biome === 'jungle' || isHeroCell || r < 0.14 ? 'jungle_temple' : 'mossy_ruin';
    const halfSizeM = kind === 'jungle_temple' ? 3.0 : 2.6;
    const heightM = kind === 'jungle_temple' ? 3.8 : 3.2;

    return {
      worldX,
      worldZ,
      groundY: col.surfaceHeightM,
      kind,
      halfSizeM,
      heightM,
      seedHash: hash2Int(cellX, cellZ, this.seed + 65437),
    };
  }

  forEachLandmarkInBounds(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    cb: (landmark: WorldLandmarkDescriptor) => void,
    marginM = 0,
  ): void {
    const cx0 = Math.floor((minX - marginM) / LANDMARK_GRID_STEP_M);
    const cx1 = Math.floor((maxX + marginM) / LANDMARK_GRID_STEP_M);
    const cz0 = Math.floor((minZ - marginM) / LANDMARK_GRID_STEP_M);
    const cz1 = Math.floor((maxZ + marginM) / LANDMARK_GRID_STEP_M);
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const lm = this.getLandmarkInGridCell(cx, cz);
        if (!lm) continue;
        if (
          lm.worldX >= minX - marginM &&
          lm.worldX < maxX + marginM &&
          lm.worldZ >= minZ - marginM &&
          lm.worldZ < maxZ + marginM
        ) {
          cb(lm);
        }
      }
    }
  }

  private isInsideAnyLandmarkFootprint(wx: number, wz: number, extraPad = 1.6): boolean {
    const lx = Math.floor(wx / LANDMARK_GRID_STEP_M);
    const lz = Math.floor(wz / LANDMARK_GRID_STEP_M);
    const lm = this.getLandmarkInGridCell(lx, lz);
    if (!lm) return false;
    return (
      Math.abs(wx - lm.worldX) <= lm.halfSizeM + extraPad &&
      Math.abs(wz - lm.worldZ) <= lm.halfSizeM + extraPad
    );
  }

  /**
   * World-space deterministic 5-species tree query on a tight `TREE_GRID_STEP_M` (5.0m) grid.
   * Supports lush tropical jungle giants (with vines), dense oaks & birches, alpine pines,
   * and curving coastal/oasis palm trees with zero popping across LOD 0..3.
   */
  getTreeInGridCell(cellX: number, cellZ: number): WorldTreeDescriptor | null {
    const key = packGridCellKey(cellX, cellZ);
    const cached = this._treeCache.get(key);
    if (cached !== undefined) return cached;

    const computed = this._computeTreeInGridCell(cellX, cellZ);
    if (this._treeCache.size >= 16384) this._treeCache.clear();
    this._treeCache.set(key, computed);
    return computed;
  }

  private _computeTreeInGridCell(cellX: number, cellZ: number): WorldTreeDescriptor | null {
    const r = hash2Int(cellX, cellZ, this.seed + 19381);
    if (r >= 0.80) return null;

    const jx = 0.20 + hash2Int(cellX, cellZ, this.seed + 41117) * 0.60;
    const jz = 0.20 + hash2Int(cellX, cellZ, this.seed + 52237) * 0.60;
    const worldX = (cellX + jx) * TREE_GRID_STEP_M;
    const worldZ = (cellZ + jz) * TREE_GRID_STEP_M;

    // Keep starter clearing (0..8m) + margin reserved for hand-crafted cottage & hero trees
    if (
      this.includeStarterClearing &&
      worldX > -2.2 &&
      worldX < 10.2 &&
      worldZ > -2.2 &&
      worldZ < 10.2
    ) {
      return null;
    }

    if (this.isInsideAnyLandmarkFootprint(worldX, worldZ, 1.8)) return null;

    const col = this.sampleColumn(worldX, worldZ, _scratchTreeCol);
    if (col.hasWater || col.clearingWeight > 0.2) return null;
    if (col.surfaceHeightM > 24.0 || col.surfaceHeightM < 0.25) return null;

    let prob = 0;
    if (col.biome === 'jungle') prob = 0.78;
    else if (col.biome === 'forest') prob = 0.62;
    else if (col.biome === 'taiga') prob = 0.54;
    else if (col.biome === 'plains') prob = 0.14;
    else if (col.biome === 'beach') prob = 0.26;
    else if (col.biome === 'desert' && col.surfaceHeightM < 2.2) prob = 0.08;
    else return null;

    if (r >= prob) return null;

    const r2 = hash2Int(cellX, cellZ, this.seed + 29411);
    const r3 = hash2Int(cellX, cellZ, this.seed + 61991);
    const ang = r3 * Math.PI * 2;

    let type: TreeSpecies = 'oak';
    if (col.biome === 'beach' || col.biome === 'desert') {
      type = 'palm';
    } else if (col.biome === 'jungle') {
      type = r2 > 0.16 ? 'jungle' : 'palm';
    } else if (col.biome === 'taiga') {
      type = 'pine';
    } else if (col.biome === 'forest') {
      type = r2 < 0.46 ? 'oak' : r2 < 0.82 ? 'birch' : 'pine';
    } else {
      type = r2 > 0.62 ? 'birch' : 'oak';
    }

    let heightM = 4.2;
    let canopyRadiusM = 1.6;
    let trunkRadiusM = 0.22;
    let leanX = 0;
    let leanZ = 0;
    let hasVines = false;

    if (type === 'jungle') {
      const isGiant = r2 > 0.48;
      heightM = isGiant ? 7.2 + r3 * 3.8 : 4.8 + r3 * 2.2;
      canopyRadiusM = isGiant ? 2.15 + r3 * 0.95 : 1.55 + r3 * 0.55;
      trunkRadiusM = isGiant ? 0.32 : 0.24;
      hasVines = true;
    } else if (type === 'palm') {
      heightM = 4.2 + r3 * 2.1;
      canopyRadiusM = 1.55 + r2 * 0.45;
      trunkRadiusM = 0.16;
      const leanMag = 0.65 + r2 * 0.65;
      leanX = Math.cos(ang) * leanMag;
      leanZ = Math.sin(ang) * leanMag;
    } else if (type === 'birch') {
      heightM = 4.6 + r3 * 2.2;
      canopyRadiusM = 1.25 + r2 * 0.45;
      trunkRadiusM = 0.16;
    } else if (type === 'pine') {
      heightM = 4.8 + r3 * 3.0;
      canopyRadiusM = 1.35 + r2 * 0.5;
      trunkRadiusM = 0.19;
    } else {
      heightM = 3.8 + r3 * 2.1;
      canopyRadiusM = 1.55 + r2 * 0.65;
      trunkRadiusM = 0.22;
    }

    return {
      worldX,
      worldZ,
      groundY: col.surfaceHeightM,
      type,
      heightM,
      canopyRadiusM,
      trunkRadiusM,
      leanX,
      leanZ,
      hasVines,
      seedHash: r3,
      tintR: col.tintR * (0.94 + r2 * 0.12),
      tintG: col.tintG * (0.94 + r3 * 0.12),
      tintB: col.tintB * (0.94 + r2 * 0.10),
    };
  }

  /**
   * Invokes `cb` for every world-space tree whose trunk falls inside `[minX, maxX) x [minZ, maxZ)`.
   * Pass `marginM > 0` when querying overlapping canopies (e.g. when populating a 5cm LOD-0 chunk).
   */
  forEachTreeInBounds(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    cb: (tree: WorldTreeDescriptor) => void,
    marginM = 0,
  ): void {
    const cx0 = Math.floor((minX - marginM) / TREE_GRID_STEP_M);
    const cx1 = Math.floor((maxX + marginM) / TREE_GRID_STEP_M);
    const cz0 = Math.floor((minZ - marginM) / TREE_GRID_STEP_M);
    const cz1 = Math.floor((maxZ + marginM) / TREE_GRID_STEP_M);

    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const tree = this.getTreeInGridCell(cx, cz);
        if (!tree) continue;
        if (
          tree.worldX >= minX - marginM &&
          tree.worldX < maxX + marginM &&
          tree.worldZ >= minZ - marginM &&
          tree.worldZ < maxZ + marginM
        ) {
          cb(tree);
        }
      }
    }
  }

  /**
   * Deterministic ground flora, mossy boulders, fallen logs, desert cacti, river reeds, and lily pads.
   */
  getPropInGridCell(cellX: number, cellZ: number): WorldPropDescriptor | null {
    const key = packGridCellKey(cellX, cellZ);
    const cached = this._propCache.get(key);
    if (cached !== undefined) return cached;

    const computed = this._computePropInGridCell(cellX, cellZ);
    if (this._propCache.size >= 16384) this._propCache.clear();
    this._propCache.set(key, computed);
    return computed;
  }

  private _computePropInGridCell(cellX: number, cellZ: number): WorldPropDescriptor | null {
    const r = hash2Int(cellX, cellZ, this.seed + 31337);
    if (r >= 0.72) return null;

    const jx = 0.18 + hash2Int(cellX, cellZ, this.seed + 44711) * 0.64;
    const jz = 0.18 + hash2Int(cellX, cellZ, this.seed + 55813) * 0.64;
    const worldX = (cellX + jx) * PROP_GRID_STEP_M;
    const worldZ = (cellZ + jz) * PROP_GRID_STEP_M;

    if (
      this.includeStarterClearing &&
      worldX > -0.5 &&
      worldX < 8.5 &&
      worldZ > -0.5 &&
      worldZ < 8.5
    ) {
      return null;
    }

    if (this.isInsideAnyLandmarkFootprint(worldX, worldZ, 0.8)) return null;

    const col = this.sampleColumn(worldX, worldZ, _scratchPropCol);
    const r2 = hash2Int(cellX, cellZ, this.seed + 71209);
    const r3 = hash2Int(cellX, cellZ, this.seed + 83417);

    // Water surface lily pads & shallow bank reeds
    if (col.hasWater) {
      if (col.surfaceHeightM > -1.35 && r < 0.24) {
        return {
          worldX,
          worldZ,
          groundY: SEA_LEVEL_M,
          kind: 'lily_pad',
          radiusM: 0.26 + r2 * 0.14,
          heightM: 0.08,
          blockId: BLOCKS.LILY_PAD,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      return null;
    }

    if (col.surfaceHeightM > 24.0) return null;

    // River / shore reeds along low wet margins
    if (col.surfaceHeightM < 0.55 && (col.biome === 'beach' || col.biome === 'river')) {
      if (r < 0.34) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'reeds',
          radiusM: 0.22,
          heightM: 0.75 + r2 * 0.65,
          blockId: BLOCKS.TALL_GRASS,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      return null;
    }

    if (col.biome === 'desert') {
      if (r < 0.14) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'cactus',
          radiusM: 0.18,
          heightM: 1.0 + r2 * 1.15,
          blockId: BLOCKS.CACTUS,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      return null;
    }

    if (col.biome === 'jungle') {
      if (r < 0.24) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'bush',
          radiusM: 0.42 + r2 * 0.28,
          heightM: 0.52 + r3 * 0.35,
          blockId: BLOCKS.JUNGLE_LEAVES,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      if (r < 0.34) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'fallen_log',
          radiusM: 0.9 + r2 * 0.45,
          heightM: 0.34,
          blockId: BLOCKS.JUNGLE_WOOD,
          rotY: r3 * Math.PI,
          seedHash: r3,
        };
      }
      if (r < 0.44) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'boulder',
          radiusM: 0.42 + r2 * 0.32,
          heightM: 0.46 + r3 * 0.34,
          blockId: BLOCKS.MOSSY_STONE,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      if (r < 0.54) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'mushroom_cluster',
          radiusM: 0.28,
          heightM: 0.26 + r2 * 0.12,
          blockId: BLOCKS.MUSHROOM,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      if (r < 0.72) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'tall_grass',
          radiusM: 0.40,
          heightM: 0.36 + r2 * 0.22,
          blockId: BLOCKS.TALL_GRASS,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      return null;
    }

    if (col.biome === 'forest' || col.biome === 'taiga') {
      if (r < 0.14) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'bush',
          radiusM: 0.36 + r2 * 0.22,
          heightM: 0.44 + r3 * 0.24,
          blockId: col.biome === 'taiga' ? BLOCKS.PINE_LEAVES : BLOCKS.LEAVES,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      if (r < 0.22) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'boulder',
          radiusM: 0.38 + r2 * 0.28,
          heightM: 0.42 + r3 * 0.28,
          blockId: BLOCKS.MOSSY_STONE,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      if (r < 0.28) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'fallen_log',
          radiusM: 0.8 + r2 * 0.4,
          heightM: 0.28,
          blockId: BLOCKS.WOOD,
          rotY: r3 * Math.PI,
          seedHash: r3,
        };
      }
      if (r < 0.38) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'mushroom_cluster',
          radiusM: 0.24,
          heightM: 0.22 + r2 * 0.10,
          blockId: BLOCKS.MUSHROOM,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      if (r < 0.52) {
        const flowerId =
          r2 < 0.35 ? BLOCKS.FLOWER_RED : r2 < 0.70 ? BLOCKS.FLOWER_YELLOW : BLOCKS.FLOWER_BLUE;
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'flower_patch',
          radiusM: 0.34,
          heightM: 0.24 + r3 * 0.10,
          blockId: flowerId,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      if (r < 0.68) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'tall_grass',
          radiusM: 0.38,
          heightM: 0.32 + r2 * 0.16,
          blockId: BLOCKS.TALL_GRASS,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      return null;
    }

    if (col.biome === 'plains') {
      if (r < 0.22) {
        const flowerId =
          r2 < 0.34 ? BLOCKS.FLOWER_RED : r2 < 0.68 ? BLOCKS.FLOWER_YELLOW : BLOCKS.FLOWER_BLUE;
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'flower_patch',
          radiusM: 0.38,
          heightM: 0.24 + r3 * 0.10,
          blockId: flowerId,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      if (r < 0.44) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'tall_grass',
          radiusM: 0.38,
          heightM: 0.30 + r2 * 0.16,
          blockId: BLOCKS.TALL_GRASS,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      if (r < 0.50) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'bush',
          radiusM: 0.32 + r2 * 0.20,
          heightM: 0.38 + r3 * 0.18,
          blockId: BLOCKS.LEAVES,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
      if (r < 0.55) {
        return {
          worldX,
          worldZ,
          groundY: col.surfaceHeightM,
          kind: 'boulder',
          radiusM: 0.36 + r2 * 0.24,
          heightM: 0.36 + r3 * 0.24,
          blockId: BLOCKS.MOSSY_STONE,
          rotY: r3 * Math.PI * 2,
          seedHash: r3,
        };
      }
    }

    return null;
  }

  forEachPropInBounds(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    cb: (prop: WorldPropDescriptor) => void,
    marginM = 0,
  ): void {
    const cx0 = Math.floor((minX - marginM) / PROP_GRID_STEP_M);
    const cx1 = Math.floor((maxX + marginM) / PROP_GRID_STEP_M);
    const cz0 = Math.floor((minZ - marginM) / PROP_GRID_STEP_M);
    const cz1 = Math.floor((maxZ + marginM) / PROP_GRID_STEP_M);
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const prop = this.getPropInGridCell(cx, cz);
        if (!prop) continue;
        if (
          prop.worldX >= minX - marginM &&
          prop.worldX < maxX + marginM &&
          prop.worldZ >= minZ - marginM &&
          prop.worldZ < maxZ + marginM
        ) {
          cb(prop);
        }
      }
    }
  }

  /**
   * Evaluates a single 5cm micro-voxel `(vx, vy, vz)` anywhere in infinite world space,
   * including deterministic 5-species trees, hanging vines, ground props, and ancient ruins
   * so physics, raycasting, and LOD-0 meshing agree 100%.
   *
   * Uses a 1024-entry direct-mapped `(vx, vz)` column cache with pre-filtered above-ground
   * feature lists and `maxFeatureVy` early exit so 34-high player collision columns and
   * 80-step DDA raycasts run in microseconds.
   */
  sampleProceduralVoxel(vx: number, vy: number, vz: number, voxelSize = 0.05): number {
    const slotIdx = ((Math.imul(vx, 73856093) ^ Math.imul(vz, 19349663)) >>> 0) & VOXEL_COL_CACHE_MASK;
    const slot = this._voxelColCache[slotIdx];

    if (slot.vx !== vx || slot.vz !== vz || slot.voxelSize !== voxelSize) {
      const wx = (vx + 0.5) * voxelSize;
      const wz = (vz + 0.5) * voxelSize;
      const col = this.sampleColumn(wx, wz, _scratchVoxelCol);
      const surfaceVy = Math.floor(col.surfaceHeightM / voxelSize);
      const waterVy = Math.floor(col.waterHeightM / voxelSize);

      slot.vx = vx;
      slot.vz = vz;
      slot.voxelSize = voxelSize;
      slot.surfaceVy = surfaceVy;
      slot.waterVy = waterVy;
      slot.hasWater = col.hasWater;
      slot.surfaceBlock = col.surfaceBlock;
      slot.subsurfaceBlock = col.subsurfaceBlock;
      slot.deepBlock = col.deepBlock;

      let maxFeatureVy = col.hasWater ? Math.max(surfaceVy, waterVy) : surfaceVy;

      // 1. Pre-filter ancient mossy ruin / stepped jungle temple overlapping (wx, wz)
      const lm = this.getLandmarkInGridCell(
        Math.floor(wx / LANDMARK_GRID_STEP_M),
        Math.floor(wz / LANDMARK_GRID_STEP_M),
      );
      if (
        lm !== null &&
        Math.abs(wx - lm.worldX) <= lm.halfSizeM + 0.15 &&
        Math.abs(wz - lm.worldZ) <= lm.halfSizeM + 0.15
      ) {
        slot.landmark = lm;
        const lmTopVy = Math.ceil((lm.groundY + lm.heightM + 0.25) / voxelSize);
        if (lmTopVy > maxFeatureVy) maxFeatureVy = lmTopVy;
      } else {
        slot.landmark = null;
      }

      // 2. Pre-filter 5-species trees & hanging vines overlapping (wx, wz)
      slot.trees.length = 0;
      const tcx = Math.floor(wx / TREE_GRID_STEP_M);
      const tcz = Math.floor(wz / TREE_GRID_STEP_M);
      for (let dzCell = -1; dzCell <= 1; dzCell++) {
        for (let dxCell = -1; dxCell <= 1; dxCell++) {
          const tree = this.getTreeInGridCell(tcx + dxCell, tcz + dzCell);
          if (!tree) continue;
          const reach = tree.canopyRadiusM + Math.hypot(tree.leanX, tree.leanZ) + 0.35;
          if (Math.abs(wx - tree.worldX) > reach || Math.abs(wz - tree.worldZ) > reach) continue;
          slot.trees.push(tree);
          const tTopVy = Math.ceil((tree.groundY + tree.heightM + 0.15) / voxelSize);
          if (tTopVy > maxFeatureVy) maxFeatureVy = tTopVy;
        }
      }

      // 3. Pre-filter ground-level prop overlapping (wx, wz)
      const prop = this.getPropInGridCell(
        Math.floor(wx / PROP_GRID_STEP_M),
        Math.floor(wz / PROP_GRID_STEP_M),
      );
      if (prop !== null) {
        const propReach = prop.kind === 'cactus' ? 0.46 : prop.radiusM + 0.20;
        if (Math.abs(wx - prop.worldX) <= propReach && Math.abs(wz - prop.worldZ) <= propReach) {
          slot.prop = prop;
          const pTopVy = Math.ceil((prop.groundY + prop.heightM + 0.15) / voxelSize);
          if (pTopVy > maxFeatureVy) maxFeatureVy = pTopVy;
        } else {
          slot.prop = null;
        }
      } else {
        slot.prop = null;
      }

      slot.maxFeatureVy = maxFeatureVy;
    }

    if (vy <= slot.surfaceVy) {
      if (vy === slot.surfaceVy) return slot.surfaceBlock;
      if (vy >= slot.surfaceVy - 5) return slot.subsurfaceBlock;
      return slot.deepBlock;
    }
    if (slot.hasWater && vy <= slot.waterVy) {
      return BLOCKS.WATER;
    }
    if (vy > slot.maxFeatureVy) {
      return BLOCKS.AIR;
    }

    // L1 3D cache for above-ground feature voxels (trees, vines, temples, bushes, props)
    const h3 =
      ((Math.imul(vx, 73856093) ^ Math.imul(vy, 19349663) ^ Math.imul(vz, 83492791)) >>> 0) &
      VOXEL_3D_CACHE_MASK;
    if (
      voxelSize === 0.05 &&
      this._v3Vx[h3] === vx &&
      this._v3Vy[h3] === vy &&
      this._v3Vz[h3] === vz
    ) {
      return this._v3Val[h3];
    }

    const wx = (vx + 0.5) * voxelSize;
    const wy = (vy + 0.5) * voxelSize;
    const wz = (vz + 0.5) * voxelSize;

    let result: number = BLOCKS.AIR;
    if (slot.landmark !== null) {
      result = sampleLandmarkVoxel(slot.landmark, wx, wy, wz);
    }

    if (result === BLOCKS.AIR) {
      for (let i = 0; i < slot.trees.length; i++) {
        const tBlock = sampleTreeVoxel(slot.trees[i], wx, wy, wz);
        if (tBlock !== BLOCKS.AIR) {
          result = tBlock;
          break;
        }
      }
    }

    if (result === BLOCKS.AIR && slot.prop !== null) {
      result = samplePropVoxel(slot.prop, wx, wy, wz);
    }

    if (voxelSize === 0.05) {
      this._v3Vx[h3] = vx;
      this._v3Vy[h3] = vy;
      this._v3Vz[h3] = vz;
      this._v3Val[h3] = result;
    }

    return result;
  }
}

/** Evaluates exact 5cm voxel material for any of the 5 tree species (shared by LOD 0 & physics). */
export function sampleTreeVoxel(tree: WorldTreeDescriptor, wx: number, wy: number, wz: number): number {
  const relY = wy - tree.groundY;
  if (relY < -0.25 || relY > tree.heightM + 0.15) return BLOCKS.AIR;

  const trunkMat =
    tree.type === 'jungle'
      ? BLOCKS.JUNGLE_WOOD
      : tree.type === 'birch'
        ? BLOCKS.BIRCH_WOOD
        : BLOCKS.WOOD;
  const leafMat =
    tree.type === 'jungle'
      ? BLOCKS.JUNGLE_LEAVES
      : tree.type === 'pine'
        ? BLOCKS.PINE_LEAVES
        : BLOCKS.LEAVES;

  // Quantize canopy foliage to 15cm (3 micro-voxel) blocky clusters so greedy meshing merges coplanar faces cleanly
  const qx = (Math.floor(wx / 0.15) + 0.5) * 0.15;
  const qy = (Math.floor(wy / 0.15) + 0.5) * 0.15;
  const qz = (Math.floor(wz / 0.15) + 0.5) * 0.15;
  const qRelY = qy - tree.groundY;

  if (tree.type === 'palm') {
    // Graceful curving tropical palm trunk (quantized to 10cm steps) + radiating frond crown + coconuts!
    const pWy = (Math.floor(wy / 0.10) + 0.5) * 0.10;
    const pRelY = pWy - tree.groundY;
    const tH = Math.max(0, Math.min(1, pRelY / tree.heightM));
    const curve = tH * tH;
    const cx = tree.worldX + tree.leanX * curve;
    const cz = tree.worldZ + tree.leanZ * curve;
    const dx = wx - cx;
    const dz = wz - cz;

    if (relY <= tree.heightM * 0.90) {
      const rT = tree.trunkRadiusM * (1.15 - tH * 0.35);
      if (Math.abs(dx) <= rT && Math.abs(dz) <= rT) return trunkMat;
    }

    // Crown center at top of curved trunk
    const topX = tree.worldX + tree.leanX;
    const topZ = tree.worldZ + tree.leanZ;
    const fdx = qx - topX;
    const fdz = qz - topZ;
    const fDist = Math.hypot(fdx, fdz);
    const dyTop = qy - (tree.groundY + tree.heightM * 0.88);

    // Coconuts tucked directly beneath crown
    if (dyTop >= -0.22 && dyTop <= 0.02 && fDist > 0.14 && fDist < 0.36) {
      if (Math.abs(fdx) > 0.12 || Math.abs(fdz) > 0.12) return BLOCKS.JUNGLE_WOOD;
    }

    // 6 arching palm fronds drooping outward
    if (fDist <= tree.canopyRadiusM * 1.15 && dyTop >= -0.75 && dyTop <= 0.55) {
      const ang = Math.atan2(fdz, fdx) + tree.seedHash * 6.283;
      const spoke = Math.abs(Math.sin(ang * 3.0)); // 6 radial fronds
      const droopY = 0.25 - (fDist / tree.canopyRadiusM) * (fDist / tree.canopyRadiusM) * 0.82;
      if (fDist < 0.42 && dyTop >= -0.05 && dyTop <= 0.35) return BLOCKS.JUNGLE_LEAVES;
      if (spoke < 0.36 && Math.abs(dyTop - droopY) <= 0.18) return BLOCKS.JUNGLE_LEAVES;
    }
    return BLOCKS.AIR;
  }

  const dx = wx - tree.worldX;
  const dz = wz - tree.worldZ;

  // Jungle giant buttress roots near base (quantized to 15cm steps)
  if (tree.type === 'jungle' && relY >= -0.2 && relY <= 1.25) {
    const rootSpread = tree.trunkRadiusM + (1.0 - Math.max(0, qRelY) / 1.25) * 0.48;
    const onCross =
      (Math.abs(dx) <= rootSpread && Math.abs(dz) <= tree.trunkRadiusM * 0.85) ||
      (Math.abs(dz) <= rootSpread && Math.abs(dx) <= tree.trunkRadiusM * 0.85);
    if (onCross) return trunkMat;
  }

  // Trunk column
  const trunkTopFrac = tree.type === 'jungle' ? 0.78 : tree.type === 'birch' ? 0.70 : 0.62;
  if (relY <= tree.heightM * trunkTopFrac) {
    if (Math.abs(dx) <= tree.trunkRadiusM && Math.abs(dz) <= tree.trunkRadiusM) {
      return trunkMat;
    }
  }

  const qdx = qx - tree.worldX;
  const qdz = qz - tree.worldZ;
  const qDist2 = qdx * qdx + qdz * qdz;

  // Species-shaped leafy canopy (15cm blocky voxel clusters)
  if (tree.type === 'jungle') {
    // Broad upper umbrella canopy + secondary lower branch canopy
    const u1 = (qRelY - tree.heightM * 0.64) / Math.max(0.2, tree.heightM * 0.36);
    if (u1 >= 0 && u1 <= 1) {
      const r1 = tree.canopyRadiusM * (0.48 + 0.56 * Math.sin(u1 * Math.PI));
      if (qDist2 <= r1 * r1) return leafMat;
    }
    const u2 = (qRelY - tree.heightM * 0.44) / Math.max(0.2, tree.heightM * 0.22);
    if (u2 >= 0 && u2 <= 1) {
      const r2 = tree.canopyRadiusM * 0.72 * Math.sin(u2 * Math.PI);
      if (qDist2 <= r2 * r2) return leafMat;
    }
    // Hanging jungle vines draping down from canopy rim
    if (tree.hasVines && relY >= 0.75 && relY <= tree.heightM * 0.72) {
      const vxCell = Math.floor(wx / 0.20);
      const vzCell = Math.floor(wz / 0.20);
      const cellCenterX = (vxCell + 0.5) * 0.20 - tree.worldX;
      const cellCenterZ = (vzCell + 0.5) * 0.20 - tree.worldZ;
      const cellDist = Math.hypot(cellCenterX, cellCenterZ);
      const rimMin = tree.canopyRadiusM * 0.68;
      const rimMax = tree.canopyRadiusM * 0.96;
      if (cellDist >= rimMin && cellDist <= rimMax) {
        const vh = hash2Int(vxCell, vzCell, Math.floor(tree.seedHash * 10000) + 901);
        if (vh < 0.14) {
          const vineBottom = 0.8 + (vh / 0.14) * (tree.heightM * 0.36);
          if (relY >= vineBottom) return BLOCKS.VINE;
        }
      }
    }
    return BLOCKS.AIR;
  }

  const cStart =
    tree.type === 'pine'
      ? tree.heightM * 0.26
      : tree.type === 'birch'
        ? tree.heightM * 0.48
        : tree.heightM * 0.42;
  if (qRelY >= cStart && qRelY <= tree.heightM + 0.08) {
    const t = Math.max(0, Math.min(1, (qRelY - cStart) / Math.max(0.1, tree.heightM - cStart)));
    let rLayer: number;
    if (tree.type === 'pine') {
      // Tiered conifer whorl silhouette
      const tierSaw = 1.0 - ((t * 4.0) % 1.0) * 0.28;
      rLayer = tree.canopyRadiusM * (1.0 - t * 0.88) * tierSaw;
    } else if (tree.type === 'birch') {
      rLayer = tree.canopyRadiusM * Math.sin(Math.min(1, t * 0.94 + 0.06) * Math.PI);
    } else {
      rLayer = tree.canopyRadiusM * Math.sin(Math.min(1, t * 0.92 + 0.08) * Math.PI);
    }
    if (qDist2 <= rLayer * rLayer) return leafMat;
  }

  return BLOCKS.AIR;
}

/** Evaluates exact 5cm voxel material for ground props (bushes, boulders, logs, cacti, reeds, flowers, mushrooms, lily pads). */
export function samplePropVoxel(prop: WorldPropDescriptor, wx: number, wy: number, wz: number): number {
  const dx = wx - prop.worldX;
  const dz = wz - prop.worldZ;
  const relY = wy - prop.groundY;

  switch (prop.kind) {
    case 'lily_pad': {
      if (relY < 0.0 || relY > 0.09) return BLOCKS.AIR;
      const d = Math.hypot(dx, dz);
      if (d > prop.radiusM) return BLOCKS.AIR;
      // Classic notched lily pad cutout
      const ang = Math.atan2(dz, dx) - prop.rotY;
      if (Math.abs(Math.sin(ang * 0.5)) < 0.14 && d > prop.radiusM * 0.2) return BLOCKS.AIR;
      return BLOCKS.LILY_PAD;
    }
    case 'cactus': {
      if (relY < 0 || relY > prop.heightM) return BLOCKS.AIR;
      // Main ribbed trunk
      if (Math.abs(dx) <= 0.14 && Math.abs(dz) <= 0.14) return BLOCKS.CACTUS;
      // Two classic desert cactus side arms
      const cosR = Math.cos(prop.rotY);
      const sinR = Math.sin(prop.rotY);
      const lx = dx * cosR + dz * sinR;
      const lz = -dx * sinR + dz * cosR;
      const arm1Y = prop.heightM * 0.46;
      const arm2Y = prop.heightM * 0.62;
      if (Math.abs(lz) <= 0.11) {
        if (lx >= 0.12 && lx <= 0.42 && relY >= arm1Y && relY <= arm1Y + 0.18) return BLOCKS.CACTUS;
        if (lx >= 0.28 && lx <= 0.44 && relY >= arm1Y && relY <= arm1Y + 0.55) return BLOCKS.CACTUS;
        if (lx <= -0.12 && lx >= -0.40 && relY >= arm2Y && relY <= arm2Y + 0.18) return BLOCKS.CACTUS;
        if (lx <= -0.26 && lx >= -0.42 && relY >= arm2Y && relY <= arm2Y + 0.48) return BLOCKS.CACTUS;
      }
      return BLOCKS.AIR;
    }
    case 'boulder': {
      if (relY < -0.15 || relY > prop.heightM) return BLOCKS.AIR;
      const qdx = (Math.floor(dx / 0.10) + 0.5) * 0.10;
      const qdy = (Math.floor(relY / 0.10) + 0.5) * 0.10;
      const qdz = (Math.floor(dz / 0.10) + 0.5) * 0.10;
      const nx = qdx / prop.radiusM;
      const ny = qdy / prop.heightM;
      const nz = qdz / prop.radiusM;
      if (nx * nx + ny * ny * 1.15 + nz * nz <= 1.0) {
        return ny > 0.45 ? BLOCKS.MOSSY_STONE : BLOCKS.STONE;
      }
      return BLOCKS.AIR;
    }
    case 'bush': {
      if (relY < 0 || relY > prop.heightM) return BLOCKS.AIR;
      const qdx = (Math.floor(dx / 0.10) + 0.5) * 0.10;
      const qdy = (Math.floor(relY / 0.10) + 0.5) * 0.10;
      const qdz = (Math.floor(dz / 0.10) + 0.5) * 0.10;
      const nx = qdx / prop.radiusM;
      const ny = (qdy - prop.heightM * 0.35) / (prop.heightM * 0.72);
      const nz = qdz / prop.radiusM;
      if (nx * nx + ny * ny + nz * nz <= 1.0) return prop.blockId;
      return BLOCKS.AIR;
    }
    case 'fallen_log': {
      if (relY < -0.05 || relY > prop.heightM) return BLOCKS.AIR;
      const cosR = Math.cos(prop.rotY);
      const sinR = Math.sin(prop.rotY);
      const lx = dx * cosR + dz * sinR;
      const lz = -dx * sinR + dz * cosR;
      if (Math.abs(lx) <= prop.radiusM && Math.abs(lz) <= 0.18) {
        if (relY > prop.heightM - 0.07 && Math.abs(lx) < prop.radiusM * 0.6) return BLOCKS.VINE;
        return prop.blockId;
      }
      return BLOCKS.AIR;
    }
    case 'reeds': {
      if (relY < 0 || relY > prop.heightM) return BLOCKS.AIR;
      const stalks = [
        [0, 0, 1.0],
        [0.14, 0.10, 0.82],
        [-0.12, 0.13, 0.90],
        [0.08, -0.14, 0.72],
      ];
      for (let i = 0; i < stalks.length; i++) {
        const sx = stalks[i][0];
        const sz = stalks[i][1];
        const sh = prop.heightM * stalks[i][2];
        if (relY <= sh && Math.abs(dx - sx) <= 0.045 && Math.abs(dz - sz) <= 0.045) {
          return BLOCKS.TALL_GRASS;
        }
      }
      return BLOCKS.AIR;
    }
    case 'mushroom_cluster': {
      if (relY < 0 || relY > prop.heightM) return BLOCKS.AIR;
      const d = Math.hypot(dx, dz);
      if (relY < prop.heightM * 0.55 && d <= 0.055) return BLOCKS.BIRCH_WOOD;
      if (relY >= prop.heightM * 0.50 && relY <= prop.heightM && d <= 0.14) return BLOCKS.MUSHROOM;
      // Second smaller cap nearby
      const d2 = Math.hypot(dx - 0.18, dz + 0.12);
      if (relY < prop.heightM * 0.38 && d2 <= 0.04) return BLOCKS.BIRCH_WOOD;
      if (relY >= prop.heightM * 0.34 && relY <= prop.heightM * 0.68 && d2 <= 0.10) return BLOCKS.MUSHROOM;
      return BLOCKS.AIR;
    }
    case 'flower_patch': {
      if (relY < 0 || relY > prop.heightM) return BLOCKS.AIR;
      const stems = [
        [0, 0],
        [0.18, 0.12],
        [-0.16, 0.14],
        [0.10, -0.18],
      ];
      for (let i = 0; i < stems.length; i++) {
        const sdx = dx - stems[i][0];
        const sdz = dz - stems[i][1];
        if (Math.abs(sdx) <= 0.04 && Math.abs(sdz) <= 0.04 && relY <= prop.heightM * 0.65) {
          return BLOCKS.TALL_GRASS;
        }
        if (Math.abs(sdx) <= 0.075 && Math.abs(sdz) <= 0.075 && relY > prop.heightM * 0.55 && relY <= prop.heightM) {
          return prop.blockId;
        }
      }
      return BLOCKS.AIR;
    }
    case 'tall_grass': {
      if (relY < 0 || relY > prop.heightM) return BLOCKS.AIR;
      const blades = [
        [0, 0, 1.0],
        [0.15, 0.08, 0.82],
        [-0.14, -0.10, 0.90],
        [-0.08, 0.16, 0.75],
      ];
      for (let i = 0; i < blades.length; i++) {
        const bdx = dx - blades[i][0];
        const bdz = dz - blades[i][1];
        if (relY <= prop.heightM * blades[i][2] && Math.abs(bdx) <= 0.04 && Math.abs(bdz) <= 0.04) {
          return BLOCKS.TALL_GRASS;
        }
      }
      return BLOCKS.AIR;
    }
  }
}

/** Evaluates exact 5cm voxel material for ancient mossy stone ruins & stepped jungle temples. */
export function sampleLandmarkVoxel(
  lm: WorldLandmarkDescriptor,
  wx: number,
  wy: number,
  wz: number,
): number {
  const dx = wx - lm.worldX;
  const dz = wz - lm.worldZ;
  const ax = Math.abs(dx);
  const az = Math.abs(dz);
  const hs = lm.halfSizeM;
  if (ax > hs + 0.15 || az > hs + 0.15) return BLOCKS.AIR;

  const relY = wy - lm.groundY;
  if (relY < -1.2 || relY > lm.heightM + 0.25) return BLOCKS.AIR;

  // Horizontal masonry courses so greedy meshing merges long temple wall runs into large quads
  const stoneMix = (Math.floor(wy * 2.5) & 3) === 0 ? BLOCKS.STONE : BLOCKS.MOSSY_STONE;

  // Solid foundation plinth anchoring temple/ruin smoothly into sloped terrain
  if (relY <= 0.20) {
    if (ax <= hs && az <= hs) return stoneMix;
    return BLOCKS.AIR;
  }

  if (lm.kind === 'jungle_temple') {
    // 3-tier stepped mossy stone pyramid with open doorway on +Z & glowing lantern altar inside!
    const tier = relY < 1.15 ? 0 : relY < 2.25 ? 1 : relY < 3.25 ? 2 : 3;
    const tierR = tier === 0 ? hs : tier === 1 ? hs - 0.75 : tier === 2 ? hs - 1.50 : 0.72;
    const inFootprint = ax <= tierR && az <= tierR;
    if (!inFootprint) return BLOCKS.AIR;

    // Top shrine lantern beacon
    if (tier === 3) {
      if (ax <= 0.24 && az <= 0.24 && relY <= lm.heightM) return BLOCKS.LANTERN;
      if (relY <= 3.45 && ax <= 0.60 && az <= 0.60) return BLOCKS.MOSSY_STONE;
      return BLOCKS.AIR;
    }

    // Glowing corner braziers on tier 0 ledge
    if (relY >= 1.12 && relY <= 1.48 && ax >= hs - 0.45 && az >= hs - 0.45) {
      return BLOCKS.LANTERN;
    }

    // Walkable hollow inner chamber + front entrance arch on +Z
    const inDoor = dz > 0 && ax <= 0.62 && relY <= 1.85;
    const inChamber = ax <= hs - 1.15 && az <= hs - 1.15 && relY <= 2.15;
    if (inDoor) return BLOCKS.AIR;
    if (inChamber) {
      // Glowing central altar lantern inside chamber
      if (ax <= 0.22 && az <= 0.22 && relY <= 0.75) return BLOCKS.MOSSY_STONE;
      if (ax <= 0.16 && az <= 0.16 && relY > 0.75 && relY <= 1.12) return BLOCKS.LANTERN;
      return BLOCKS.AIR;
    }

    // Draped vines along outer wall edges
    if ((Math.abs(ax - tierR) < 0.08 || Math.abs(az - tierR) < 0.08) && ((Math.floor(wx * 2.5) + Math.floor(wz * 2.5)) & 3) === 0) {
      return BLOCKS.VINE;
    }
    return stoneMix;
  }

  // Ancient mossy stone ruin courtyard: 4 weathered pillars, partial lintel arch & glowing center pedestal
  const nearCorner = ax >= hs - 0.68 && ax <= hs - 0.08 && az >= hs - 0.68 && az <= hs - 0.08;
  if (nearCorner) {
    // Varied weathered ruin heights per corner
    const cornerMaxH =
      dx > 0 && dz > 0 ? lm.heightM : dx < 0 && dz > 0 ? lm.heightM : dx > 0 ? 2.1 : 1.5;
    if (relY <= cornerMaxH) return stoneMix;
  }
  // Intact stone lintel arch connecting the two +Z front pillars
  if (dz >= hs - 0.62 && dz <= hs - 0.14 && ax <= hs - 0.08 && relY >= lm.heightM - 0.45 && relY <= lm.heightM) {
    return stoneMix;
  }
  // Low mossy courtyard perimeter curb (with entryways)
  const onPerimeter = (ax >= hs - 0.38 && ax <= hs) || (az >= hs - 0.38 && az <= hs);
  if (onPerimeter && ax > 0.85 && az > 0.85 && relY <= 0.62) {
    return stoneMix;
  }
  // Central glowing lantern shrine pedestal
  if (ax <= 0.36 && az <= 0.36 && relY <= 0.72) return stoneMix;
  if (ax <= 0.18 && az <= 0.18 && relY > 0.72 && relY <= 1.08) return BLOCKS.LANTERN;

  return BLOCKS.AIR;
}

const _scratchLandmarkCol: TerrainColumnSample = {
  surfaceHeightM: 0,
  hasWater: false,
  waterHeightM: SEA_LEVEL_M,
  biome: 'plains',
  surfaceBlock: BLOCKS.GRASS,
  subsurfaceBlock: BLOCKS.DIRT,
  deepBlock: BLOCKS.STONE,
  tintR: 1,
  tintG: 1,
  tintB: 1,
  clearingWeight: 0,
};

const _scratchPropCol: TerrainColumnSample = {
  surfaceHeightM: 0,
  hasWater: false,
  waterHeightM: SEA_LEVEL_M,
  biome: 'plains',
  surfaceBlock: BLOCKS.GRASS,
  subsurfaceBlock: BLOCKS.DIRT,
  deepBlock: BLOCKS.STONE,
  tintR: 1,
  tintG: 1,
  tintB: 1,
  clearingWeight: 0,
};

const _scratchVoxelCol: TerrainColumnSample = {
  surfaceHeightM: 0,
  hasWater: false,
  waterHeightM: SEA_LEVEL_M,
  biome: 'plains',
  surfaceBlock: BLOCKS.GRASS,
  subsurfaceBlock: BLOCKS.DIRT,
  deepBlock: BLOCKS.STONE,
  tintR: 1,
  tintG: 1,
  tintB: 1,
  clearingWeight: 0,
};

// ============================================================================
// Balanced Nested Clipmap LOD System (5cm -> 30cm -> 90cm -> 2.7m -> 7.2m)
// Strictly nested 3x rings guarantee ZERO overlap and ZERO horizontal gaps,
// while keeping LOD 0 generous (~14.4m x 14.4m) and eliminating 28.8m mega-slabs!
// ============================================================================

export interface LodTierSpec {
  /** LOD level index (0 = 5cm editable, 1..4 = smooth distant LOD rings). */
  level: number;
  /** Human-readable name. */
  name: string;
  /** Horizontal cell size in meters. */
  cellSize: number;
  /** Tile width & depth in meters (exact integer multiple of inner tier). */
  tileSpan: number;
  /** Number of cells along each tile edge (`tileSpan / cellSize`). */
  cellsPerTile: number;
  /** Vertical quantization step in meters (fine enough to avoid harsh cliffs at seams). */
  heightStep: number;
  /** Compact border skirt depth in meters to seal LOD seams cleanly without dark curtains. */
  skirtDepth: number;
  /** Whether to emit deterministic world-space blocky voxel trees on this tier. */
  emitTrees: boolean;
}

/**
 * 5-tier balanced LOD hierarchy:
 * - LOD 0: 0.05m (5cm) editable chunks, 1.6m span, active 14.4m x 14.4m (min 4.8m, max 9.6m from player)
 * - LOD 1: 0.30m (6x),   4.8m tile span (16x16), active 43.2m x 43.2m
 * - LOD 2: 0.90m (18x),  14.4m tile span (16x16), active 129.6m x 129.6m (classic ~1m voxel scale!)
 * - LOD 3: 2.70m (54x),  43.2m tile span (16x16), active 388.8m x 388.8m
 * - LOD 4: 7.20m (144x), 129.6m tile span (18x18), active 1,166.4m x 1,166.4m (~600-800m vista, 4x sharper!)
 */
export const AGGRESSIVE_LOD_TIERS: readonly LodTierSpec[] = [
  {
    level: 0,
    name: '5cm Micro',
    cellSize: 0.05,
    tileSpan: 1.6,
    cellsPerTile: 32,
    heightStep: 0.05,
    skirtDepth: 0.0,
    emitTrees: true,
  },
  {
    level: 1,
    name: '30cm Near',
    cellSize: 0.3,
    tileSpan: 4.8,
    cellsPerTile: 16,
    heightStep: 0.05,
    skirtDepth: 2.0,
    emitTrees: true,
  },
  {
    level: 2,
    name: '90cm Mid',
    cellSize: 0.9,
    tileSpan: 14.4,
    cellsPerTile: 16,
    heightStep: 0.05,
    skirtDepth: 5.0,
    emitTrees: true,
  },
  {
    level: 3,
    name: '2.7m Far',
    cellSize: 2.7,
    tileSpan: 43.2,
    cellsPerTile: 16,
    heightStep: 0.05,
    skirtDepth: 12.5,
    emitTrees: true,
  },
  {
    level: 4,
    name: '7.2m Horizon',
    cellSize: 7.2,
    tileSpan: 129.6,
    cellsPerTile: 18,
    heightStep: 0.05,
    skirtDepth: 14.0,
    emitTrees: false,
  },
];

export interface ViewDistancePreset {
  id: 'ultra' | 'far' | 'balanced';
  label: string;
  /** Highest active LOD level (2 = 85m, 3 = 260m, 4 = 750m). */
  maxLodLevel: number;
  /** Fog near distance in meters. */
  fogNear: number;
  /** Fog far distance in meters. */
  fogFar: number;
  /** Approximate visible radius in meters. */
  radiusMeters: number;
}

export const VIEW_DISTANCE_PRESETS: readonly ViewDistancePreset[] = [
  {
    id: 'ultra',
    label: '400m (5 LODs)',
    maxLodLevel: 4,
    fogNear: 165,
    fogFar: 375,
    radiusMeters: 400,
  },
  {
    id: 'far',
    label: '130m (4 LODs)',
    maxLodLevel: 3,
    fogNear: 55,
    fogFar: 124,
    radiusMeters: 130,
  },
  {
    id: 'balanced',
    label: '45m (3 LODs)',
    maxLodLevel: 2,
    fogNear: 18,
    fogFar: 41,
    radiusMeters: 45,
  },
];

export interface ActiveTileDescriptor {
  key: string;
  level: number;
  tx: number;
  tz: number;
  worldMinX: number;
  worldMinZ: number;
  tileSpan: number;
  /** 4-bit mask of borders touching the finer inner LOD cutout: 1=-X, 2=+X, 4=-Z, 8=+Z. */
  innerSeamMask: number;
}

export interface ActiveClipmapLayout {
  /** LOD-0 editable chunk coordinates (tileSpan = 1.6m, 9x9 = 14.4m x 14.4m). */
  lod0Chunks: Array<{ key: string; cx: number; cz: number; worldMinX: number; worldMinZ: number }>;
  /** Exact world AABB covered by LOD-0 editable chunks. */
  lod0MinX: number;
  lod0MaxX: number;
  lod0MinZ: number;
  lod0MaxZ: number;
  /** Distant LOD tiles (levels 1..maxLodLevel) with exact nested inner cutouts. */
  distantTiles: ActiveTileDescriptor[];
}

/**
 * Computes strictly nested clipmap tile sets for LOD 0..`maxLodLevel` around `(playerX, playerZ)`.
 * Every LOD `k >= 1` outer footprint snaps to `T_{k+1} = 3 * T_k` and cuts out the exact
 * `[g_k - 1 .. g_k + 1]` square covered by LOD `k-1`, guaranteeing ZERO overlap and ZERO gaps.
 * Since `T1 = 4.8m = 3 * T0 (1.6m)`, each T1 tile splits cleanly into 3x3 LOD-0 chunks (`9x9 = 81`
 * chunks = `14.4m x 14.4m`), keeping the entire starter clearing & edits inside LOD 0 at spawn!
 */
export function computeNestedLodLayout(
  playerX: number,
  playerZ: number,
  maxLodLevel = 4,
): ActiveClipmapLayout {
  const clampedMax = Math.max(1, Math.min(AGGRESSIVE_LOD_TIERS.length - 1, maxLodLevel));

  // Anchor indices g[k] in units of tier k's tileSpan (k = 1..clampedMax+1)
  const gx: number[] = [];
  const gz: number[] = [];
  for (let k = 1; k <= clampedMax + 1; k++) {
    const span =
      k < AGGRESSIVE_LOD_TIERS.length
        ? AGGRESSIVE_LOD_TIERS[k].tileSpan
        : AGGRESSIVE_LOD_TIERS[AGGRESSIVE_LOD_TIERS.length - 1].tileSpan * 3;
    gx[k] = Math.floor(playerX / span);
    gz[k] = Math.floor(playerZ / span);
  }

  // LOD 0 covers T1 tiles [gx[1]-1 .. gx[1]+1] x [gz[1]-1 .. gz[1]+1]
  // Since T1 = 4.8m = 3 * T0 (1.6m), each T1 tile splits cleanly into 3x3 LOD-0 chunks!
  const lod0Chunks: ActiveClipmapLayout['lod0Chunks'] = [];
  const t0Span = AGGRESSIVE_LOD_TIERS[0].tileSpan; // 1.6m
  const t1Span = AGGRESSIVE_LOD_TIERS[1].tileSpan; // 4.8m
  const subRatio = Math.round(t1Span / t0Span); // 3
  const lod0MinT1X = gx[1] - 1;
  const lod0MaxT1X = gx[1] + 1;
  const lod0MinT1Z = gz[1] - 1;
  const lod0MaxT1Z = gz[1] + 1;

  for (let cz = lod0MinT1Z * subRatio; cz < (lod0MaxT1Z + 1) * subRatio; cz++) {
    for (let cx = lod0MinT1X * subRatio; cx < (lod0MaxT1X + 1) * subRatio; cx++) {
      lod0Chunks.push({
        key: `0:${cx},${cz}`,
        cx,
        cz,
        worldMinX: cx * t0Span,
        worldMinZ: cz * t0Span,
      });
    }
  }

  const distantTiles: ActiveTileDescriptor[] = [];

  for (let level = 1; level <= clampedMax; level++) {
    const tier = AGGRESSIVE_LOD_TIERS[level];
    const outerAnchorX = gx[level + 1];
    const outerAnchorZ = gz[level + 1];

    // Outer 9x9 tiles in this level's tile coordinates (exact 3x3 of next level)
    const outerMinX = (outerAnchorX - 1) * 3;
    const outerMaxX = (outerAnchorX + 2) * 3 - 1;
    const outerMinZ = (outerAnchorZ - 1) * 3;
    const outerMaxZ = (outerAnchorZ + 2) * 3 - 1;

    // Inner 3x3 hole in this level's tile coordinates (exact coverage of level-1)
    const innerMinX = gx[level] - 1;
    const innerMaxX = gx[level] + 1;
    const innerMinZ = gz[level] - 1;
    const innerMaxZ = gz[level] + 1;

    for (let tz = outerMinZ; tz <= outerMaxZ; tz++) {
      for (let tx = outerMinX; tx <= outerMaxX; tx++) {
        if (tx >= innerMinX && tx <= innerMaxX && tz >= innerMinZ && tz <= innerMaxZ) {
          continue;
        }
        // Tag borders directly touching the finer level-1 inner cutout so upward slope seams seal cleanly
        let innerSeamMask = 0;
        if (tz >= innerMinZ && tz <= innerMaxZ) {
          if (tx === innerMaxX + 1) innerSeamMask |= 1; // -X edge touches inner cutout
          if (tx === innerMinX - 1) innerSeamMask |= 2; // +X edge touches inner cutout
        }
        if (tx >= innerMinX && tx <= innerMaxX) {
          if (tz === innerMaxZ + 1) innerSeamMask |= 4; // -Z edge touches inner cutout
          if (tz === innerMinZ - 1) innerSeamMask |= 8; // +Z edge touches inner cutout
        }
        distantTiles.push({
          key: `${level}:${tx},${tz}:${innerSeamMask}`,
          level,
          tx,
          tz,
          worldMinX: tx * tier.tileSpan,
          worldMinZ: tz * tier.tileSpan,
          tileSpan: tier.tileSpan,
          innerSeamMask,
        });
      }
    }
  }

  return {
    lod0Chunks,
    lod0MinX: lod0MinT1X * t1Span,
    lod0MaxX: (lod0MaxT1X + 1) * t1Span,
    lod0MinZ: lod0MinT1Z * t1Span,
    lod0MaxZ: (lod0MaxT1Z + 1) * t1Span,
    distantTiles,
  };
}

// ============================================================================
// Pre-Allocated Scratch-Buffer Heightfield + Cliff-Skirt + World-Tree Mesher
// ============================================================================

const _tmpColor = new Color();

// Flat palette LUT compiled once at module init for zero per-quad Color/object overhead
const _palTopR = new Float32Array(32);
const _palTopG = new Float32Array(32);
const _palTopB = new Float32Array(32);
const _palSideR = new Float32Array(32);
const _palSideG = new Float32Array(32);
const _palSideB = new Float32Array(32);
const _palShaderMat = new Int8Array(32);

for (let id = 0; id < 32; id++) {
  const spec = MICRO_VOXEL_PALETTE[id];
  _tmpColor.setHex(spec?.color ?? 0x888888);
  _palSideR[id] = _tmpColor.r;
  _palSideG[id] = _tmpColor.g;
  _palSideB[id] = _tmpColor.b;
  if (spec?.topColor !== undefined) {
    _tmpColor.setHex(spec.topColor);
    _palTopR[id] = _tmpColor.r;
    _palTopG[id] = _tmpColor.g;
    _palTopB[id] = _tmpColor.b;
  } else {
    _palTopR[id] = _palSideR[id];
    _palTopG[id] = _palSideG[id];
    _palTopB[id] = _palSideB[id];
  }
  _palShaderMat[id] = spec?.shaderMatId ?? VOXEL_MAT_DEFAULT;
}

// Reusable scratch buffers for LOD tile meshing (eliminates dynamic JS number[] GC spikes)
let _lodVertCap = 8192;
let _lodIdxCap = 12288;
let _lodPos = new Float32Array(_lodVertCap * 3);
let _lodNorm = new Float32Array(_lodVertCap * 3);
let _lodCol = new Float32Array(_lodVertCap * 3);
let _lodUv = new Float32Array(_lodVertCap * 2);
let _lodMat = new Int8Array(_lodVertCap);
let _lodTier = new Int8Array(_lodVertCap);
let _lodIdx = new Uint32Array(_lodIdxCap);

function ensureLodScratch(needV: number, needI: number): void {
  if (needV > _lodVertCap) {
    while (_lodVertCap < needV) _lodVertCap *= 2;
    const np = new Float32Array(_lodVertCap * 3); np.set(_lodPos); _lodPos = np;
    const nn = new Float32Array(_lodVertCap * 3); nn.set(_lodNorm); _lodNorm = nn;
    const nc = new Float32Array(_lodVertCap * 3); nc.set(_lodCol); _lodCol = nc;
    const nu = new Float32Array(_lodVertCap * 2); nu.set(_lodUv); _lodUv = nu;
    const nm = new Int8Array(_lodVertCap); nm.set(_lodMat); _lodMat = nm;
    const nt = new Int8Array(_lodVertCap); nt.set(_lodTier); _lodTier = nt;
  }
  if (needI > _lodIdxCap) {
    while (_lodIdxCap < needI) _lodIdxCap *= 2;
    const ni = new Uint32Array(_lodIdxCap); ni.set(_lodIdx); _lodIdx = ni;
  }
}

export interface BuiltLodTileMesh {
  geometry: BufferGeometry;
  minY: number;
  maxY: number;
  /** Conservative minimum ridge height for HorizonOcclusionCuller. */
  minRidgeY: number;
}

/**
 * Builds a single-draw-call-ready BufferGeometry for any distant LOD tile (LOD 1..4)
 * using pre-allocated scratch TypedArrays, seam-aligned height quantization, compact border
 * skirts, and world-space deterministic trees that match LOD 0 positions exactly.
 */
export function buildLodTerrainTileGeometry(
  terrain: ProceduralTerrain,
  tier: LodTierSpec,
  tx: number,
  tz: number,
  innerSeamMask = 0,
): BuiltLodTileMesh {
  const N = tier.cellsPerTile;
  const cell = tier.cellSize;
  const originX = tx * tier.tileSpan;
  const originZ = tz * tier.tileSpan;
  const clampedLod = Math.min(2, tier.level);

  const stride = N + 2;
  const heights = new Float32Array(stride * stride);
  const waterFlags = new Uint8Array(stride * stride);
  const surfBlocks = new Uint8Array(stride * stride);
  const subBlocks = new Uint8Array(stride * stride);
  const deepBlocks = new Uint8Array(stride * stride);
  const tintR = new Float32Array(stride * stride);
  const tintG = new Float32Array(stride * stride);
  const tintB = new Float32Array(stride * stride);

  const sample: TerrainColumnSample = {
    surfaceHeightM: 0,
    hasWater: false,
    waterHeightM: SEA_LEVEL_M,
    biome: 'plains',
    surfaceBlock: BLOCKS.GRASS,
    subsurfaceBlock: BLOCKS.DIRT,
    deepBlock: BLOCKS.STONE,
    tintR: 1,
    tintG: 1,
    tintB: 1,
    clearingWeight: 0,
  };

  for (let gz = -1; gz <= N; gz++) {
    const wz = originZ + (gz + 0.5) * cell;
    for (let gx = -1; gx <= N; gx++) {
      const wx = originX + (gx + 0.5) * cell;
      terrain.sampleColumn(wx, wz, sample);
      const idx = (gz + 1) * stride + (gx + 1);
      // Exact 5cm voxel top surface convention matching LOD 0: (floor(h / 0.05) + 1) * 0.05
      const qh = (Math.floor(sample.surfaceHeightM / 0.05) + 1) * 0.05;
      heights[idx] = qh;
      waterFlags[idx] = sample.hasWater ? 1 : 0;
      surfBlocks[idx] = sample.surfaceBlock;
      subBlocks[idx] = sample.subsurfaceBlock;
      deepBlocks[idx] = sample.deepBlock;
      tintR[idx] = sample.tintR;
      tintG[idx] = sample.tintG;
      tintB[idx] = sample.tintB;
    }
  }

  let vCount = 0;
  let iCount = 0;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let minRidgeY = Infinity;

  const pushQuad = (
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    x3: number, y3: number, z3: number,
    nx: number, ny: number, nz: number,
    blockId: number,
    shade: number,
    rMul: number, gMul: number, bMul: number,
    useTopColor: boolean,
  ) => {
    if (vCount + 4 > _lodVertCap || iCount + 6 > _lodIdxCap) {
      ensureLodScratch(vCount + 4, iCount + 6);
    }

    const bIdx = blockId & 31;
    const baseR = useTopColor ? _palTopR[bIdx] : _palSideR[bIdx];
    const baseG = useTopColor ? _palTopG[bIdx] : _palSideG[bIdx];
    const baseB = useTopColor ? _palTopB[bIdx] : _palSideB[bIdx];
    const r = Math.min(1, baseR * rMul * shade);
    const g = Math.min(1, baseG * gMul * shade);
    const b = Math.min(1, baseB * bMul * shade);
    const shaderMat = _palShaderMat[bIdx];
    const base = vCount;
    const v3 = base * 3;
    const v2 = base * 2;

    _lodPos[v3] = x0; _lodPos[v3 + 1] = y0; _lodPos[v3 + 2] = z0;
    _lodPos[v3 + 3] = x1; _lodPos[v3 + 4] = y1; _lodPos[v3 + 5] = z1;
    _lodPos[v3 + 6] = x2; _lodPos[v3 + 7] = y2; _lodPos[v3 + 8] = z2;
    _lodPos[v3 + 9] = x3; _lodPos[v3 + 10] = y3; _lodPos[v3 + 11] = z3;

    _lodNorm[v3] = nx; _lodNorm[v3 + 1] = ny; _lodNorm[v3 + 2] = nz;
    _lodNorm[v3 + 3] = nx; _lodNorm[v3 + 4] = ny; _lodNorm[v3 + 5] = nz;
    _lodNorm[v3 + 6] = nx; _lodNorm[v3 + 7] = ny; _lodNorm[v3 + 8] = nz;
    _lodNorm[v3 + 9] = nx; _lodNorm[v3 + 10] = ny; _lodNorm[v3 + 11] = nz;

    _lodCol[v3] = r; _lodCol[v3 + 1] = g; _lodCol[v3 + 2] = b;
    _lodCol[v3 + 3] = r; _lodCol[v3 + 4] = g; _lodCol[v3 + 5] = b;
    _lodCol[v3 + 6] = r; _lodCol[v3 + 7] = g; _lodCol[v3 + 8] = b;
    _lodCol[v3 + 9] = r; _lodCol[v3 + 10] = g; _lodCol[v3 + 11] = b;

    _lodUv[v2] = 0; _lodUv[v2 + 1] = 0;
    _lodUv[v2 + 2] = 1; _lodUv[v2 + 3] = 0;
    _lodUv[v2 + 4] = 1; _lodUv[v2 + 5] = 1;
    _lodUv[v2 + 6] = 0; _lodUv[v2 + 7] = 1;

    _lodMat[base] = shaderMat; _lodMat[base + 1] = shaderMat;
    _lodMat[base + 2] = shaderMat; _lodMat[base + 3] = shaderMat;
    _lodTier[base] = clampedLod; _lodTier[base + 1] = clampedLod;
    _lodTier[base + 2] = clampedLod; _lodTier[base + 3] = clampedLod;

    _lodIdx[iCount] = base;
    _lodIdx[iCount + 1] = base + 1;
    _lodIdx[iCount + 2] = base + 2;
    _lodIdx[iCount + 3] = base;
    _lodIdx[iCount + 4] = base + 2;
    _lodIdx[iCount + 5] = base + 3;

    vCount += 4;
    iCount += 6;

    if (x0 < minX) minX = x0; if (x1 < minX) minX = x1; if (x2 < minX) minX = x2; if (x3 < minX) minX = x3;
    if (x0 > maxX) maxX = x0; if (x1 > maxX) maxX = x1; if (x2 > maxX) maxX = x2; if (x3 > maxX) maxX = x3;
    if (y0 < minY) minY = y0; if (y1 < minY) minY = y1; if (y2 < minY) minY = y2; if (y3 < minY) minY = y3;
    if (y0 > maxY) maxY = y0; if (y1 > maxY) maxY = y1; if (y2 > maxY) maxY = y2; if (y3 > maxY) maxY = y3;
    if (z0 < minZ) minZ = z0; if (z1 < minZ) minZ = z1; if (z2 < minZ) minZ = z2; if (z3 < minZ) minZ = z3;
    if (z0 > maxZ) maxZ = z0; if (z1 > maxZ) maxZ = z1; if (z2 > maxZ) maxZ = z2; if (z3 > maxZ) maxZ = z3;
  };

  const pushBox = (
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
    blockId: number,
    rMul = 1, gMul = 1, bMul = 1,
  ) => {
    pushQuad(x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0, 0, 1, 0, blockId, 1.0, rMul, gMul, bMul, true);
    pushQuad(x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1, 1, 0, 0, blockId, 0.86, rMul, gMul, bMul, false);
    pushQuad(x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0, -1, 0, 0, blockId, 0.78, rMul, gMul, bMul, false);
    pushQuad(x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1, 0, 0, 1, blockId, 0.92, rMul, gMul, bMul, false);
    pushQuad(x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0, 0, 0, -1, blockId, 0.72, rMul, gMul, bMul, false);
  };

  const skirt = tier.skirtDepth;

  for (let lz = 0; lz < N; lz++) {
    const z0 = lz * cell;
    const z1 = z0 + cell;
    const isZMinBorder = lz === 0;
    const isZMaxBorder = lz === N - 1;

    for (let lx = 0; lx < N; lx++) {
      const x0 = lx * cell;
      const x1 = x0 + cell;
      const isXMinBorder = lx === 0;
      const isXMaxBorder = lx === N - 1;

      const idx = (lz + 1) * stride + (lx + 1);
      const h = heights[idx];
      const hasWater = waterFlags[idx] === 1;
      const topY = hasWater ? SEA_LEVEL_M + 0.05 : h;
      if (topY < minRidgeY) minRidgeY = topY;

      const sBlock = hasWater ? BLOCKS.WATER : surfBlocks[idx];
      const wallBlock = hasWater ? BLOCKS.SAND : h > 18.0 ? deepBlocks[idx] : subBlocks[idx];
      const rM = hasWater ? 1.0 : tintR[idx];
      const gM = hasWater ? 1.0 : tintG[idx];
      const bM = hasWater ? 1.0 : tintB[idx];

      const nRight = waterFlags[idx + 1] ? SEA_LEVEL_M + 0.05 : heights[idx + 1];
      const nLeft = waterFlags[idx - 1] ? SEA_LEVEL_M + 0.05 : heights[idx - 1];
      const nSouth = waterFlags[idx + stride] ? SEA_LEVEL_M + 0.05 : heights[idx + stride];
      const nNorth = waterFlags[idx - stride] ? SEA_LEVEL_M + 0.05 : heights[idx - stride];

      const higherNeighbors =
        (nRight > topY ? 1 : 0) +
        (nLeft > topY ? 1 : 0) +
        (nSouth > topY ? 1 : 0) +
        (nNorth > topY ? 1 : 0);
      const topShade = hasWater ? 0.98 : 1.0 - higherNeighbors * 0.04;

      // 1. Top surface quad (+Y)
      pushQuad(
        x0, topY, z1,
        x1, topY, z1,
        x1, topY, z0,
        x0, topY, z0,
        0, 1, 0,
        sBlock,
        topShade,
        rM, gM, bM,
        true,
      );

      // 2. Vertical cliff walls (+X, -X, +Z, -Z) + deep mountain border skirts (skipped on flat water-to-water edges)
      const rightIsWater = waterFlags[idx + 1] === 1;
      const leftIsWater = waterFlags[idx - 1] === 1;
      const southIsWater = waterFlags[idx + stride] === 1;
      const northIsWater = waterFlags[idx - stride] === 1;

      const dropRight =
        isXMaxBorder && !(hasWater && rightIsWater) ? Math.min(nRight, topY - skirt) : nRight;
      if (topY > dropRight + 1e-4) {
        const cliffMat = topY - dropRight > 3.2 ? deepBlocks[idx] : wallBlock;
        pushQuad(x1, dropRight, z1, x1, dropRight, z0, x1, topY, z0, x1, topY, z1, 1, 0, 0, cliffMat, 0.86, rM, gM, bM, false);
      }

      const dropLeft =
        isXMinBorder && !(hasWater && leftIsWater) ? Math.min(nLeft, topY - skirt) : nLeft;
      if (topY > dropLeft + 1e-4) {
        const cliffMat = topY - dropLeft > 3.2 ? deepBlocks[idx] : wallBlock;
        pushQuad(x0, dropLeft, z0, x0, dropLeft, z1, x0, topY, z1, x0, topY, z0, -1, 0, 0, cliffMat, 0.78, rM, gM, bM, false);
      }

      const dropSouth =
        isZMaxBorder && !(hasWater && southIsWater) ? Math.min(nSouth, topY - skirt) : nSouth;
      if (topY > dropSouth + 1e-4) {
        const cliffMat = topY - dropSouth > 3.2 ? deepBlocks[idx] : wallBlock;
        pushQuad(x0, dropSouth, z1, x1, dropSouth, z1, x1, topY, z1, x0, topY, z1, 0, 0, 1, cliffMat, 0.92, rM, gM, bM, false);
      }

      const dropNorth =
        isZMinBorder && !(hasWater && northIsWater) ? Math.min(nNorth, topY - skirt) : nNorth;
      if (topY > dropNorth + 1e-4) {
        const cliffMat = topY - dropNorth > 3.2 ? deepBlocks[idx] : wallBlock;
        pushQuad(x1, dropNorth, z0, x0, dropNorth, z0, x0, topY, z0, x1, topY, z0, 0, 0, -1, cliffMat, 0.72, rM, gM, bM, false);
      }

      // 2b. Upward seam wall ONLY on borders touching the finer level-1 inner cutout (seals downhill cracks under finer LOD)
      if (innerSeamMask !== 0) {
        const sampleEdgeTopY = (ewx: number, ewz: number): number => {
          terrain.sampleColumn(ewx, ewz, sample);
          return sample.hasWater ? SEA_LEVEL_M + 0.05 : (Math.floor(sample.surfaceHeightM / 0.05) + 1) * 0.05;
        };
        if ((innerSeamMask & 1) !== 0 && isXMinBorder) {
          const edgeY = Math.max(
            sampleEdgeTopY(originX, originZ + z0 + 0.025),
            sampleEdgeTopY(originX, originZ + (z0 + z1) * 0.5),
            sampleEdgeTopY(originX, originZ + z1 - 0.025),
          );
          if (edgeY > topY + 1e-4) {
            const seamMat = edgeY - topY > 3.2 ? deepBlocks[idx] : wallBlock;
            pushQuad(x0, topY, z1, x0, topY, z0, x0, edgeY, z0, x0, edgeY, z1, 1, 0, 0, seamMat, 0.86, rM, gM, bM, false);
          }
        }
        if ((innerSeamMask & 2) !== 0 && isXMaxBorder) {
          const edgeY = Math.max(
            sampleEdgeTopY(originX + tier.tileSpan, originZ + z0 + 0.025),
            sampleEdgeTopY(originX + tier.tileSpan, originZ + (z0 + z1) * 0.5),
            sampleEdgeTopY(originX + tier.tileSpan, originZ + z1 - 0.025),
          );
          if (edgeY > topY + 1e-4) {
            const seamMat = edgeY - topY > 3.2 ? deepBlocks[idx] : wallBlock;
            pushQuad(x1, topY, z0, x1, topY, z1, x1, edgeY, z1, x1, edgeY, z0, -1, 0, 0, seamMat, 0.78, rM, gM, bM, false);
          }
        }
        if ((innerSeamMask & 4) !== 0 && isZMinBorder) {
          const edgeY = Math.max(
            sampleEdgeTopY(originX + x0 + 0.025, originZ),
            sampleEdgeTopY(originX + (x0 + x1) * 0.5, originZ),
            sampleEdgeTopY(originX + x1 - 0.025, originZ),
          );
          if (edgeY > topY + 1e-4) {
            const seamMat = edgeY - topY > 3.2 ? deepBlocks[idx] : wallBlock;
            pushQuad(x0, topY, z0, x1, topY, z0, x1, edgeY, z0, x0, edgeY, z0, 0, 0, 1, seamMat, 0.92, rM, gM, bM, false);
          }
        }
        if ((innerSeamMask & 8) !== 0 && isZMaxBorder) {
          const edgeY = Math.max(
            sampleEdgeTopY(originX + x0 + 0.025, originZ + tier.tileSpan),
            sampleEdgeTopY(originX + (x0 + x1) * 0.5, originZ + tier.tileSpan),
            sampleEdgeTopY(originX + x1 - 0.025, originZ + tier.tileSpan),
          );
          if (edgeY > topY + 1e-4) {
            const seamMat = edgeY - topY > 3.2 ? deepBlocks[idx] : wallBlock;
            pushQuad(x1, topY, z1, x0, topY, z1, x0, edgeY, z1, x1, edgeY, z1, 0, 0, -1, seamMat, 0.72, rM, gM, bM, false);
          }
        }
      }
    }
  }

  // 3. World-space deterministic 5-species trees (exact same coordinates as LOD 0 5cm trees!)
  if (tier.emitTrees) {
    terrain.forEachTreeInBounds(originX, originZ, originX + tier.tileSpan, originZ + tier.tileSpan, (tree) => {
      // On LOD 3 (388m ring), cluster distant trees (keep ~45% with fuller crowns) to stay way under lodBatcher vertex cap
      if (tier.level >= 3 && tree.seedHash > 0.45) return;

      const cx = tree.worldX - originX;
      const cz = tree.worldZ - originZ;
      const baseY = (Math.floor(tree.groundY / 0.05) + 1) * 0.05;
      const trunkBlock =
        tree.type === 'jungle'
          ? BLOCKS.JUNGLE_WOOD
          : tree.type === 'birch'
            ? BLOCKS.BIRCH_WOOD
            : BLOCKS.WOOD;
      const leafBlock =
        tree.type === 'jungle' || tree.type === 'palm'
          ? BLOCKS.JUNGLE_LEAVES
          : tree.type === 'pine'
            ? BLOCKS.PINE_LEAVES
            : BLOCKS.LEAVES;

      if (tier.level <= 2) {
        if (tree.type === 'palm') {
          // Segmented leaning tropical palm trunk + flat spreading frond crown
          const rT = Math.max(0.16, tree.trunkRadiusM);
          const midX = cx + tree.leanX * 0.42;
          const midZ = cz + tree.leanZ * 0.42;
          const topX = cx + tree.leanX;
          const topZ = cz + tree.leanZ;
          const midY = baseY + tree.heightM * 0.46;
          const topY = baseY + tree.heightM * 0.88;
          pushBox(cx - rT, baseY - 0.2, cz - rT, cx + rT, midY, cz + rT, trunkBlock);
          pushBox(midX - rT, midY - 0.1, midZ - rT, midX + rT, topY, midZ + rT, trunkBlock);
          const fr = tree.canopyRadiusM * 0.92;
          pushBox(topX - fr, topY - 0.15, topZ - fr * 0.45, topX + fr, topY + 0.35, topZ + fr * 0.45, leafBlock, tree.tintR, tree.tintG, tree.tintB);
          pushBox(topX - fr * 0.45, topY - 0.15, topZ - fr, topX + fr * 0.45, topY + 0.35, topZ + fr, leafBlock, tree.tintR, tree.tintG, tree.tintB);
          return;
        }

        const trunkHalf = Math.max(0.18, tree.trunkRadiusM);
        const trunkTop = baseY + tree.heightM * (tree.type === 'jungle' ? 0.72 : 0.56);
        pushBox(
          cx - trunkHalf, baseY - 0.25, cz - trunkHalf,
          cx + trunkHalf, trunkTop, cz + trunkHalf,
          trunkBlock,
        );
        const cRad = tree.canopyRadiusM;
        if (tree.type === 'jungle') {
          // Wide umbrella jungle canopy + secondary mid-canopy
          const midRad = cRad * 0.72;
          pushBox(cx - midRad, baseY + tree.heightM * 0.46, cz - midRad, cx + midRad, baseY + tree.heightM * 0.64, cz + midRad, leafBlock, tree.tintR, tree.tintG, tree.tintB);
          pushBox(cx - cRad, baseY + tree.heightM * 0.66, cz - cRad, cx + cRad, baseY + tree.heightM * 0.90, cz + cRad, leafBlock, tree.tintR, tree.tintG, tree.tintB);
          const capR = cRad * 0.66;
          pushBox(cx - capR, baseY + tree.heightM * 0.90, cz - capR, cx + capR, baseY + tree.heightM, cz + capR, leafBlock, tree.tintR, tree.tintG, tree.tintB);
        } else {
          const cBase = baseY + tree.heightM * (tree.type === 'pine' ? 0.32 : 0.44);
          const cMid = baseY + tree.heightM * 0.76;
          const cTop = baseY + tree.heightM;
          pushBox(cx - cRad, cBase, cz - cRad, cx + cRad, cMid, cz + cRad, leafBlock, tree.tintR, tree.tintG, tree.tintB);
          const topRad = cRad * (tree.type === 'pine' ? 0.50 : 0.68);
          pushBox(cx - topRad, cMid, cz - topRad, cx + topRad, cTop, cz + topRad, leafBlock, tree.tintR, tree.tintG, tree.tintB);
        }
      } else {
        // LOD 3 lightweight distant forest/jungle canopy cluster (5 quads)
        const cRad = tree.canopyRadiusM * 1.25;
        const cBase = baseY + tree.heightM * 0.28;
        const cTop = baseY + tree.heightM;
        pushBox(cx - cRad, cBase, cz - cRad, cx + cRad, cTop, cz + cRad, leafBlock, tree.tintR, tree.tintG, tree.tintB);
      }
    });
  }

  // 4. LOD 1 prominent ground props (cacti, lush jungle bushes, mossy boulders)
  if (tier.level === 1 && typeof terrain.forEachPropInBounds === 'function') {
    terrain.forEachPropInBounds(originX, originZ, originX + tier.tileSpan, originZ + tier.tileSpan, (prop) => {
      if (prop.kind !== 'cactus' && prop.kind !== 'bush' && prop.kind !== 'boulder') return;
      const cx = prop.worldX - originX;
      const cz = prop.worldZ - originZ;
      const baseY = (Math.floor(prop.groundY / 0.05) + 1) * 0.05;
      const r = prop.kind === 'cactus' ? 0.18 : prop.radiusM * 0.85;
      pushBox(cx - r, baseY - 0.1, cz - r, cx + r, baseY + prop.heightM, cz + r, prop.blockId);
    });
  }

  // 5. Ancient mossy stone ruins & stepped jungle temples visible cleanly across LOD 1..3
  if (tier.level >= 1 && tier.level <= 3 && typeof terrain.forEachLandmarkInBounds === 'function') {
    terrain.forEachLandmarkInBounds(originX, originZ, originX + tier.tileSpan, originZ + tier.tileSpan, (lm) => {
      const cx = lm.worldX - originX;
      const cz = lm.worldZ - originZ;
      const baseY = (Math.floor(lm.groundY / 0.05) + 1) * 0.05;
      const hs = lm.halfSizeM;
      if (lm.kind === 'jungle_temple') {
        pushBox(cx - hs, baseY - 1.0, cz - hs, cx + hs, baseY + 1.15, cz + hs, BLOCKS.MOSSY_STONE);
        const r1 = hs - 0.75;
        pushBox(cx - r1, baseY + 1.15, cz - r1, cx + r1, baseY + 2.25, cz + r1, BLOCKS.MOSSY_STONE);
        const r2 = hs - 1.5;
        pushBox(cx - r2, baseY + 2.25, cz - r2, cx + r2, baseY + 3.25, cz + r2, BLOCKS.MOSSY_STONE);
        pushBox(cx - 0.3, baseY + 3.25, cz - 0.3, cx + 0.3, baseY + lm.heightM, cz + 0.3, BLOCKS.LANTERN);
      } else {
        pushBox(cx - hs, baseY - 0.8, cz - hs, cx + hs, baseY + 0.25, cz + hs, BLOCKS.MOSSY_STONE);
        const pOff = hs - 0.38;
        pushBox(cx - pOff - 0.3, baseY, cz + pOff - 0.3, cx - pOff + 0.3, baseY + lm.heightM, cz + pOff + 0.3, BLOCKS.MOSSY_STONE);
        pushBox(cx + pOff - 0.3, baseY, cz + pOff - 0.3, cx + pOff + 0.3, baseY + lm.heightM, cz + pOff + 0.3, BLOCKS.MOSSY_STONE);
        pushBox(cx - pOff - 0.3, baseY + lm.heightM - 0.45, cz + pOff - 0.26, cx + pOff + 0.3, baseY + lm.heightM, cz + pOff + 0.26, BLOCKS.MOSSY_STONE);
        pushBox(cx - 0.24, baseY + 0.25, cz - 0.24, cx + 0.24, baseY + 1.05, cz + 0.24, BLOCKS.LANTERN);
      }
    });
  }

  const geo = new BufferGeometry();
  geo.isVoxelGeometry = true;
  geo.setAttribute('position', new BufferAttribute(_lodPos.slice(0, vCount * 3), 3));
  geo.setAttribute('normal', new BufferAttribute(_lodNorm.slice(0, vCount * 3), 3));
  geo.setAttribute('color', new BufferAttribute(_lodCol.slice(0, vCount * 3), 3));
  geo.setAttribute('uv', new BufferAttribute(_lodUv.slice(0, vCount * 2), 2));
  geo.setAttribute('voxelMaterial', new BufferAttribute(_lodMat.slice(0, vCount), 1));
  geo.setAttribute('lodLevel', new BufferAttribute(_lodTier.slice(0, vCount), 1));
  geo.setIndex(new BufferAttribute(_lodIdx.slice(0, iCount), 1));
  if (vCount > 0) {
    geo.boundingBox = new Box3(new Vector3(minX, minY, minZ), new Vector3(maxX, maxY, maxZ));
    geo.computeBoundingSphere();
  }

  return {
    geometry: geo,
    minY: Number.isFinite(minY) ? minY : 0,
    maxY: Number.isFinite(maxY) ? maxY : 0,
    minRidgeY: Number.isFinite(minRidgeY) ? minRidgeY : 0,
  };
}
