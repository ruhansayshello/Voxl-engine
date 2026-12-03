import { BufferAttribute } from '../core/BufferAttribute.js';
import { BufferGeometry } from '../core/BufferGeometry.js';
import { Box3, Color, Vector3 } from '../math/index.js';
import { VOXEL_MAT_DEFAULT, VOXEL_MAT_GLASS } from './VoxelPotatoShader.js';

export const DEFAULT_SUBCHUNK_SIZE = 16;

export interface VoxelMesherPaletteEntry {
  /** Base linear/sRGB hex color used for vertex color tinting (or fallback when using Lambert/Basic materials). */
  color: number;
  /** VoxelPotatoShader material ID (0..6). */
  shaderMatId?: number;
  /** Optional top-face color override (e.g. grass top vs dirt side). */
  topColor?: number;
  /** Optional bottom-face color override. */
  bottomColor?: number;
  /** True for transparent blocks like water/glass so opaque neighbors don't cull against them. */
  transparent?: boolean;
  /** Emissive brightness boost (1.0 = normal, >1.0 = bright/glowing). */
  emissiveBoost?: number;
}

export interface BuildVoxelChunkMeshOptions {
  /**
   * Voxel sampler in world voxel coordinates `(wx, wy, wz) -> material id (0 = air)`.
   * Optional when `paddedVoxels` is provided directly.
   */
  getVoxel?: (wx: number, wy: number, wz: number) => number;
  /**
   * Optional 1-voxel-padded flat `Uint8Array` of length `(dimX + 2) * (dimY + 2) * (dimZ + 2)`
   * laid out as `idx = (lx + 1) + padX * ((lz + 1) + padZ * (ly + 1))`.
   * When supplied, meshing performs zero `getVoxel` callback invocations.
   */
  paddedVoxels?: Uint8Array;
  /** Chunk origin in world voxel coordinates. */
  originX: number;
  originY: number;
  originZ: number;
  /** Chunk dimensions in voxels. */
  sizeX: number;
  sizeY: number;
  sizeZ: number;
  /** Scale of 1 voxel in world units (default 1.0). */
  voxelSize?: number;
  /** Step size in voxels (1 = LOD0, 2 = LOD1, 4 = LOD2). */
  step?: number;
  /** LOD tier stamped into the `lodLevel` vertex attribute (0, 1, or 2). */
  lodLevel?: number;
  /** Whether to bake smooth 4-sample per-vertex ambient occlusion into vertex colors. */
  bakeAO?: boolean;
  /** Palette lookup from voxel block ID -> visual/material attributes. */
  palette: Record<number, VoxelMesherPaletteEntry>;
  /** Build opaque faces only (false) or transparent faces only (true). */
  transparentPass?: boolean;
  /** Whether to tint vertex color with the block's RGB color (true for Lambert/Basic/Textured, false when VoxelPotatoShader supplies palette color). */
  encodeColorInVertices?: boolean;
  /**
   * When true, returns `.subarray()` views backed by module-level scratch buffers for zero-copy
   * immediate upload/batching (must be consumed before the next `buildVoxelChunkGeometry` call).
   * Defaults to `false` (returns trimmed `.slice()` typed arrays safe for long-lived chunk meshes).
   */
  reuseScratchView?: boolean;
}

export interface RawVoxelChunkMeshData {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  uvs: Float32Array;
  voxelMaterial: Int8Array;
  lodLevel: Int8Array;
  indices: Uint32Array;
  vertexCount: number;
  indexCount: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface BuiltVoxelSubChunk {
  subY: number;
  originY: number;
  sizeY: number;
  geometry: BufferGeometry;
  isEmpty: boolean;
}

export interface BuildVoxelSubChunksOptions extends BuildVoxelChunkMeshOptions {
  /** Vertical slice height in voxels (default 16 for 16x16x16 sub-chunks). */
  subChunkSize?: number;
  /** Optional bitmask of sub-chunks to rebuild (bit `i` = sub-chunk `i`). Omit to build all. */
  subChunkMask?: number;
}

export interface VoxelDDARaycastHit {
  wx: number;
  wy: number;
  wz: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  materialId: number;
  distance: number;
}

interface CompiledFaceDef {
  dx: number;
  dy: number;
  dz: number;
  shade: number;
  // Flat 4-corner offsets [c0x,c0y,c0z, c1x,...]
  cx: readonly [number, number, number, number];
  cy: readonly [number, number, number, number];
  cz: readonly [number, number, number, number];
  u: readonly [number, number, number, number];
  v: readonly [number, number, number, number];
  // Precomputed AO axis deltas per corner (dx1,dy1,dz1) and (dx2,dy2,dz2)
  ao1x: readonly [number, number, number, number];
  ao1y: readonly [number, number, number, number];
  ao1z: readonly [number, number, number, number];
  ao2x: readonly [number, number, number, number];
  ao2y: readonly [number, number, number, number];
  ao2z: readonly [number, number, number, number];
}

const RAW_FACE_DEFS: ReadonlyArray<{
  dir: readonly [number, number, number];
  shade: number;
  corners: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  uvs: readonly [
    readonly [number, number],
    readonly [number, number],
    readonly [number, number],
    readonly [number, number],
  ];
  aoAxes: readonly [readonly [number, number, number], readonly [number, number, number]];
}> = [
  // 0: +Y Top
  {
    dir: [0, 1, 0],
    shade: 1.0,
    corners: [
      [0, 1, 1],
      [1, 1, 1],
      [1, 1, 0],
      [0, 1, 0],
    ],
    uvs: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    aoAxes: [
      [1, 0, 0],
      [0, 0, 1],
    ],
  },
  // 1: -Y Bottom
  {
    dir: [0, -1, 0],
    shade: 0.62,
    corners: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 0, 1],
      [0, 0, 1],
    ],
    uvs: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    aoAxes: [
      [1, 0, 0],
      [0, 0, 1],
    ],
  },
  // 2: +X East
  {
    dir: [1, 0, 0],
    shade: 0.86,
    corners: [
      [1, 0, 1],
      [1, 0, 0],
      [1, 1, 0],
      [1, 1, 1],
    ],
    uvs: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    aoAxes: [
      [0, 1, 0],
      [0, 0, 1],
    ],
  },
  // 3: -X West
  {
    dir: [-1, 0, 0],
    shade: 0.78,
    corners: [
      [0, 0, 0],
      [0, 0, 1],
      [0, 1, 1],
      [0, 1, 0],
    ],
    uvs: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    aoAxes: [
      [0, 1, 0],
      [0, 0, 1],
    ],
  },
  // 4: +Z South
  {
    dir: [0, 0, 1],
    shade: 0.92,
    corners: [
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1],
    ],
    uvs: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    aoAxes: [
      [1, 0, 0],
      [0, 1, 0],
    ],
  },
  // 5: -Z North
  {
    dir: [0, 0, -1],
    shade: 0.72,
    corners: [
      [1, 0, 0],
      [0, 0, 0],
      [0, 1, 0],
      [1, 1, 0],
    ],
    uvs: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    aoAxes: [
      [1, 0, 0],
      [0, 1, 0],
    ],
  },
];

// Precompile face definitions into branch-free flat corner & AO offset tuples once at module load
const FACE_DEFS: readonly CompiledFaceDef[] = RAW_FACE_DEFS.map((raw) => {
  const [dx, dy, dz] = raw.dir;
  const [ax1, ax2] = raw.aoAxes;
  const ao1x: number[] = [];
  const ao1y: number[] = [];
  const ao1z: number[] = [];
  const ao2x: number[] = [];
  const ao2y: number[] = [];
  const ao2z: number[] = [];

  for (let c = 0; c < 4; c++) {
    const [cx, cy, cz] = raw.corners[c];
    const s1Dir =
      ax1[0] !== 0 ? (cx > 0 ? 1 : -1) : ax1[1] !== 0 ? (cy > 0 ? 1 : -1) : cz > 0 ? 1 : -1;
    const s2Dir =
      ax2[0] !== 0 ? (cx > 0 ? 1 : -1) : ax2[1] !== 0 ? (cy > 0 ? 1 : -1) : cz > 0 ? 1 : -1;
    ao1x.push(ax1[0] * s1Dir);
    ao1y.push(ax1[1] * s1Dir);
    ao1z.push(ax1[2] * s1Dir);
    ao2x.push(ax2[0] * s2Dir);
    ao2y.push(ax2[1] * s2Dir);
    ao2z.push(ax2[2] * s2Dir);
  }

  return {
    dx,
    dy,
    dz,
    shade: raw.shade,
    cx: [raw.corners[0][0], raw.corners[1][0], raw.corners[2][0], raw.corners[3][0]],
    cy: [raw.corners[0][1], raw.corners[1][1], raw.corners[2][1], raw.corners[3][1]],
    cz: [raw.corners[0][2], raw.corners[1][2], raw.corners[2][2], raw.corners[3][2]],
    u: [raw.uvs[0][0], raw.uvs[1][0], raw.uvs[2][0], raw.uvs[3][0]],
    v: [raw.uvs[0][1], raw.uvs[1][1], raw.uvs[2][1], raw.uvs[3][1]],
    ao1x: ao1x as [number, number, number, number],
    ao1y: ao1y as [number, number, number, number],
    ao1z: ao1z as [number, number, number, number],
    ao2x: ao2x as [number, number, number, number],
    ao2y: ao2y as [number, number, number, number],
    ao2z: ao2z as [number, number, number, number],
  };
});

// ============================================================================
// Pre-Allocated Reusable Module-Level Scratch Buffers (Zero GC During Meshing)
// ============================================================================

const INITIAL_SCRATCH_VERTS = 16384;
const INITIAL_SCRATCH_INDICES = 24576;

let _scratchVertCap = INITIAL_SCRATCH_VERTS;
let _scratchIdxCap = INITIAL_SCRATCH_INDICES;
let _scratchPos = new Float32Array(_scratchVertCap * 3);
let _scratchNorm = new Float32Array(_scratchVertCap * 3);
let _scratchCol = new Float32Array(_scratchVertCap * 3);
let _scratchUv = new Float32Array(_scratchVertCap * 2);
let _scratchMatId = new Int8Array(_scratchVertCap);
let _scratchLod = new Int8Array(_scratchVertCap);
let _scratchIndices = new Uint32Array(_scratchIdxCap);

let _scratchPaddedVoxels = new Uint8Array(18 * 18 * 18);
const _scratchCornerAOs = new Float32Array(4);
const _faceAoOff1 = new Int32Array(24);
const _faceAoOff2 = new Int32Array(24);
const _faceNeighborOff = new Int32Array(6);

// Flat 256-entry palette LUT populated once per build call (eliminates JS object & Color lookups in inner loop)
const _lutTransparent = new Uint8Array(256);
const _lutOpaqueSolid = new Uint8Array(256);
const _lutShaderMat = new Int8Array(256);
const _lutEmissive = new Float32Array(256);
const _lutBaseR = new Float32Array(256);
const _lutBaseG = new Float32Array(256);
const _lutBaseB = new Float32Array(256);
const _lutTopR = new Float32Array(256);
const _lutTopG = new Float32Array(256);
const _lutTopB = new Float32Array(256);
const _lutBotR = new Float32Array(256);
const _lutBotG = new Float32Array(256);
const _lutBotB = new Float32Array(256);

const _tmpColor = new Color();

function ensureScratchCapacity(neededVerts: number, neededIndices: number): void {
  if (neededVerts > _scratchVertCap) {
    let nextCap = _scratchVertCap;
    while (nextCap < neededVerts) nextCap *= 2;
    const nextPos = new Float32Array(nextCap * 3);
    nextPos.set(_scratchPos);
    const nextNorm = new Float32Array(nextCap * 3);
    nextNorm.set(_scratchNorm);
    const nextCol = new Float32Array(nextCap * 3);
    nextCol.set(_scratchCol);
    const nextUv = new Float32Array(nextCap * 2);
    nextUv.set(_scratchUv);
    const nextMat = new Int8Array(nextCap);
    nextMat.set(_scratchMatId);
    const nextLod = new Int8Array(nextCap);
    nextLod.set(_scratchLod);
    _scratchPos = nextPos;
    _scratchNorm = nextNorm;
    _scratchCol = nextCol;
    _scratchUv = nextUv;
    _scratchMatId = nextMat;
    _scratchLod = nextLod;
    _scratchVertCap = nextCap;
  }

  if (neededIndices > _scratchIdxCap) {
    let nextCap = _scratchIdxCap;
    while (nextCap < neededIndices) nextCap *= 2;
    const nextIdx = new Uint32Array(nextCap);
    nextIdx.set(_scratchIndices);
    _scratchIndices = nextIdx;
    _scratchIdxCap = nextCap;
  }
}

function ensurePaddedCapacity(neededLen: number): Uint8Array {
  if (_scratchPaddedVoxels.length < neededLen) {
    _scratchPaddedVoxels = new Uint8Array(neededLen);
  }
  return _scratchPaddedVoxels;
}

function compilePaletteLUT(
  palette: Record<number, VoxelMesherPaletteEntry>,
  encodeColorInVertices: boolean,
): void {
  _lutTransparent.fill(0);
  _lutOpaqueSolid.fill(1);
  _lutOpaqueSolid[0] = 0; // Air is never opaque solid
  _lutShaderMat.fill(VOXEL_MAT_DEFAULT);
  _lutEmissive.fill(1.0);
  _lutBaseR.fill(1.0);
  _lutBaseG.fill(1.0);
  _lutBaseB.fill(1.0);
  _lutTopR.fill(1.0);
  _lutTopG.fill(1.0);
  _lutTopB.fill(1.0);
  _lutBotR.fill(1.0);
  _lutBotG.fill(1.0);
  _lutBotB.fill(1.0);

  for (const key in palette) {
    const id = Number(key) & 0xff;
    if (id === 0) continue;
    const spec = palette[id];
    if (!spec) continue;
    const isTrans = spec.transparent ? 1 : 0;
    _lutTransparent[id] = isTrans;
    _lutOpaqueSolid[id] = isTrans ? 0 : 1;
    _lutShaderMat[id] = spec.shaderMatId ?? (isTrans ? VOXEL_MAT_GLASS : VOXEL_MAT_DEFAULT);
    _lutEmissive[id] = spec.emissiveBoost ?? 1.0;

    if (encodeColorInVertices) {
      _tmpColor.setHex(spec.color ?? 0xffffff);
      _lutBaseR[id] = _tmpColor.r;
      _lutBaseG[id] = _tmpColor.g;
      _lutBaseB[id] = _tmpColor.b;

      if (spec.topColor !== undefined) {
        _tmpColor.setHex(spec.topColor);
        _lutTopR[id] = _tmpColor.r;
        _lutTopG[id] = _tmpColor.g;
        _lutTopB[id] = _tmpColor.b;
      } else {
        _lutTopR[id] = _lutBaseR[id];
        _lutTopG[id] = _lutBaseG[id];
        _lutTopB[id] = _lutBaseB[id];
      }

      if (spec.bottomColor !== undefined) {
        _tmpColor.setHex(spec.bottomColor);
        _lutBotR[id] = _tmpColor.r;
        _lutBotG[id] = _tmpColor.g;
        _lutBotB[id] = _tmpColor.b;
      } else {
        _lutBotR[id] = _lutBaseR[id];
        _lutBotG[id] = _lutBaseG[id];
        _lutBotB[id] = _lutBaseB[id];
      }
    }
  }
}

/**
 * Packs a 1-voxel-padded `Uint8Array` of dimensions `(dimX + 2) * (dimY + 2) * (dimZ + 2)`
 * suitable for zero-callback `buildVoxelChunkGeometry({ paddedVoxels })` or Web Worker transfer.
 *
 * Flat layout: `idx = (lx + 1) + padX * ((lz + 1) + padZ * (ly + 1))`
 */
export function packPaddedVoxelGrid(
  getVoxel: (wx: number, wy: number, wz: number) => number,
  originX: number,
  originY: number,
  originZ: number,
  sizeX: number,
  sizeY: number,
  sizeZ: number,
  step = 1,
  outBuffer?: Uint8Array,
): { padded: Uint8Array; dimX: number; dimY: number; dimZ: number; nonAirCount: number } {
  const s = Math.max(1, Math.floor(step));
  const dimX = Math.ceil(sizeX / s);
  const dimY = Math.ceil(sizeY / s);
  const dimZ = Math.ceil(sizeZ / s);
  const padX = dimX + 2;
  const padY = dimY + 2;
  const padZ = dimZ + 2;
  const total = padX * padY * padZ;
  const padded = outBuffer && outBuffer.length >= total ? outBuffer : new Uint8Array(total);

  let nonAirCount = 0;
  let dst = 0;
  for (let py = 0; py < padY; py++) {
    const wy = originY + (py - 1) * s;
    const insideY = py >= 1 && py <= dimY;
    for (let pz = 0; pz < padZ; pz++) {
      const wz = originZ + (pz - 1) * s;
      const insideYZ = insideY && pz >= 1 && pz <= dimZ;
      for (let px = 0; px < padX; px++) {
        const wx = originX + (px - 1) * s;
        const v = getVoxel(wx, wy, wz) & 0xff;
        padded[dst++] = v;
        if (v !== 0 && insideYZ && px >= 1 && px <= dimX) {
          nonAirCount++;
        }
      }
    }
  }

  return { padded, dimX, dimY, dimZ, nonAirCount };
}

/**
 * Returns the 16-voxel sub-chunk vertical index (and adjacent sub-chunk index if on a
 * sub-chunk boundary) affected by a voxel edit at local/world Y coordinate `vy`.
 */
export function getAffectedSubChunkIndices(
  vy: number,
  subChunkSize = DEFAULT_SUBCHUNK_SIZE,
  minSubY = 0,
  maxSubY = 31,
): number[] {
  const size = Math.max(1, Math.floor(subChunkSize));
  const subY = Math.floor(vy / size);
  const out: number[] = [];
  if (subY >= minSubY && subY <= maxSubY) out.push(subY);
  const localY = ((vy % size) + size) % size;
  if (localY === 0 && subY - 1 >= minSubY && subY - 1 <= maxSubY) {
    out.push(subY - 1);
  } else if (localY === size - 1 && subY + 1 >= minSubY && subY + 1 <= maxSubY) {
    out.push(subY + 1);
  }
  return out;
}

/**
 * Core zero-allocation CPU voxel mesher returning raw typed arrays.
 * Uses 1-voxel-padded direct `Uint8Array` indexing, pre-allocated reusable scratch buffers,
 * flat 256-entry palette LUTs, and precomputed AO offsets.
 */
export function buildVoxelChunkMeshData(options: BuildVoxelChunkMeshOptions): RawVoxelChunkMeshData {
  const {
    getVoxel,
    paddedVoxels,
    originX,
    originY,
    originZ,
    sizeX,
    sizeY,
    sizeZ,
    voxelSize = 1.0,
    step = 1,
    lodLevel = 0,
    bakeAO = true,
    palette,
    transparentPass = false,
    encodeColorInVertices = true,
    reuseScratchView = false,
  } = options;

  const s = Math.max(1, Math.floor(step));
  const dimX = Math.ceil(sizeX / s);
  const dimY = Math.ceil(sizeY / s);
  const dimZ = Math.ceil(sizeZ / s);
  const padX = dimX + 2;
  const padY = dimY + 2;
  const padZ = dimZ + 2;
  const strideZ = padX;
  const strideY = padX * padZ;
  const neededPaddedLen = padX * padY * padZ;

  let padded: Uint8Array;
  let nonAirCount = 1;

  if (paddedVoxels !== undefined) {
    if (paddedVoxels.length < neededPaddedLen) {
      throw new Error(
        `buildVoxelChunkMeshData: paddedVoxels length (${paddedVoxels.length}) is smaller than required (${neededPaddedLen})`,
      );
    }
    padded = paddedVoxels;
  } else if (getVoxel !== undefined) {
    const scratchPad = ensurePaddedCapacity(neededPaddedLen);
    const packed = packPaddedVoxelGrid(
      getVoxel,
      originX,
      originY,
      originZ,
      sizeX,
      sizeY,
      sizeZ,
      s,
      scratchPad,
    );
    padded = packed.padded;
    nonAirCount = packed.nonAirCount;
  } else {
    throw new Error('buildVoxelChunkMeshData: either paddedVoxels or getVoxel must be provided.');
  }

  // Fast empty-chunk bailout
  if (nonAirCount === 0 || dimX <= 0 || dimY <= 0 || dimZ <= 0) {
    return {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      colors: new Float32Array(0),
      uvs: new Float32Array(0),
      voxelMaterial: new Int8Array(0),
      lodLevel: new Int8Array(0),
      indices: new Uint32Array(0),
      vertexCount: 0,
      indexCount: 0,
      minX: 0,
      minY: 0,
      minZ: 0,
      maxX: 0,
      maxY: 0,
      maxZ: 0,
    };
  }

  compilePaletteLUT(palette, encodeColorInVertices);

  // Precompute flat padded-array offsets for all 6 neighbor directions & 24 AO corner probes
  for (let f = 0; f < 6; f++) {
    const fd = FACE_DEFS[f];
    _faceNeighborOff[f] = fd.dx + fd.dz * strideZ + fd.dy * strideY;
    const base4 = f * 4;
    for (let c = 0; c < 4; c++) {
      _faceAoOff1[base4 + c] = fd.ao1x[c] + fd.ao1z[c] * strideZ + fd.ao1y[c] * strideY;
      _faceAoOff2[base4 + c] = fd.ao2x[c] + fd.ao2z[c] * strideZ + fd.ao2y[c] * strideY;
    }
  }

  const targetTrans = transparentPass ? 1 : 0;
  const cellScale = voxelSize * s;
  const lodByte = lodLevel | 0;

  let vCount = 0;
  let iCount = 0;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let iy = 0; iy < dimY; iy++) {
    const yOff = (iy + 1) * strideY;
    const basePy = iy * cellScale;
    for (let iz = 0; iz < dimZ; iz++) {
      const yzOff = yOff + (iz + 1) * strideZ;
      const basePz = iz * cellScale;
      for (let ix = 0; ix < dimX; ix++) {
        const pIdx = yzOff + ix + 1;
        const mat = padded[pIdx];
        if (mat === 0) continue;

        const isTrans = _lutTransparent[mat];
        if (isTrans !== targetTrans) continue;

        const shaderMatId = _lutShaderMat[mat];
        const emissive = _lutEmissive[mat];
        const basePx = ix * cellScale;
        const doAO = bakeAO && isTrans === 0;

        for (let f = 0; f < 6; f++) {
          const nIdx = pIdx + _faceNeighborOff[f];
          const neighbor = padded[nIdx];
          if (neighbor !== 0) {
            const nTrans = _lutTransparent[neighbor];
            if (isTrans === 0 && nTrans === 0) continue;
            if (isTrans === 1 && neighbor === mat) continue;
          }

          if (vCount + 4 > _scratchVertCap || iCount + 6 > _scratchIdxCap) {
            ensureScratchCapacity(vCount + 4, iCount + 6);
          }

          const face = FACE_DEFS[f];
          const fdx = face.dx;
          const fdy = face.dy;
          const fdz = face.dz;
          const faceShadeEmissive = face.shade * emissive;

          let r: number;
          let g: number;
          let b: number;
          if (f === 0) {
            r = _lutTopR[mat];
            g = _lutTopG[mat];
            b = _lutTopB[mat];
          } else if (f === 1) {
            r = _lutBotR[mat];
            g = _lutBotG[mat];
            b = _lutBotB[mat];
          } else {
            r = _lutBaseR[mat];
            g = _lutBaseG[mat];
            b = _lutBaseB[mat];
          }

          const baseVertex = vCount;
          const aoBase = f * 4;
          const cxArr = face.cx;
          const cyArr = face.cy;
          const czArr = face.cz;
          const uArr = face.u;
          const vArr = face.v;

          for (let c = 0; c < 4; c++) {
            const vx = basePx + cxArr[c] * cellScale;
            const vy = basePy + cyArr[c] * cellScale;
            const vz = basePz + czArr[c] * cellScale;

            if (vx < minX) minX = vx;
            if (vy < minY) minY = vy;
            if (vz < minZ) minZ = vz;
            if (vx > maxX) maxX = vx;
            if (vy > maxY) maxY = vy;
            if (vz > maxZ) maxZ = vz;

            const v3 = vCount * 3;
            const v2 = vCount * 2;
            _scratchPos[v3] = vx;
            _scratchPos[v3 + 1] = vy;
            _scratchPos[v3 + 2] = vz;

            _scratchNorm[v3] = fdx;
            _scratchNorm[v3 + 1] = fdy;
            _scratchNorm[v3 + 2] = fdz;

            _scratchUv[v2] = uArr[c];
            _scratchUv[v2 + 1] = vArr[c];

            _scratchMatId[vCount] = shaderMatId;
            _scratchLod[vCount] = lodByte;

            let ao = 1.0;
            if (doAO) {
              const o1 = _faceAoOff1[aoBase + c];
              const o2 = _faceAoOff2[aoBase + c];
              const occ1 = _lutOpaqueSolid[padded[nIdx + o1]];
              const occ2 = _lutOpaqueSolid[padded[nIdx + o2]];
              if (occ1 !== 0 && occ2 !== 0) {
                ao = 0.42;
              } else {
                const occC = _lutOpaqueSolid[padded[nIdx + o1 + o2]];
                const occ = occ1 + occ2 + occC;
                ao = occ === 0 ? 1.0 : occ === 1 ? 0.82 : occ === 2 ? 0.62 : 0.42;
              }
            }
            _scratchCornerAOs[c] = ao;

            let shadeFactor = faceShadeEmissive * ao;
            if (shadeFactor > 1.35) shadeFactor = 1.35;
            const cr = r * shadeFactor;
            const cg = g * shadeFactor;
            const cb = b * shadeFactor;
            _scratchCol[v3] = cr > 1 ? 1 : cr;
            _scratchCol[v3 + 1] = cg > 1 ? 1 : cg;
            _scratchCol[v3 + 2] = cb > 1 ? 1 : cb;

            vCount++;
          }

          // Flip quad diagonal to prevent anisotropic AO interpolation artifacts
          if (_scratchCornerAOs[0] + _scratchCornerAOs[2] > _scratchCornerAOs[1] + _scratchCornerAOs[3]) {
            _scratchIndices[iCount] = baseVertex;
            _scratchIndices[iCount + 1] = baseVertex + 1;
            _scratchIndices[iCount + 2] = baseVertex + 2;
            _scratchIndices[iCount + 3] = baseVertex;
            _scratchIndices[iCount + 4] = baseVertex + 2;
            _scratchIndices[iCount + 5] = baseVertex + 3;
          } else {
            _scratchIndices[iCount] = baseVertex + 1;
            _scratchIndices[iCount + 1] = baseVertex + 2;
            _scratchIndices[iCount + 2] = baseVertex + 3;
            _scratchIndices[iCount + 3] = baseVertex + 1;
            _scratchIndices[iCount + 4] = baseVertex + 3;
            _scratchIndices[iCount + 5] = baseVertex;
          }
          iCount += 6;
        }
      }
    }
  }

  if (vCount === 0) {
    return {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      colors: new Float32Array(0),
      uvs: new Float32Array(0),
      voxelMaterial: new Int8Array(0),
      lodLevel: new Int8Array(0),
      indices: new Uint32Array(0),
      vertexCount: 0,
      indexCount: 0,
      minX: 0,
      minY: 0,
      minZ: 0,
      maxX: 0,
      maxY: 0,
      maxZ: 0,
    };
  }

  return {
    positions: reuseScratchView
      ? _scratchPos.subarray(0, vCount * 3)
      : _scratchPos.slice(0, vCount * 3),
    normals: reuseScratchView
      ? _scratchNorm.subarray(0, vCount * 3)
      : _scratchNorm.slice(0, vCount * 3),
    colors: reuseScratchView
      ? _scratchCol.subarray(0, vCount * 3)
      : _scratchCol.slice(0, vCount * 3),
    uvs: reuseScratchView
      ? _scratchUv.subarray(0, vCount * 2)
      : _scratchUv.slice(0, vCount * 2),
    voxelMaterial: reuseScratchView
      ? _scratchMatId.subarray(0, vCount)
      : _scratchMatId.slice(0, vCount),
    lodLevel: reuseScratchView
      ? _scratchLod.subarray(0, vCount)
      : _scratchLod.slice(0, vCount),
    indices: reuseScratchView
      ? _scratchIndices.subarray(0, iCount)
      : _scratchIndices.slice(0, iCount),
    vertexCount: vCount,
    indexCount: iCount,
    minX,
    minY,
    minZ,
    maxX,
    maxY,
    maxZ,
  };
}

/**
 * Wraps raw mesh typed arrays (from `buildVoxelChunkMeshData` or `VoxelMesherWorkerPool`)
 * into a ready-to-render VOXL `BufferGeometry`.
 */
export function createGeometryFromRawVoxelMesh(data: RawVoxelChunkMeshData): BufferGeometry {
  const geo = new BufferGeometry();
  geo.isVoxelGeometry = true;
  geo.setAttribute('position', new BufferAttribute(data.positions, 3));
  geo.setAttribute('normal', new BufferAttribute(data.normals, 3));
  geo.setAttribute('color', new BufferAttribute(data.colors, 3));
  geo.setAttribute('uv', new BufferAttribute(data.uvs, 2));
  geo.setAttribute('voxelMaterial', new BufferAttribute(data.voxelMaterial, 1));
  geo.setAttribute('lodLevel', new BufferAttribute(data.lodLevel, 1));
  geo.setIndex(new BufferAttribute(data.indices, 1));
  if (data.vertexCount > 0) {
    geo.boundingBox = new Box3(
      new Vector3(data.minX, data.minY, data.minZ),
      new Vector3(data.maxX, data.maxY, data.maxZ),
    );
    geo.computeBoundingSphere();
  } else {
    geo.boundingBox = null;
    geo.boundingSphere = null;
  }
  return geo;
}

/**
 * General-purpose Voxl chunk mesher with face culling, baked per-vertex AO,
 * UVs, voxelMaterial & lodLevel attributes compatible with both ChunkBatchRenderer
 * (VoxelPotatoShader) and standard MeshLambertMaterial / MeshBasicMaterial.
 *
 * Internally uses 1-voxel-padded direct `Uint8Array` lookups and pre-allocated
 * reusable scratch buffers to eliminate closure call overhead and GC spikes.
 */
export function buildVoxelChunkGeometry(options: BuildVoxelChunkMeshOptions): BufferGeometry {
  return createGeometryFromRawVoxelMesh(buildVoxelChunkMeshData(options));
}

/**
 * Slices a tall chunk column (e.g. `16x32x16` or `16x88x16`) vertically into
 * `subChunkSize` (default `16`) sub-chunks (`16x16x16`) to cut voxel scan work by 50%+
 * on block edits and skip completely empty sub-chunks.
 */
export function buildVoxelSubChunkGeometries(
  options: BuildVoxelSubChunksOptions,
): BuiltVoxelSubChunk[] {
  const subSize = Math.max(1, Math.floor(options.subChunkSize ?? DEFAULT_SUBCHUNK_SIZE));
  const subCount = Math.ceil(options.sizeY / subSize);
  const mask = options.subChunkMask;
  const results: BuiltVoxelSubChunk[] = [];

  const s = Math.max(1, Math.floor(options.step ?? 1));
  const fullDimX = Math.ceil(options.sizeX / s);
  const fullDimZ = Math.ceil(options.sizeZ / s);
  const fullPadPlane = (fullDimX + 2) * (fullDimZ + 2);

  for (let subY = 0; subY < subCount; subY++) {
    if (mask !== undefined && (mask & (1 << subY)) === 0) continue;
    const localOriginY = subY * subSize;
    const sliceY = Math.min(subSize, options.sizeY - localOriginY);
    const subOriginY = options.originY + localOriginY;

    let subPadded: Uint8Array | undefined;
    if (options.paddedVoxels !== undefined) {
      const startLayer = Math.floor(localOriginY / s);
      const subDimY = Math.ceil(sliceY / s);
      const sliceStart = startLayer * fullPadPlane;
      const sliceEnd = (startLayer + subDimY + 2) * fullPadPlane;
      subPadded = options.paddedVoxels.subarray(sliceStart, sliceEnd);
    }

    const raw = buildVoxelChunkMeshData({
      ...options,
      paddedVoxels: subPadded,
      originY: subOriginY,
      sizeY: sliceY,
    });
    results.push({
      subY,
      originY: subOriginY,
      sizeY: sliceY,
      geometry: createGeometryFromRawVoxelMesh(raw),
      isEmpty: raw.vertexCount === 0,
    });
  }

  return results;
}

/**
 * Fast 3D DDA voxel raycaster for block selection, mining, and placement in any Voxl game.
 */
export function raycastVoxels(
  origin: Vector3,
  direction: Vector3,
  maxDistance: number,
  getVoxel: (wx: number, wy: number, wz: number) => number,
  isTargetSolid: (materialId: number) => boolean = (id) => id !== 0,
): VoxelDDARaycastHit | null {
  const dirLen = direction.length();
  if (dirLen < 1e-6) return null;
  const dx = direction.x / dirLen;
  const dy = direction.y / dirLen;
  const dz = direction.z / dirLen;

  let vx = Math.floor(origin.x);
  let vy = Math.floor(origin.y);
  let vz = Math.floor(origin.z);

  const stepX = dx >= 0 ? 1 : -1;
  const stepY = dy >= 0 ? 1 : -1;
  const stepZ = dz >= 0 ? 1 : -1;

  const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
  const tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : Infinity;

  let tMaxX = dx !== 0 ? ((dx > 0 ? vx + 1 - origin.x : origin.x - vx) * tDeltaX) : Infinity;
  let tMaxY = dy !== 0 ? ((dy > 0 ? vy + 1 - origin.y : origin.y - vy) * tDeltaY) : Infinity;
  let tMaxZ = dz !== 0 ? ((dz > 0 ? vz + 1 - origin.z : origin.z - vz) * tDeltaZ) : Infinity;

  let nx = 0;
  let ny = 0;
  let nz = 0;
  let dist = 0;

  const maxSteps = Math.ceil(maxDistance * 3) + 4;
  for (let i = 0; i < maxSteps; i++) {
    if (dist > maxDistance) break;
    const mat = getVoxel(vx, vy, vz);
    if (isTargetSolid(mat)) {
      return {
        wx: vx,
        wy: vy,
        wz: vz,
        normalX: nx,
        normalY: ny,
        normalZ: nz,
        materialId: mat,
        distance: dist,
      };
    }

    if (tMaxX < tMaxY) {
      if (tMaxX < tMaxZ) {
        dist = tMaxX;
        tMaxX += tDeltaX;
        vx += stepX;
        nx = -stepX;
        ny = 0;
        nz = 0;
      } else {
        dist = tMaxZ;
        tMaxZ += tDeltaZ;
        vz += stepZ;
        nx = 0;
        ny = 0;
        nz = -stepZ;
      }
    } else if (tMaxY < tMaxZ) {
      dist = tMaxY;
      tMaxY += tDeltaY;
      vy += stepY;
      nx = 0;
      ny = -stepY;
      nz = 0;
    } else {
      dist = tMaxZ;
      tMaxZ += tDeltaZ;
      vz += stepZ;
      nx = 0;
      ny = 0;
      nz = -stepZ;
    }
  }

  return null;
}
