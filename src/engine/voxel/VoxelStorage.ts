/**
 * Compact Voxel Chunk Compression (RLE + Palette Bit-Packing) & Delta-Only World Persistence for @voxl.
 */

export interface StoredVoxelEdit {
  x: number;
  y: number;
  z: number;
  blockId: number;
}

const RLE_MAGIC = 0x56524c45; // 'VRLE'
const DELTA_MAGIC = 0x56444c54; // 'VDLT'

/**
 * Compresses a flat `Uint8Array` chunk buffer using binary Run-Length Encoding with
 * 1-byte or 2-byte run counts. Typical voxel terrain chunks compress 10x–50x.
 */
export function encodeChunkRLE(voxels: Uint8Array): Uint8Array {
  const n = voxels.length;
  // Worst case: 3 bytes per voxel + 8-byte header
  const out = new Uint8Array(8 + n * 2 + 16);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, RLE_MAGIC, true);
  dv.setUint32(4, n, true);

  let cursor = 8;
  let i = 0;
  while (i < n) {
    const val = voxels[i];
    let run = 1;
    while (i + run < n && voxels[i + run] === val && run < 32767) {
      run++;
    }
    if (run < 128) {
      out[cursor++] = run;
    } else {
      // High bit signals 15-bit big-endian run count (128..32767)
      out[cursor++] = 0x80 | ((run >>> 8) & 0x7f);
      out[cursor++] = run & 0xff;
    }
    out[cursor++] = val;
    i += run;
  }

  return out.slice(0, cursor);
}

/** Decompresses a buffer produced by `encodeChunkRLE` back into a `Uint8Array`. */
export function decodeChunkRLE(encoded: Uint8Array): Uint8Array {
  if (encoded.byteLength < 8) {
    throw new Error('decodeChunkRLE: buffer too short.');
  }
  const dv = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  const magic = dv.getUint32(0, true);
  if (magic !== RLE_MAGIC) {
    throw new Error('decodeChunkRLE: invalid magic header.');
  }
  const length = dv.getUint32(4, true);
  const out = new Uint8Array(length);

  let src = 8;
  let dst = 0;
  while (src < encoded.byteLength && dst < length) {
    const b0 = encoded[src++];
    let run: number;
    if ((b0 & 0x80) === 0) {
      run = b0;
    } else {
      if (src >= encoded.byteLength) break;
      run = ((b0 & 0x7f) << 8) | encoded[src++];
    }
    if (src >= encoded.byteLength) break;
    const val = encoded[src++];
    const end = Math.min(length, dst + run);
    out.fill(val, dst, end);
    dst = end;
  }
  return out;
}

/**
 * Compresses a voxel chunk via local palette indexing + bit-packing (1, 2, 4, or 8 bits per voxel).
 */
export function encodeChunkPalette(voxels: Uint8Array): Uint8Array {
  const n = voxels.length;
  const palette: number[] = [];
  const indexMap = new Int16Array(256).fill(-1);

  for (let i = 0; i < n; i++) {
    const v = voxels[i];
    if (indexMap[v] === -1) {
      indexMap[v] = palette.length;
      palette.push(v);
    }
  }

  const palSize = palette.length;
  const bitsPerVoxel = palSize <= 1 ? 0 : palSize <= 2 ? 1 : palSize <= 4 ? 2 : palSize <= 16 ? 4 : 8;
  const dataBytes = bitsPerVoxel === 0 ? 0 : Math.ceil((n * bitsPerVoxel) / 8);

  // Header: 4B length + 1B bitsPerVoxel + 2B paletteLength + palette bytes + packed data
  const out = new Uint8Array(7 + palSize + dataBytes);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, n, true);
  out[4] = bitsPerVoxel;
  dv.setUint16(5, palSize, true);
  for (let i = 0; i < palSize; i++) out[7 + i] = palette[i];

  const dataOffset = 7 + palSize;
  if (bitsPerVoxel === 8) {
    for (let i = 0; i < n; i++) out[dataOffset + i] = indexMap[voxels[i]];
  } else if (bitsPerVoxel === 4) {
    for (let i = 0; i < n; i += 2) {
      const a = indexMap[voxels[i]] & 0x0f;
      const b = i + 1 < n ? indexMap[voxels[i + 1]] & 0x0f : 0;
      out[dataOffset + (i >>> 1)] = a | (b << 4);
    }
  } else if (bitsPerVoxel === 2) {
    for (let i = 0; i < n; i++) {
      const byteIdx = dataOffset + (i >>> 2);
      const shift = (i & 3) * 2;
      out[byteIdx] |= (indexMap[voxels[i]] & 0x03) << shift;
    }
  } else if (bitsPerVoxel === 1) {
    for (let i = 0; i < n; i++) {
      const byteIdx = dataOffset + (i >>> 3);
      const shift = i & 7;
      out[byteIdx] |= (indexMap[voxels[i]] & 0x01) << shift;
    }
  }

  return out;
}

/** Decodes a palette-bitpacked chunk produced by `encodeChunkPalette`. */
export function decodeChunkPalette(encoded: Uint8Array): Uint8Array {
  if (encoded.byteLength < 7) throw new Error('decodeChunkPalette: buffer too short.');
  const dv = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  const n = dv.getUint32(0, true);
  const bitsPerVoxel = encoded[4];
  const palSize = dv.getUint16(5, true);
  const dataOffset = 7 + palSize;
  const out = new Uint8Array(n);

  if (palSize === 0 || n === 0) return out;
  if (bitsPerVoxel === 0) {
    out.fill(encoded[7]);
    return out;
  }

  if (bitsPerVoxel === 8) {
    for (let i = 0; i < n; i++) out[i] = encoded[7 + encoded[dataOffset + i]];
  } else if (bitsPerVoxel === 4) {
    for (let i = 0; i < n; i++) {
      const byte = encoded[dataOffset + (i >>> 1)];
      const idx = (i & 1) === 0 ? byte & 0x0f : (byte >>> 4) & 0x0f;
      out[i] = encoded[7 + idx];
    }
  } else if (bitsPerVoxel === 2) {
    for (let i = 0; i < n; i++) {
      const byte = encoded[dataOffset + (i >>> 2)];
      const idx = (byte >>> ((i & 3) * 2)) & 0x03;
      out[i] = encoded[7 + idx];
    }
  } else if (bitsPerVoxel === 1) {
    for (let i = 0; i < n; i++) {
      const byte = encoded[dataOffset + (i >>> 3)];
      const idx = (byte >>> (i & 7)) & 0x01;
      out[i] = encoded[7 + idx];
    }
  }

  return out;
}

/** Serializes a delta edit list into compact binary (13 bytes per edit + 8-byte header). */
export function serializeVoxelEdits(edits: readonly StoredVoxelEdit[]): Uint8Array {
  const count = edits.length;
  const buf = new Uint8Array(8 + count * 13);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, DELTA_MAGIC, true);
  dv.setUint32(4, count, true);

  let off = 8;
  for (let i = 0; i < count; i++) {
    const e = edits[i];
    dv.setInt32(off, e.x | 0, true);
    dv.setInt32(off + 4, e.y | 0, true);
    dv.setInt32(off + 8, e.z | 0, true);
    buf[off + 12] = e.blockId & 0xff;
    off += 13;
  }
  return buf;
}

/** Deserializes binary delta edits produced by `serializeVoxelEdits`. */
export function deserializeVoxelEdits(bytes: Uint8Array): StoredVoxelEdit[] {
  if (bytes.byteLength < 8) return [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== DELTA_MAGIC) return [];
  const count = dv.getUint32(4, true);
  const maxAvailable = Math.floor((bytes.byteLength - 8) / 13);
  const safeCount = Math.min(count, maxAvailable);
  const out: StoredVoxelEdit[] = new Array(safeCount);

  let off = 8;
  for (let i = 0; i < safeCount; i++) {
    out[i] = {
      x: dv.getInt32(off, true),
      y: dv.getInt32(off + 4, true),
      z: dv.getInt32(off + 8, true),
      blockId: bytes[off + 12],
    };
    off += 13;
  }
  return out;
}

interface NodeBufferLike {
  from(arrayBuffer: ArrayBufferLike, byteOffset?: number, length?: number): { toString(encoding: 'base64'): string };
  from(data: string, encoding: 'base64'): Uint8Array;
}

function getNodeBuffer(): NodeBufferLike | undefined {
  return (globalThis as unknown as { Buffer?: NodeBufferLike }).Buffer;
}

function bytesToBase64(bytes: Uint8Array): string {
  const nodeBuffer = getNodeBuffer();
  if (nodeBuffer !== undefined) {
    return nodeBuffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const nodeBuffer = getNodeBuffer();
  if (nodeBuffer !== undefined) {
    const buf = nodeBuffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface VoxelStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Delta-Only World Persistence Store for @voxl.
 * Persists only modified voxels per world key/seed in compact binary form—never storing
 * unmodified procedural chunks. Uses browser `localStorage` automatically with an in-memory fallback.
 */
export class VoxelDeltaStore {
  readonly prefix: string;
  private readonly adapter: VoxelStorageAdapter;
  private readonly memoryFallback = new Map<string, string>();

  constructor(options?: { prefix?: string; adapter?: VoxelStorageAdapter }) {
    this.prefix = options?.prefix ?? 'voxl:world:';
    if (options?.adapter) {
      this.adapter = options.adapter;
    } else if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      this.adapter = window.localStorage;
    } else {
      this.adapter = {
        getItem: (k) => this.memoryFallback.get(k) ?? null,
        setItem: (k, v) => {
          this.memoryFallback.set(k, v);
        },
        removeItem: (k) => {
          this.memoryFallback.delete(k);
        },
      };
    }
  }

  saveEdits(worldKey: string, edits: Iterable<StoredVoxelEdit> | Map<string, number>): number {
    const list: StoredVoxelEdit[] = [];
    if (edits instanceof Map) {
      for (const [coordKey, blockId] of edits) {
        const c1 = coordKey.indexOf(',');
        const c2 = coordKey.indexOf(',', c1 + 1);
        if (c1 === -1 || c2 === -1) continue;
        list.push({
          x: Number(coordKey.slice(0, c1)),
          y: Number(coordKey.slice(c1 + 1, c2)),
          z: Number(coordKey.slice(c2 + 1)),
          blockId,
        });
      }
    } else {
      for (const e of edits) list.push(e);
    }

    const storageKey = this.prefix + worldKey;
    if (list.length === 0) {
      this.clearWorld(worldKey);
      return 0;
    }

    try {
      const packed = serializeVoxelEdits(list);
      this.adapter.setItem(storageKey, bytesToBase64(packed));
      return list.length;
    } catch {
      return 0;
    }
  }

  loadEdits(worldKey: string): StoredVoxelEdit[] {
    try {
      const raw = this.adapter.getItem(this.prefix + worldKey);
      if (!raw) return [];
      return deserializeVoxelEdits(base64ToBytes(raw));
    } catch {
      return [];
    }
  }

  clearWorld(worldKey: string): void {
    try {
      this.adapter.removeItem(this.prefix + worldKey);
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
}
