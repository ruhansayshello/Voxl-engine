import type { BufferGeometry } from '../core/BufferGeometry.js';
import { buildVoxelChunkGeometry, type VoxelMesherPaletteEntry } from './VoxelMesher.js';
import { VOXEL_MAT_DEFAULT } from './VoxelPotatoShader.js';

export interface VoxModelVoxel {
  x: number;
  y: number;
  z: number;
  colorIndex: number;
}

export interface ParsedVoxModel {
  sizeX: number;
  sizeY: number;
  sizeZ: number;
  voxels: VoxModelVoxel[];
  /** 256-entry RGBA palette (0xRRGGBB hex colors; index 1..255 are active MagicaVoxel indices). */
  palette: Uint32Array;
  /** Flat dense grid `(sizeX * sizeY * sizeZ)` indexed as `y * (sizeX * sizeZ) + z * sizeX + x` (Y-up!). */
  grid: Uint8Array;
}

// Standard MagicaVoxel default palette fallback (subset procedurally completed to 256 entries)
function createDefaultVoxPalette(): Uint32Array {
  const pal = new Uint32Array(256);
  const seedColors = [
    0x000000, 0xffffff, 0xffcc99, 0xff9966, 0xff6633, 0xff3300, 0xcc0000, 0x990000,
    0x66ccff, 0x3399ff, 0x0066cc, 0x003399, 0x66ff66, 0x33cc33, 0x009933, 0x006600,
    0xffff66, 0xffcc00, 0xcc9900, 0x996600, 0xcc99ff, 0x9966cc, 0x663399, 0xcccccc,
    0x999999, 0x666666, 0x333333, 0x1a1a1a,
  ];
  for (let i = 0; i < 256; i++) {
    if (i < seedColors.length) {
      pal[i] = seedColors[i];
    } else {
      const r = ((i * 53) & 0xff);
      const g = ((i * 97 + 40) & 0xff);
      const b = ((i * 193 + 80) & 0xff);
      pal[i] = (r << 16) | (g << 8) | b;
    }
  }
  return pal;
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

/**
 * Zero-dependency MagicaVoxel `.vox` binary parser for @voxl.
 * Parses `VOX ` v150+ files (`MAIN`, `SIZE`, `XYZI`, `RGBA`), automatically converts
 * MagicaVoxel's Z-up coordinate system to @voxl's Y-up `(x, y=z_vox, z=y_vox)` convention,
 * and packs a dense `Uint8Array` grid ready for meshing or destructible entity spawning.
 */
export function parseVoxFile(input: ArrayBuffer | Uint8Array): ParsedVoxModel {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 20) {
    throw new Error('parseVoxFile: file too short to be a valid .vox model.');
  }
  if (readFourCC(bytes, 0) !== 'VOX ') {
    throw new Error('parseVoxFile: invalid VOX magic header.');
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8; // Skip 'VOX ' + version uint32

  let voxSizeX = 0;
  let voxSizeY = 0;
  let voxSizeZ = 0;
  const voxels: VoxModelVoxel[] = [];
  const palette = createDefaultVoxPalette();

  const parseChunks = (start: number, end: number) => {
    let cur = start;
    while (cur + 12 <= end) {
      const id = readFourCC(bytes, cur);
      const contentBytes = dv.getInt32(cur + 4, true);
      const childrenBytes = dv.getInt32(cur + 8, true);
      const contentStart = cur + 12;
      const childrenStart = contentStart + contentBytes;
      const chunkEnd = Math.min(end, childrenStart + childrenBytes);

      if (id === 'SIZE' && contentBytes >= 12) {
        voxSizeX = dv.getInt32(contentStart, true);
        voxSizeY = dv.getInt32(contentStart + 4, true);
        voxSizeZ = dv.getInt32(contentStart + 8, true);
      } else if (id === 'XYZI' && contentBytes >= 4) {
        const numVoxels = dv.getInt32(contentStart, true);
        let p = contentStart + 4;
        for (let i = 0; i < numVoxels && p + 4 <= childrenStart; i++) {
          const vx = bytes[p];
          const vyVox = bytes[p + 1];
          const vzVox = bytes[p + 2];
          const colorIndex = bytes[p + 3];
          p += 4;
          // Convert MagicaVoxel Z-up to engine Y-up: (x, y = vz, z = sizeY - 1 - vy)
          const engineY = vzVox;
          const engineZ = voxSizeY > 0 ? voxSizeY - 1 - vyVox : vyVox;
          voxels.push({ x: vx, y: engineY, z: engineZ, colorIndex });
        }
      } else if (id === 'RGBA' && contentBytes >= 1024) {
        // MagicaVoxel RGBA stores palette index 1..255 in slots 0..254
        for (let i = 0; i < 255; i++) {
          const p = contentStart + i * 4;
          const r = bytes[p];
          const g = bytes[p + 1];
          const b = bytes[p + 2];
          palette[i + 1] = (r << 16) | (g << 8) | b;
        }
      }

      if (childrenBytes > 0) {
        parseChunks(childrenStart, chunkEnd);
      }
      cur = chunkEnd;
    }
  };

  parseChunks(offset, bytes.byteLength);

  // Engine Y-up dimensions: X = voxSizeX, Y = voxSizeZ (height), Z = voxSizeY (depth)
  const sizeX = Math.max(1, voxSizeX);
  const sizeY = Math.max(1, voxSizeZ);
  const sizeZ = Math.max(1, voxSizeY);
  const grid = new Uint8Array(sizeX * sizeY * sizeZ);
  const strideY = sizeX * sizeZ;

  for (let i = 0; i < voxels.length; i++) {
    const v = voxels[i];
    if (v.x >= 0 && v.x < sizeX && v.y >= 0 && v.y < sizeY && v.z >= 0 && v.z < sizeZ) {
      grid[v.y * strideY + v.z * sizeX + v.x] = v.colorIndex;
    }
  }

  return { sizeX, sizeY, sizeZ, voxels, palette, grid };
}

/**
 * Converts a parsed MagicaVoxel `.vox` model directly into a face-culled, AO-baked @voxl `BufferGeometry`.
 */
export function buildVoxMeshGeometry(
  model: ParsedVoxModel,
  options?: { voxelSize?: number; bakeAO?: boolean },
): BufferGeometry {
  const palette: Record<number, VoxelMesherPaletteEntry> = {};
  for (let i = 1; i < 256; i++) {
    palette[i] = {
      color: model.palette[i],
      shaderMatId: VOXEL_MAT_DEFAULT,
    };
  }
  const strideY = model.sizeX * model.sizeZ;
  return buildVoxelChunkGeometry({
    getVoxel: (x, y, z) => {
      if (x < 0 || x >= model.sizeX || y < 0 || y >= model.sizeY || z < 0 || z >= model.sizeZ) {
        return 0;
      }
      return model.grid[y * strideY + z * model.sizeX + x];
    },
    originX: 0,
    originY: 0,
    originZ: 0,
    sizeX: model.sizeX,
    sizeY: model.sizeY,
    sizeZ: model.sizeZ,
    voxelSize: options?.voxelSize ?? 0.05,
    bakeAO: options?.bakeAO ?? true,
    encodeColorInVertices: true,
    palette,
  });
}
