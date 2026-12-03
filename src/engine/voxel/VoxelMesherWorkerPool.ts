import type { BufferGeometry } from '../core/BufferGeometry.js';
import { perfProfiler } from '../perf/PerfProfiler.js';
import {
  buildVoxelChunkMeshData,
  createGeometryFromRawVoxelMesh,
  type RawVoxelChunkMeshData,
  type VoxelMesherPaletteEntry,
} from './VoxelMesher.js';

export interface VoxelMesherWorkerPoolOptions {
  /** Number of background workers. Defaults to 1..2 (tuned for dual-core Pentium / iGPU targets). */
  workerCount?: number;
  /** Disable Web Workers and run on the local synchronous fallback path (useful for tests). */
  forceSyncFallback?: boolean;
}

export interface WorkerMeshChunkRequest {
  /** Optional chunk key used to automatically supersede/drop stale in-flight rebuilds for the same chunk. */
  chunkKey?: string;
  /**
   * 1-voxel-padded `Uint8Array` of dimensions `(dimX + 2) * (dimY + 2) * (dimZ + 2)`
   * laid out as `idx = (lx + 1) + padX * ((lz + 1) + padZ * (ly + 1))`.
   * If `transferPadded` is true (default), its backing `ArrayBuffer` is transferred zero-copy
   * when it is not a `SharedArrayBuffer` or a view into a larger slab.
   */
  paddedVoxels: Uint8Array;
  sizeX: number;
  sizeY: number;
  sizeZ: number;
  voxelSize?: number;
  step?: number;
  lodLevel?: number;
  bakeAO?: boolean;
  palette: Record<number, VoxelMesherPaletteEntry>;
  transparentPass?: boolean;
  encodeColorInVertices?: boolean;
  /** Transfer `paddedVoxels.buffer` zero-copy to the worker when safe (default: true). */
  transferPadded?: boolean;
}

interface PendingJob {
  id: number;
  chunkKey?: string;
  version: number;
  submittedAt: number;
  resolve: (geo: BufferGeometry | null) => void;
  reject: (err: unknown) => void;
}

interface WorkerSlot {
  worker: Worker;
  busy: boolean;
  activeJob: PendingJob | null;
}

// Self-contained zero-dependency Web Worker script running the exact same
// 1-voxel-padded direct Uint8Array + reusable scratch-buffer meshing kernel.
const MESHER_WORKER_SOURCE = `
'use strict';
const RAW_FACE_DEFS = [
  { dir: [0, 1, 0], shade: 1.0, corners: [[0,1,1],[1,1,1],[1,1,0],[0,1,0]], uvs: [[0,0],[1,0],[1,1],[0,1]], aoAxes: [[1,0,0],[0,0,1]] },
  { dir: [0,-1, 0], shade: 0.62, corners: [[0,0,0],[1,0,0],[1,0,1],[0,0,1]], uvs: [[0,0],[1,0],[1,1],[0,1]], aoAxes: [[1,0,0],[0,0,1]] },
  { dir: [1, 0, 0], shade: 0.86, corners: [[1,0,1],[1,0,0],[1,1,0],[1,1,1]], uvs: [[0,0],[1,0],[1,1],[0,1]], aoAxes: [[0,1,0],[0,0,1]] },
  { dir: [-1,0, 0], shade: 0.78, corners: [[0,0,0],[0,0,1],[0,1,1],[0,1,0]], uvs: [[0,0],[1,0],[1,1],[0,1]], aoAxes: [[0,1,0],[0,0,1]] },
  { dir: [0, 0, 1], shade: 0.92, corners: [[0,0,1],[1,0,1],[1,1,1],[0,1,1]], uvs: [[0,0],[1,0],[1,1],[0,1]], aoAxes: [[1,0,0],[0,1,0]] },
  { dir: [0, 0,-1], shade: 0.72, corners: [[1,0,0],[0,0,0],[0,1,0],[1,1,0]], uvs: [[0,0],[1,0],[1,1],[0,1]], aoAxes: [[1,0,0],[0,1,0]] },
];

const FACE_DEFS = RAW_FACE_DEFS.map((raw) => {
  const [dx, dy, dz] = raw.dir;
  const [ax1, ax2] = raw.aoAxes;
  const ao1x = [], ao1y = [], ao1z = [], ao2x = [], ao2y = [], ao2z = [];
  for (let c = 0; c < 4; c++) {
    const [cx, cy, cz] = raw.corners[c];
    const s1 = ax1[0] !== 0 ? (cx > 0 ? 1 : -1) : ax1[1] !== 0 ? (cy > 0 ? 1 : -1) : (cz > 0 ? 1 : -1);
    const s2 = ax2[0] !== 0 ? (cx > 0 ? 1 : -1) : ax2[1] !== 0 ? (cy > 0 ? 1 : -1) : (cz > 0 ? 1 : -1);
    ao1x.push(ax1[0] * s1); ao1y.push(ax1[1] * s1); ao1z.push(ax1[2] * s1);
    ao2x.push(ax2[0] * s2); ao2y.push(ax2[1] * s2); ao2z.push(ax2[2] * s2);
  }
  return {
    dx, dy, dz, shade: raw.shade,
    cx: raw.corners.map((k) => k[0]),
    cy: raw.corners.map((k) => k[1]),
    cz: raw.corners.map((k) => k[2]),
    u: raw.uvs.map((k) => k[0]),
    v: raw.uvs.map((k) => k[1]),
    ao1x, ao1y, ao1z, ao2x, ao2y, ao2z,
  };
});

let vertCap = 16384;
let idxCap = 24576;
let sPos = new Float32Array(vertCap * 3);
let sNorm = new Float32Array(vertCap * 3);
let sCol = new Float32Array(vertCap * 3);
let sUv = new Float32Array(vertCap * 2);
let sMat = new Int8Array(vertCap);
let sLod = new Int8Array(vertCap);
let sIdx = new Uint32Array(idxCap);
const cornerAOs = new Float32Array(4);
const faceNeighborOff = new Int32Array(6);
const faceAoOff1 = new Int32Array(24);
const faceAoOff2 = new Int32Array(24);

const lutTrans = new Uint8Array(256);
const lutOpaque = new Uint8Array(256);
const lutShaderMat = new Int8Array(256);
const lutEmissive = new Float32Array(256);
const lutBaseR = new Float32Array(256), lutBaseG = new Float32Array(256), lutBaseB = new Float32Array(256);
const lutTopR = new Float32Array(256), lutTopG = new Float32Array(256), lutTopB = new Float32Array(256);
const lutBotR = new Float32Array(256), lutBotG = new Float32Array(256), lutBotB = new Float32Array(256);

function srgbToLinear(c) {
  return c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4);
}
function hexToRgb(hex, out, idx) {
  const h = Math.floor(hex);
  out[0][idx] = srgbToLinear(((h >> 16) & 255) / 255);
  out[1][idx] = srgbToLinear(((h >> 8) & 255) / 255);
  out[2][idx] = srgbToLinear((h & 255) / 255);
}

function ensureCap(nv, ni) {
  if (nv > vertCap) {
    while (vertCap < nv) vertCap *= 2;
    const np = new Float32Array(vertCap * 3); np.set(sPos); sPos = np;
    const nn = new Float32Array(vertCap * 3); nn.set(sNorm); sNorm = nn;
    const nc = new Float32Array(vertCap * 3); nc.set(sCol); sCol = nc;
    const nu = new Float32Array(vertCap * 2); nu.set(sUv); sUv = nu;
    const nm = new Int8Array(vertCap); nm.set(sMat); sMat = nm;
    const nl = new Int8Array(vertCap); nl.set(sLod); sLod = nl;
  }
  if (ni > idxCap) {
    while (idxCap < ni) idxCap *= 2;
    const nx = new Uint32Array(idxCap); nx.set(sIdx); sIdx = nx;
  }
}

self.onmessage = function (ev) {
  const req = ev.data;
  const padded = new Uint8Array(req.paddedBuffer, req.paddedByteOffset, req.paddedByteLength);
  const s = Math.max(1, Math.floor(req.step || 1));
  const dimX = Math.ceil(req.sizeX / s);
  const dimY = Math.ceil(req.sizeY / s);
  const dimZ = Math.ceil(req.sizeZ / s);
  const padX = dimX + 2;
  const padZ = dimZ + 2;
  const strideZ = padX;
  const strideY = padX * padZ;

  lutTrans.fill(0);
  lutOpaque.fill(1);
  lutOpaque[0] = 0;
  lutShaderMat.fill(0);
  lutEmissive.fill(1.0);
  lutBaseR.fill(1); lutBaseG.fill(1); lutBaseB.fill(1);
  lutTopR.fill(1); lutTopG.fill(1); lutTopB.fill(1);
  lutBotR.fill(1); lutBotG.fill(1); lutBotB.fill(1);

  const pal = req.palette || {};
  const encCol = req.encodeColorInVertices !== false;
  const baseTriple = [lutBaseR, lutBaseG, lutBaseB];
  const topTriple = [lutTopR, lutTopG, lutTopB];
  const botTriple = [lutBotR, lutBotG, lutBotB];
  for (const key in pal) {
    const id = Number(key) & 255;
    if (id === 0) continue;
    const spec = pal[id];
    if (!spec) continue;
    const isT = spec.transparent ? 1 : 0;
    lutTrans[id] = isT;
    lutOpaque[id] = isT ? 0 : 1;
    lutShaderMat[id] = spec.shaderMatId !== undefined ? spec.shaderMatId : (isT ? 6 : 0);
    lutEmissive[id] = spec.emissiveBoost !== undefined ? spec.emissiveBoost : 1.0;
    if (encCol) {
      hexToRgb(spec.color !== undefined ? spec.color : 0xffffff, baseTriple, id);
      if (spec.topColor !== undefined) hexToRgb(spec.topColor, topTriple, id);
      else { lutTopR[id] = lutBaseR[id]; lutTopG[id] = lutBaseG[id]; lutTopB[id] = lutBaseB[id]; }
      if (spec.bottomColor !== undefined) hexToRgb(spec.bottomColor, botTriple, id);
      else { lutBotR[id] = lutBaseR[id]; lutBotG[id] = lutBaseG[id]; lutBotB[id] = lutBaseB[id]; }
    }
  }

  for (let f = 0; f < 6; f++) {
    const fd = FACE_DEFS[f];
    faceNeighborOff[f] = fd.dx + fd.dz * strideZ + fd.dy * strideY;
    const b4 = f * 4;
    for (let c = 0; c < 4; c++) {
      faceAoOff1[b4 + c] = fd.ao1x[c] + fd.ao1z[c] * strideZ + fd.ao1y[c] * strideY;
      faceAoOff2[b4 + c] = fd.ao2x[c] + fd.ao2z[c] * strideZ + fd.ao2y[c] * strideY;
    }
  }

  const targetTrans = req.transparentPass ? 1 : 0;
  const voxelSize = req.voxelSize !== undefined ? req.voxelSize : 1.0;
  const cellScale = voxelSize * s;
  const lodByte = (req.lodLevel || 0) | 0;
  const bakeAO = req.bakeAO !== false;

  let vCount = 0, iCount = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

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
        const isT = lutTrans[mat];
        if (isT !== targetTrans) continue;
        const shaderMatId = lutShaderMat[mat];
        const emissive = lutEmissive[mat];
        const basePx = ix * cellScale;
        const doAO = bakeAO && isT === 0;

        for (let f = 0; f < 6; f++) {
          const nIdx = pIdx + faceNeighborOff[f];
          const nb = padded[nIdx];
          if (nb !== 0) {
            const nT = lutTrans[nb];
            if (isT === 0 && nT === 0) continue;
            if (isT === 1 && nb === mat) continue;
          }
          if (vCount + 4 > vertCap || iCount + 6 > idxCap) ensureCap(vCount + 4, iCount + 6);
          const fd = FACE_DEFS[f];
          const fse = fd.shade * emissive;
          let r, g, b;
          if (f === 0) { r = lutTopR[mat]; g = lutTopG[mat]; b = lutTopB[mat]; }
          else if (f === 1) { r = lutBotR[mat]; g = lutBotG[mat]; b = lutBotB[mat]; }
          else { r = lutBaseR[mat]; g = lutBaseG[mat]; b = lutBaseB[mat]; }

          const baseV = vCount;
          const aoBase = f * 4;
          for (let c = 0; c < 4; c++) {
            const vx = basePx + fd.cx[c] * cellScale;
            const vy = basePy + fd.cy[c] * cellScale;
            const vz = basePz + fd.cz[c] * cellScale;
            if (vx < minX) minX = vx; if (vy < minY) minY = vy; if (vz < minZ) minZ = vz;
            if (vx > maxX) maxX = vx; if (vy > maxY) maxY = vy; if (vz > maxZ) maxZ = vz;
            const v3 = vCount * 3, v2 = vCount * 2;
            sPos[v3] = vx; sPos[v3 + 1] = vy; sPos[v3 + 2] = vz;
            sNorm[v3] = fd.dx; sNorm[v3 + 1] = fd.dy; sNorm[v3 + 2] = fd.dz;
            sUv[v2] = fd.u[c]; sUv[v2 + 1] = fd.v[c];
            sMat[vCount] = shaderMatId;
            sLod[vCount] = lodByte;
            let ao = 1.0;
            if (doAO) {
              const o1 = faceAoOff1[aoBase + c], o2 = faceAoOff2[aoBase + c];
              const occ1 = lutOpaque[padded[nIdx + o1]];
              const occ2 = lutOpaque[padded[nIdx + o2]];
              if (occ1 !== 0 && occ2 !== 0) ao = 0.42;
              else {
                const occ = occ1 + occ2 + lutOpaque[padded[nIdx + o1 + o2]];
                ao = occ === 0 ? 1.0 : occ === 1 ? 0.82 : occ === 2 ? 0.62 : 0.42;
              }
            }
            cornerAOs[c] = ao;
            let sf = fse * ao; if (sf > 1.35) sf = 1.35;
            const cr = r * sf, cg = g * sf, cb = b * sf;
            sCol[v3] = cr > 1 ? 1 : cr; sCol[v3 + 1] = cg > 1 ? 1 : cg; sCol[v3 + 2] = cb > 1 ? 1 : cb;
            vCount++;
          }
          if (cornerAOs[0] + cornerAOs[2] > cornerAOs[1] + cornerAOs[3]) {
            sIdx[iCount] = baseV; sIdx[iCount+1] = baseV+1; sIdx[iCount+2] = baseV+2;
            sIdx[iCount+3] = baseV; sIdx[iCount+4] = baseV+2; sIdx[iCount+5] = baseV+3;
          } else {
            sIdx[iCount] = baseV+1; sIdx[iCount+1] = baseV+2; sIdx[iCount+2] = baseV+3;
            sIdx[iCount+3] = baseV+1; sIdx[iCount+4] = baseV+3; sIdx[iCount+5] = baseV;
          }
          iCount += 6;
        }
      }
    }
  }

  const positions = vCount > 0 ? sPos.slice(0, vCount * 3) : new Float32Array(0);
  const normals = vCount > 0 ? sNorm.slice(0, vCount * 3) : new Float32Array(0);
  const colors = vCount > 0 ? sCol.slice(0, vCount * 3) : new Float32Array(0);
  const uvs = vCount > 0 ? sUv.slice(0, vCount * 2) : new Float32Array(0);
  const voxelMaterial = vCount > 0 ? sMat.slice(0, vCount) : new Int8Array(0);
  const lodLevel = vCount > 0 ? sLod.slice(0, vCount) : new Int8Array(0);
  const indices = iCount > 0 ? sIdx.slice(0, iCount) : new Uint32Array(0);

  self.postMessage({
    id: req.id,
    positions: positions.buffer,
    normals: normals.buffer,
    colors: colors.buffer,
    uvs: uvs.buffer,
    voxelMaterial: voxelMaterial.buffer,
    lodLevel: lodLevel.buffer,
    indices: indices.buffer,
    vertexCount: vCount,
    indexCount: iCount,
    minX: vCount > 0 ? minX : 0,
    minY: vCount > 0 ? minY : 0,
    minZ: vCount > 0 ? minZ : 0,
    maxX: vCount > 0 ? maxX : 0,
    maxY: vCount > 0 ? maxY : 0,
    maxZ: vCount > 0 ? maxZ : 0,
  }, [
    positions.buffer,
    normals.buffer,
    colors.buffer,
    uvs.buffer,
    voxelMaterial.buffer,
    lodLevel.buffer,
    indices.buffer,
  ]);
};
`;

/**
 * Web Worker meshing pool for offloading chunk remeshing off `requestAnimationFrame`.
 *
 * - Transfers 1-voxel-padded `Uint8Array` slices zero-copy (or reads `SharedArrayBuffer`s)
 *   and receives transferable vertex/index `ArrayBuffer`s back.
 * - Caps default worker count to `1..2` to avoid thrashing dual-core Pentium CPUs.
 * - Automatically supersedes stale in-flight jobs for the same `chunkKey`.
 * - Falls back seamlessly to `buildVoxelChunkMeshData()` when `Worker`/`Blob` are unavailable.
 */
export class VoxelMesherWorkerPool {
  readonly isWorkerActive: boolean;
  readonly workerCount: number;

  private _slots: WorkerSlot[] = [];
  private _queue: Array<{ job: PendingJob; request: WorkerMeshChunkRequest }> = [];
  private _blobUrl: string | null = null;
  private _nextJobId = 1;
  private _chunkVersions = new Map<string, number>();
  private _disposed = false;

  constructor(options: VoxelMesherWorkerPoolOptions = {}) {
    const hwCores =
      typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
        ? navigator.hardwareConcurrency
        : 2;
    const requestedCount = options.workerCount ?? Math.max(1, Math.min(2, hwCores - 1));
    this.workerCount = Math.max(1, Math.min(8, Math.floor(requestedCount)));

    const canSpawnWorkers =
      !options.forceSyncFallback &&
      typeof Worker !== 'undefined' &&
      typeof Blob !== 'undefined' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function';

    if (canSpawnWorkers) {
      try {
        const blob = new Blob([MESHER_WORKER_SOURCE], { type: 'application/javascript' });
        this._blobUrl = URL.createObjectURL(blob);
        for (let i = 0; i < this.workerCount; i++) {
          const worker = new Worker(this._blobUrl);
          const slot: WorkerSlot = { worker, busy: false, activeJob: null };
          worker.onmessage = (ev: MessageEvent) => this._handleWorkerMessage(slot, ev.data);
          worker.onerror = (err: ErrorEvent) => this._handleWorkerError(slot, err);
          this._slots.push(slot);
        }
        this.isWorkerActive = this._slots.length > 0;
      } catch {
        this._cleanupWorkers();
        this.isWorkerActive = false;
      }
    } else {
      this.isWorkerActive = false;
    }
  }

  get pendingCount(): number {
    let active = 0;
    for (let i = 0; i < this._slots.length; i++) {
      if (this._slots[i].busy) active++;
    }
    return this._queue.length + active;
  }

  /**
   * Queues a padded voxel chunk for off-thread meshing.
   * Resolves to `null` if a newer job for the same `chunkKey` superseded this request or if disposed.
   */
  meshChunk(request: WorkerMeshChunkRequest): Promise<BufferGeometry | null> {
    if (this._disposed) return Promise.resolve(null);

    const id = this._nextJobId++;
    let version = id;
    if (request.chunkKey !== undefined) {
      version = (this._chunkVersions.get(request.chunkKey) ?? 0) + 1;
      this._chunkVersions.set(request.chunkKey, version);
      // Drop any still-queued older request for the same chunkKey immediately
      for (let i = this._queue.length - 1; i >= 0; i--) {
        const queued = this._queue[i];
        if (queued.job.chunkKey === request.chunkKey) {
          queued.job.resolve(null);
          this._queue.splice(i, 1);
        }
      }
    }

    if (!this.isWorkerActive) {
      const submittedAt = typeof performance !== 'undefined' ? performance.now() : 0;
      return Promise.resolve().then(() => {
        if (this._disposed) return null;
        if (
          request.chunkKey !== undefined &&
          this._chunkVersions.get(request.chunkKey) !== version
        ) {
          return null;
        }
        const raw = buildVoxelChunkMeshData({
          paddedVoxels: request.paddedVoxels,
          originX: 0,
          originY: 0,
          originZ: 0,
          sizeX: request.sizeX,
          sizeY: request.sizeY,
          sizeZ: request.sizeZ,
          voxelSize: request.voxelSize,
          step: request.step,
          lodLevel: request.lodLevel,
          bakeAO: request.bakeAO,
          palette: request.palette,
          transparentPass: request.transparentPass,
          encodeColorInVertices: request.encodeColorInVertices,
        });
        if (typeof performance !== 'undefined') {
          perfProfiler.recordWorkerRoundTrip(performance.now() - submittedAt);
        }
        return createGeometryFromRawVoxelMesh(raw);
      });
    }

    return new Promise<BufferGeometry | null>((resolve, reject) => {
      const job: PendingJob = {
        id,
        chunkKey: request.chunkKey,
        version,
        submittedAt: typeof performance !== 'undefined' ? performance.now() : 0,
        resolve,
        reject,
      };
      this._queue.push({ job, request });
      this._drainQueue();
    });
  }

  private _drainQueue(): void {
    if (this._disposed || this._queue.length === 0) return;

    for (let i = 0; i < this._slots.length && this._queue.length > 0; i++) {
      const slot = this._slots[i];
      if (slot.busy) continue;

      const next = this._queue.shift()!;
      const { job, request } = next;

      // Skip if superseded while waiting in queue
      if (
        job.chunkKey !== undefined &&
        this._chunkVersions.get(job.chunkKey) !== job.version
      ) {
        job.resolve(null);
        i--;
        continue;
      }

      slot.busy = true;
      slot.activeJob = job;

      const src = request.paddedVoxels;
      const isShared =
        typeof SharedArrayBuffer !== 'undefined' && src.buffer instanceof SharedArrayBuffer;
      const canTransfer =
        request.transferPadded !== false &&
        !isShared &&
        src.byteOffset === 0 &&
        src.byteLength === src.buffer.byteLength;

      const sendBuf = canTransfer || isShared ? src.buffer : src.slice().buffer;
      const sendOffset = canTransfer || isShared ? src.byteOffset : 0;
      const sendLen = src.byteLength;

      const payload = {
        id: job.id,
        paddedBuffer: sendBuf,
        paddedByteOffset: sendOffset,
        paddedByteLength: sendLen,
        sizeX: request.sizeX,
        sizeY: request.sizeY,
        sizeZ: request.sizeZ,
        voxelSize: request.voxelSize ?? 1.0,
        step: request.step ?? 1,
        lodLevel: request.lodLevel ?? 0,
        bakeAO: request.bakeAO ?? true,
        palette: request.palette,
        transparentPass: request.transparentPass ?? false,
        encodeColorInVertices: request.encodeColorInVertices ?? true,
      };

      const msgStart = typeof performance !== 'undefined' ? performance.now() : 0;
      if (isShared) {
        slot.worker.postMessage(payload);
      } else {
        slot.worker.postMessage(payload, [sendBuf]);
      }
      if (typeof performance !== 'undefined') {
        perfProfiler.recordWorkerMessage(performance.now() - msgStart);
      }
    }
  }

  private _handleWorkerMessage(
    slot: WorkerSlot,
    data: {
      id: number;
      positions: ArrayBuffer;
      normals: ArrayBuffer;
      colors: ArrayBuffer;
      uvs: ArrayBuffer;
      voxelMaterial: ArrayBuffer;
      lodLevel: ArrayBuffer;
      indices: ArrayBuffer;
      vertexCount: number;
      indexCount: number;
      minX: number;
      minY: number;
      minZ: number;
      maxX: number;
      maxY: number;
      maxZ: number;
    },
  ): void {
    const job = slot.activeJob;
    slot.busy = false;
    slot.activeJob = null;

    if (job) {
      if (typeof performance !== 'undefined') {
        perfProfiler.recordWorkerRoundTrip(performance.now() - job.submittedAt);
      }
      const isStale =
        this._disposed ||
        (job.chunkKey !== undefined && this._chunkVersions.get(job.chunkKey) !== job.version);

      if (isStale) {
        job.resolve(null);
      } else {
        const raw: RawVoxelChunkMeshData = {
          positions: new Float32Array(data.positions),
          normals: new Float32Array(data.normals),
          colors: new Float32Array(data.colors),
          uvs: new Float32Array(data.uvs),
          voxelMaterial: new Int8Array(data.voxelMaterial),
          lodLevel: new Int8Array(data.lodLevel),
          indices: new Uint32Array(data.indices),
          vertexCount: data.vertexCount,
          indexCount: data.indexCount,
          minX: data.minX,
          minY: data.minY,
          minZ: data.minZ,
          maxX: data.maxX,
          maxY: data.maxY,
          maxZ: data.maxZ,
        };
        job.resolve(createGeometryFromRawVoxelMesh(raw));
      }
    }

    this._drainQueue();
  }

  private _handleWorkerError(slot: WorkerSlot, err: ErrorEvent): void {
    const job = slot.activeJob;
    slot.busy = false;
    slot.activeJob = null;
    if (job) {
      job.reject(new Error(err.message || 'VoxelMesherWorkerPool worker error'));
    }
    this._drainQueue();
  }

  private _cleanupWorkers(): void {
    for (let i = 0; i < this._slots.length; i++) {
      this._slots[i].worker.terminate();
    }
    this._slots.length = 0;
    if (this._blobUrl !== null && typeof URL !== 'undefined') {
      URL.revokeObjectURL(this._blobUrl);
      this._blobUrl = null;
    }
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    for (let i = 0; i < this._queue.length; i++) {
      this._queue[i].job.resolve(null);
    }
    this._queue.length = 0;
    for (let i = 0; i < this._slots.length; i++) {
      const job = this._slots[i].activeJob;
      if (job) job.resolve(null);
      this._slots[i].activeJob = null;
    }
    this._chunkVersions.clear();
    this._cleanupWorkers();
  }
}
