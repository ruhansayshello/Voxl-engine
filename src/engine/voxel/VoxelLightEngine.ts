import type { VoxelBlockRegistry } from './VoxelBlockRegistry.js';

export interface VoxelLightEngineOptions {
  sizeX: number;
  sizeY: number;
  sizeZ: number;
  /** Ambient daylight sky level (0..15, default 15). */
  skyLightLevel?: number;
  /** Optional VoxelBlockRegistry used to query opacity and block light emission. */
  registry?: VoxelBlockRegistry;
  /** Custom opacity check if no registry is provided. */
  isOpaque?: (blockId: number) => boolean;
  /** Custom light emission (0..15) if no registry is provided. */
  getEmission?: (blockId: number) => number;
}

const DX = [1, -1, 0, 0, 0, 0];
const DY = [0, 0, 1, -1, 0, 0];
const DZ = [0, 0, 0, 0, 1, -1];

/**
 * Nibble-packed BFS Voxel Lighting Engine for @voxl.
 * Stores Sky Light (high 4 bits, 0..15) and Emissive Block Light (low 4 bits, 0..15)
 * in a single compact `Uint8Array` per volume, using pre-allocated ring queues for zero GC.
 */
export class VoxelLightEngine {
  readonly sizeX: number;
  readonly sizeY: number;
  readonly sizeZ: number;
  readonly strideZ: number;
  readonly strideY: number;
  readonly totalVoxels: number;
  readonly skyLightLevel: number;

  /** High nibble = sky light (0..15), Low nibble = block light (0..15). */
  readonly lightMap: Uint8Array;

  private readonly _isOpaque: (blockId: number) => boolean;
  private readonly _getEmission: (blockId: number) => number;

  // Pre-allocated BFS queue buffers (stores packed linear indices)
  private _queue: Int32Array;
  private _removeQueue: Int32Array;
  private _removeVal: Uint8Array;

  constructor(options: VoxelLightEngineOptions) {
    this.sizeX = Math.max(1, Math.floor(options.sizeX));
    this.sizeY = Math.max(1, Math.floor(options.sizeY));
    this.sizeZ = Math.max(1, Math.floor(options.sizeZ));
    this.strideZ = this.sizeX;
    this.strideY = this.sizeX * this.sizeZ;
    this.totalVoxels = this.sizeX * this.sizeY * this.sizeZ;
    this.skyLightLevel = Math.max(0, Math.min(15, Math.floor(options.skyLightLevel ?? 15)));

    this.lightMap = new Uint8Array(this.totalVoxels);
    this._queue = new Int32Array(Math.max(4096, this.totalVoxels));
    this._removeQueue = new Int32Array(Math.max(1024, Math.ceil(this.totalVoxels * 0.25)));
    this._removeVal = new Uint8Array(this._removeQueue.length);

    if (options.registry) {
      const reg = options.registry;
      this._isOpaque = (id) => reg.isOpaque(id);
      this._getEmission = (id) => reg.getLightEmission(id);
    } else {
      this._isOpaque = options.isOpaque ?? ((id) => id !== 0);
      this._getEmission = options.getEmission ?? (() => 0);
    }
  }

  private index(x: number, y: number, z: number): number {
    return y * this.strideY + z * this.strideZ + x;
  }

  inBounds(x: number, y: number, z: number): boolean {
    return x >= 0 && x < this.sizeX && y >= 0 && y < this.sizeY && z >= 0 && z < this.sizeZ;
  }

  getSkyLight(x: number, y: number, z: number): number {
    if (!this.inBounds(x, y, z)) return y >= this.sizeY ? this.skyLightLevel : 0;
    return (this.lightMap[this.index(x, y, z)] >>> 4) & 0x0f;
  }

  getBlockLight(x: number, y: number, z: number): number {
    if (!this.inBounds(x, y, z)) return 0;
    return this.lightMap[this.index(x, y, z)] & 0x0f;
  }

  setSkyLight(x: number, y: number, z: number, level: number): void {
    if (!this.inBounds(x, y, z)) return;
    const idx = this.index(x, y, z);
    this.lightMap[idx] = (this.lightMap[idx] & 0x0f) | ((level & 0x0f) << 4);
  }

  setBlockLight(x: number, y: number, z: number, level: number): void {
    if (!this.inBounds(x, y, z)) return;
    const idx = this.index(x, y, z);
    this.lightMap[idx] = (this.lightMap[idx] & 0xf0) | (level & 0x0f);
  }

  /**
   * Computes full sunlight sky-column propagation + BFS horizontal sky spread +
   * BFS emissive block-light propagation over a chunk voxel array (`idx = y*strideY + z*strideZ + x`)
   * or sampler callback.
   */
  computeLighting(getVoxel: (x: number, y: number, z: number) => number): void {
    this.lightMap.fill(0);
    const sx = this.sizeX;
    const sy = this.sizeY;
    const sz = this.sizeZ;
    const strideZ = this.strideZ;
    const strideY = this.strideY;
    const skyMax = this.skyLightLevel;

    // 1. Seed direct vertical sky columns (top-down until first opaque voxel) & collect emissive blocks
    let skyHead = 0;
    let skyTail = 0;

    // Reuse _removeQueue temporarily to collect emissive block indices before BFS pass 2
    let emitCount = 0;
    const emitCoords = this._removeQueue;
    const emitLevels = this._removeVal;

    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        let litBySky = true;
        for (let y = sy - 1; y >= 0; y--) {
          const id = getVoxel(x, y, z);
          const idx = y * strideY + z * strideZ + x;
          const opaque = this._isOpaque(id);
          const emit = this._getEmission(id);

          if (opaque) {
            litBySky = false;
          } else if (litBySky) {
            this.lightMap[idx] = (this.lightMap[idx] & 0x0f) | (skyMax << 4);
            if (skyTail < this._queue.length) {
              this._queue[skyTail++] = idx;
            }
          }

          if (emit > 0) {
            this.lightMap[idx] = (this.lightMap[idx] & 0xf0) | (emit & 0x0f);
            if (emitCount >= emitCoords.length) {
              const nextCap = emitCoords.length * 2;
              const nc = new Int32Array(nextCap);
              nc.set(emitCoords);
              const nl = new Uint8Array(nextCap);
              nl.set(emitLevels);
              this._removeQueue = nc;
              this._removeVal = nl;
            }
            this._removeQueue[emitCount] = idx;
            this._removeVal[emitCount] = emit;
            emitCount++;
          }
        }
      }
    }

    // 2. BFS Sky Light propagation into caves & under overhangs
    while (skyHead < skyTail) {
      const idx = this._queue[skyHead++];
      const curSky = (this.lightMap[idx] >>> 4) & 0x0f;
      if (curSky <= 1) continue;

      const y = Math.floor(idx / strideY);
      const rem = idx - y * strideY;
      const z = Math.floor(rem / strideZ);
      const x = rem - z * strideZ;

      for (let d = 0; d < 6; d++) {
        const nx = x + DX[d];
        const ny = y + DY[d];
        const nz = z + DZ[d];
        if (nx < 0 || nx >= sx || ny < 0 || ny >= sy || nz < 0 || nz >= sz) continue;

        const nIdx = ny * strideY + nz * strideZ + nx;
        if (this._isOpaque(getVoxel(nx, ny, nz))) continue;

        // Sunlight going straight down at full level stays at skyMax, otherwise attenuates by 1
        const nextSky = d === 3 && curSky === skyMax ? skyMax : curSky - 1;
        const prevSky = (this.lightMap[nIdx] >>> 4) & 0x0f;
        if (nextSky > prevSky) {
          this.lightMap[nIdx] = (this.lightMap[nIdx] & 0x0f) | (nextSky << 4);
          if (skyTail < this._queue.length) {
            this._queue[skyTail++] = nIdx;
          }
        }
      }
    }

    // 3. BFS Emissive Block Light propagation (torches, lanterns, lava)
    let blkHead = 0;
    let blkTail = 0;
    for (let i = 0; i < emitCount; i++) {
      if (blkTail < this._queue.length) {
        this._queue[blkTail++] = this._removeQueue[i];
      }
    }

    while (blkHead < blkTail) {
      const idx = this._queue[blkHead++];
      const curBlk = this.lightMap[idx] & 0x0f;
      if (curBlk <= 1) continue;

      const y = Math.floor(idx / strideY);
      const rem = idx - y * strideY;
      const z = Math.floor(rem / strideZ);
      const x = rem - z * strideZ;

      const nextBlk = curBlk - 1;
      for (let d = 0; d < 6; d++) {
        const nx = x + DX[d];
        const ny = y + DY[d];
        const nz = z + DZ[d];
        if (nx < 0 || nx >= sx || ny < 0 || ny >= sy || nz < 0 || nz >= sz) continue;

        const nIdx = ny * strideY + nz * strideZ + nx;
        if (this._isOpaque(getVoxel(nx, ny, nz))) continue;

        const prevBlk = this.lightMap[nIdx] & 0x0f;
        if (nextBlk > prevBlk) {
          this.lightMap[nIdx] = (this.lightMap[nIdx] & 0xf0) | nextBlk;
          if (blkTail < this._queue.length) {
            this._queue[blkTail++] = nIdx;
          }
        }
      }
    }
  }

  /** Incrementally floods a newly placed emissive block light source (e.g. lantern/torch). */
  addBlockLight(
    x: number,
    y: number,
    z: number,
    level: number,
    getVoxel: (vx: number, vy: number, vz: number) => number,
  ): void {
    if (!this.inBounds(x, y, z)) return;
    const clamped = Math.max(0, Math.min(15, Math.floor(level)));
    const startIdx = this.index(x, y, z);
    if ((this.lightMap[startIdx] & 0x0f) >= clamped) return;

    this.lightMap[startIdx] = (this.lightMap[startIdx] & 0xf0) | clamped;
    let head = 0;
    let tail = 0;
    this._queue[tail++] = startIdx;

    while (head < tail) {
      const idx = this._queue[head++];
      const cur = this.lightMap[idx] & 0x0f;
      if (cur <= 1) continue;
      const cy = Math.floor(idx / this.strideY);
      const rem = idx - cy * this.strideY;
      const cz = Math.floor(rem / this.strideZ);
      const cx = rem - cz * this.strideZ;

      const next = cur - 1;
      for (let d = 0; d < 6; d++) {
        const nx = cx + DX[d];
        const ny = cy + DY[d];
        const nz = cz + DZ[d];
        if (!this.inBounds(nx, ny, nz)) continue;
        if (this._isOpaque(getVoxel(nx, ny, nz))) continue;
        const nIdx = this.index(nx, ny, nz);
        if (next > (this.lightMap[nIdx] & 0x0f)) {
          this.lightMap[nIdx] = (this.lightMap[nIdx] & 0xf0) | next;
          if (tail < this._queue.length) this._queue[tail++] = nIdx;
        }
      }
    }
  }

  /** Incrementally removes an emissive block light source and re-floods neighboring emitters. */
  removeBlockLight(
    x: number,
    y: number,
    z: number,
    getVoxel: (vx: number, vy: number, vz: number) => number,
  ): void {
    if (!this.inBounds(x, y, z)) return;
    const startIdx = this.index(x, y, z);
    const oldVal = this.lightMap[startIdx] & 0x0f;
    if (oldVal === 0) return;

    this.lightMap[startIdx] = this.lightMap[startIdx] & 0xf0;
    let remHead = 0;
    let remTail = 0;
    let floodTail = 0;

    this._removeQueue[remTail] = startIdx;
    this._removeVal[remTail] = oldVal;
    remTail++;

    while (remHead < remTail) {
      const idx = this._removeQueue[remHead];
      const prevLevel = this._removeVal[remHead];
      remHead++;

      const cy = Math.floor(idx / this.strideY);
      const rem = idx - cy * this.strideY;
      const cz = Math.floor(rem / this.strideZ);
      const cx = rem - cz * this.strideZ;

      for (let d = 0; d < 6; d++) {
        const nx = cx + DX[d];
        const ny = cy + DY[d];
        const nz = cz + DZ[d];
        if (!this.inBounds(nx, ny, nz)) continue;
        const nIdx = this.index(nx, ny, nz);
        const nVal = this.lightMap[nIdx] & 0x0f;
        if (nVal !== 0 && nVal < prevLevel) {
          this.lightMap[nIdx] = this.lightMap[nIdx] & 0xf0;
          if (remTail < this._removeQueue.length) {
            this._removeQueue[remTail] = nIdx;
            this._removeVal[remTail] = nVal;
            remTail++;
          }
        } else if (nVal >= prevLevel) {
          if (floodTail < this._queue.length) {
            this._queue[floodTail++] = nIdx;
          }
        }
      }
    }

    // Re-propagate surviving border light sources back into cleared region
    let floodHead = 0;
    while (floodHead < floodTail) {
      const idx = this._queue[floodHead++];
      const cur = this.lightMap[idx] & 0x0f;
      if (cur <= 1) continue;
      const cy = Math.floor(idx / this.strideY);
      const rem = idx - cy * this.strideY;
      const cz = Math.floor(rem / this.strideZ);
      const cx = rem - cz * this.strideZ;

      const next = cur - 1;
      for (let d = 0; d < 6; d++) {
        const nx = cx + DX[d];
        const ny = cy + DY[d];
        const nz = cz + DZ[d];
        if (!this.inBounds(nx, ny, nz)) continue;
        if (this._isOpaque(getVoxel(nx, ny, nz))) continue;
        const nIdx = this.index(nx, ny, nz);
        if (next > (this.lightMap[nIdx] & 0x0f)) {
          this.lightMap[nIdx] = (this.lightMap[nIdx] & 0xf0) | next;
          if (floodTail < this._queue.length) this._queue[floodTail++] = nIdx;
        }
      }
    }
  }

  /**
   * Returns a gamma-curved combined lighting multiplier in [minAmbient..1.0]
   * blending sky daylight (scaled by `daylightFactor` 0..1) and warm block light.
   */
  getLightFactor(x: number, y: number, z: number, daylightFactor = 1.0, minAmbient = 0.08): number {
    const sky = this.getSkyLight(x, y, z) * Math.max(0, Math.min(1, daylightFactor));
    const blk = this.getBlockLight(x, y, z);
    const combined = Math.max(sky, blk) / 15;
    // Perceptual Minecraft-like light curve
    const curved = Math.pow(combined, 1.45);
    return minAmbient + (1 - minAmbient) * curved;
  }
}
