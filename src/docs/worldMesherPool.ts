import type { BufferGeometry } from '../engine';
import { perfProfiler } from '../engine';
import {
  AGGRESSIVE_LOD_TIERS,
  ProceduralTerrain,
  buildLodTerrainTileGeometry,
  type ActiveTileDescriptor,
} from './proceduralTerrain';
import { InfiniteMicroVoxelStore } from './microVoxelWorld';
import {
  unpackTransferToGeometry,
  type WorldMesherWorkerRequest,
  type WorldMesherWorkerResponse,
} from './worldMesherProtocol';

export interface WorldMesherPoolOptions {
  seed: number;
  includeStarterClearing: boolean;
  /** Number of background workers (defaults to 1 on dual-core CPUs, up to 2 on 4+ core CPUs). */
  workerCount?: number;
  /** Force in-process async fallback (used in Node unit tests where browser Worker is unavailable). */
  forceSyncFallback?: boolean;
}

export interface OffThreadLod0Result {
  key: string;
  cx: number;
  cz: number;
  geometry: BufferGeometry;
  originY: number;
  minRidgeY: number;
}

export interface OffThreadLodTileResult {
  key: string;
  level: number;
  tx: number;
  tz: number;
  geometry: BufferGeometry;
  minY: number;
  maxY: number;
  minRidgeY: number;
}

type JobPriority = 0 | 1 | 2; // 0 = immediate edits, 1 = LOD 0 chunks, 2 = distant LOD 1..4 tiles

interface QueuedLod0Job {
  kind: 'lod0';
  id: number;
  generation: number;
  priority: JobPriority;
  key: string;
  version: number;
  cx: number;
  cz: number;
  submittedAt: number;
  resolve: (res: OffThreadLod0Result | null) => void;
}

interface QueuedLodTileJob {
  kind: 'lodTile';
  id: number;
  generation: number;
  priority: JobPriority;
  key: string;
  version: number;
  level: number;
  tx: number;
  tz: number;
  innerSeamMask: number;
  submittedAt: number;
  resolve: (res: OffThreadLodTileResult | null) => void;
}

type QueuedJob = QueuedLod0Job | QueuedLodTileJob;

interface WorkerSlot {
  worker: Worker;
  busy: boolean;
  activeJob: QueuedJob | null;
}

/**
 * Off-thread chunk & LOD meshing worker pool for the 5cm infinite voxel world.
 *
 * Shifts both 5cm LOD-0 chunk generation/meshing AND distant LOD 1..4 tile generation/meshing
 * onto background CPU core(s) using zero-copy Transferable ArrayBuffers, priority queuing,
 * stale-job cancellation, and automatic edit mirroring.
 */
export class WorldMesherPool {
  readonly isWorkerActive: boolean;
  readonly workerCount: number;

  private readonly _slots: WorkerSlot[] = [];
  private readonly _queue: QueuedJob[] = [];
  private readonly _keyVersions = new Map<string, number>();

  private _generation = 1;
  private _nextJobId = 1;
  private _disposed = false;

  // Fallback local mirror (only instantiated when Web Workers are unavailable or forceSyncFallback=true)
  private _fallbackTerrain: ProceduralTerrain | null = null;
  private _fallbackStore: InfiniteMicroVoxelStore | null = null;

  constructor(options: WorldMesherPoolOptions) {
    const hwCores =
      typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
        ? navigator.hardwareConcurrency
        : 2;
    // On dual-core CPUs: 1 dedicated background worker on Core 2 so Core 1 stays 100% dedicated to rendering/input.
    // On 4+ core CPUs: 2 background workers for even faster flight streaming without saturating the machine.
    const defaultCount = hwCores >= 4 ? 2 : 1;
    const requested = options.workerCount ?? defaultCount;
    this.workerCount = Math.max(1, Math.min(4, Math.floor(requested)));

    const canSpawnWorkers =
      !options.forceSyncFallback &&
      typeof Worker !== 'undefined' &&
      typeof window !== 'undefined';

    if (canSpawnWorkers) {
      try {
        for (let i = 0; i < this.workerCount; i++) {
          const worker = new Worker(new URL('./worldMesher.worker.ts', import.meta.url), {
            type: 'module',
          });
          const slot: WorkerSlot = { worker, busy: false, activeJob: null };
          worker.onmessage = (ev: MessageEvent<WorldMesherWorkerResponse>) =>
            this._handleMessage(slot, ev.data);
          worker.onerror = () => this._handleError(slot);
          this._slots.push(slot);
        }
        this.isWorkerActive = this._slots.length > 0;
      } catch {
        this._terminateWorkers();
        this.isWorkerActive = false;
      }
    } else {
      this.isWorkerActive = false;
    }

    this.syncWorld(options.seed, options.includeStarterClearing);
  }

  get pendingCount(): number {
    let active = 0;
    for (let i = 0; i < this._slots.length; i++) {
      if (this._slots[i].busy) active++;
    }
    return this._queue.length + active;
  }

  get generation(): number {
    return this._generation;
  }

  /** Re-initializes all worker threads with a new seed/world state and cancels all stale jobs. */
  syncWorld(
    seed: number,
    includeStarterClearing: boolean,
    initialEdits?: ReadonlyMap<string, number>
  ): void {
    if (this._disposed) return;
    this._generation++;

    // Cancel all queued jobs from the previous world immediately
    for (let i = 0; i < this._queue.length; i++) {
      this._queue[i].resolve(null);
    }
    this._queue.length = 0;
    this._keyVersions.clear();

    const packedEdits = this._packEditMap(initialEdits);

    if (this.isWorkerActive) {
      for (let i = 0; i < this._slots.length; i++) {
        const msg: WorldMesherWorkerRequest = {
          type: 'init',
          generation: this._generation,
          seed,
          includeStarterClearing,
          edits: packedEdits ? packedEdits.slice() : undefined,
        };
        this._slots[i].worker.postMessage(msg);
      }
    } else {
      this._fallbackTerrain = new ProceduralTerrain({ seed, includeStarterClearing });
      this._fallbackStore = new InfiniteMicroVoxelStore(this._fallbackTerrain);
      if (packedEdits) {
        for (let i = 0; i + 3 < packedEdits.length; i += 4) {
          this._fallbackStore.setVoxel(
            packedEdits[i],
            packedEdits[i + 1],
            packedEdits[i + 2],
            packedEdits[i + 3]
          );
        }
      }
    }
  }

  /** Mirrors a batch of voxel edits `(x, y, z, blockId)` to all background workers. */
  pushEdits(edits: readonly { x: number; y: number; z: number; blockId: number }[]): void {
    if (this._disposed || edits.length === 0) return;

    const packed = new Int32Array(edits.length * 4);
    for (let i = 0; i < edits.length; i++) {
      const e = edits[i];
      const o = i * 4;
      packed[o] = e.x;
      packed[o + 1] = e.y;
      packed[o + 2] = e.z;
      packed[o + 3] = e.blockId;
    }

    if (this.isWorkerActive) {
      for (let i = 0; i < this._slots.length; i++) {
        const copy = i === this._slots.length - 1 ? packed : packed.slice();
        const msg: WorldMesherWorkerRequest = {
          type: 'edits',
          generation: this._generation,
          edits: copy,
        };
        this._slots[i].worker.postMessage(msg, [copy.buffer]);
      }
    } else if (this._fallbackStore) {
      for (let i = 0; i < edits.length; i++) {
        const e = edits[i];
        this._fallbackStore.setVoxel(e.x, e.y, e.z, e.blockId);
      }
    }
  }

  /** Clears all mirrored voxel edits on all workers. */
  clearEdits(): void {
    if (this._disposed) return;
    if (this.isWorkerActive) {
      const msg: WorldMesherWorkerRequest = {
        type: 'clearEdits',
        generation: this._generation,
      };
      for (let i = 0; i < this._slots.length; i++) {
        this._slots[i].worker.postMessage(msg);
      }
    } else if (this._fallbackStore) {
      this._fallbackStore.clearEdits();
    }
  }

  /** Cancels any queued streaming jobs whose keys are no longer needed (keeps high-priority edits). */
  cancelStaleStreamingJobs(
    wantedLod0Keys: ReadonlySet<string>,
    wantedDistantKeys: ReadonlySet<string>
  ): void {
    for (let i = this._queue.length - 1; i >= 0; i--) {
      const job = this._queue[i];
      if (job.priority === 0) continue; // never drop explicit resident voxel edits
      const keep =
        job.kind === 'lod0'
          ? wantedLod0Keys.has(job.key)
          : wantedDistantKeys.has(job.key);
      if (!keep) {
        this._queue.splice(i, 1);
        job.resolve(null);
      }
    }
  }

  /** Queues an off-thread 5cm LOD-0 chunk build (automatically supersedes older queued builds for the same key). */
  requestLod0Chunk(
    key: string,
    cx: number,
    cz: number,
    priority: JobPriority = 1
  ): Promise<OffThreadLod0Result | null> {
    if (this._disposed) return Promise.resolve(null);

    const id = this._nextJobId++;
    const version = (this._keyVersions.get(key) ?? 0) + 1;
    this._keyVersions.set(key, version);
    const generation = this._generation;
    const submittedAt = typeof performance !== 'undefined' ? performance.now() : 0;

    // Supersede any queued older job for the exact same chunk key
    for (let i = this._queue.length - 1; i >= 0; i--) {
      const q = this._queue[i];
      if (q.kind === 'lod0' && q.key === key) {
        this._queue.splice(i, 1);
        q.resolve(null);
      }
    }

    if (!this.isWorkerActive) {
      return Promise.resolve().then(() => {
        if (
          this._disposed ||
          generation !== this._generation ||
          this._keyVersions.get(key) !== version ||
          !this._fallbackStore
        ) {
          return null;
        }
        const built = this._fallbackStore.buildLod0ChunkGeometry(cx, cz);
        if (typeof performance !== 'undefined') {
          perfProfiler.recordWorkerRoundTrip(performance.now() - submittedAt);
        }
        return {
          key,
          cx,
          cz,
          geometry: built.geometry,
          originY: built.originY,
          minRidgeY: built.minRidgeY,
        };
      });
    }

    return new Promise<OffThreadLod0Result | null>((resolve) => {
      this._enqueue({
        kind: 'lod0',
        id,
        generation,
        priority,
        key,
        version,
        cx,
        cz,
        submittedAt,
        resolve,
      });
      this._drainQueue();
    });
  }

  /** Queues an off-thread distant LOD 1..4 terrain tile build. */
  requestLodTile(desc: ActiveTileDescriptor): Promise<OffThreadLodTileResult | null> {
    if (this._disposed) return Promise.resolve(null);

    const key = desc.key;
    const id = this._nextJobId++;
    const version = (this._keyVersions.get(key) ?? 0) + 1;
    this._keyVersions.set(key, version);
    const generation = this._generation;
    const submittedAt = typeof performance !== 'undefined' ? performance.now() : 0;

    for (let i = this._queue.length - 1; i >= 0; i--) {
      const q = this._queue[i];
      if (q.kind === 'lodTile' && q.key === key) {
        this._queue.splice(i, 1);
        q.resolve(null);
      }
    }

    if (!this.isWorkerActive) {
      return Promise.resolve().then(() => {
        if (
          this._disposed ||
          generation !== this._generation ||
          this._keyVersions.get(key) !== version ||
          !this._fallbackTerrain
        ) {
          return null;
        }
        const tier = AGGRESSIVE_LOD_TIERS[desc.level];
        const built = buildLodTerrainTileGeometry(
          this._fallbackTerrain,
          tier,
          desc.tx,
          desc.tz,
          desc.innerSeamMask
        );
        if (typeof performance !== 'undefined') {
          perfProfiler.recordWorkerRoundTrip(performance.now() - submittedAt);
        }
        return {
          key,
          level: desc.level,
          tx: desc.tx,
          tz: desc.tz,
          geometry: built.geometry,
          minY: built.minY,
          maxY: built.maxY,
          minRidgeY: built.minRidgeY,
        };
      });
    }

    return new Promise<OffThreadLodTileResult | null>((resolve) => {
      this._enqueue({
        kind: 'lodTile',
        id,
        generation,
        priority: 2,
        key,
        version,
        level: desc.level,
        tx: desc.tx,
        tz: desc.tz,
        innerSeamMask: desc.innerSeamMask,
        submittedAt,
        resolve,
      });
      this._drainQueue();
    });
  }

  private _enqueue(job: QueuedJob): void {
    // Keep priority order: 0 (edits) -> 1 (LOD 0) -> 2 (distant LOD tiles)
    let insertAt = this._queue.length;
    for (let i = this._queue.length - 1; i >= 0; i--) {
      if (this._queue[i].priority <= job.priority) {
        insertAt = i + 1;
        break;
      }
      insertAt = i;
    }
    this._queue.splice(insertAt, 0, job);
  }

  private _drainQueue(): void {
    if (this._disposed || this._queue.length === 0) return;

    for (let i = 0; i < this._slots.length && this._queue.length > 0; i++) {
      const slot = this._slots[i];
      if (slot.busy) continue;

      const job = this._queue.shift()!;
      if (
        job.generation !== this._generation ||
        this._keyVersions.get(job.key) !== job.version
      ) {
        job.resolve(null);
        i--;
        continue;
      }

      slot.busy = true;
      slot.activeJob = job;

      const msgStart = typeof performance !== 'undefined' ? performance.now() : 0;
      if (job.kind === 'lod0') {
        const msg: WorldMesherWorkerRequest = {
          type: 'meshLod0',
          id: job.id,
          generation: job.generation,
          key: job.key,
          cx: job.cx,
          cz: job.cz,
        };
        slot.worker.postMessage(msg);
      } else {
        const msg: WorldMesherWorkerRequest = {
          type: 'meshLodTile',
          id: job.id,
          generation: job.generation,
          key: job.key,
          level: job.level,
          tx: job.tx,
          tz: job.tz,
          innerSeamMask: job.innerSeamMask,
        };
        slot.worker.postMessage(msg);
      }
      if (typeof performance !== 'undefined') {
        perfProfiler.recordWorkerMessage(performance.now() - msgStart);
      }
    }
  }

  private _handleMessage(slot: WorkerSlot, data: WorldMesherWorkerResponse): void {
    const job = slot.activeJob;
    slot.busy = false;
    slot.activeJob = null;

    if (job) {
      if (typeof performance !== 'undefined') {
        perfProfiler.recordWorkerRoundTrip(performance.now() - job.submittedAt);
      }
      const isStale =
        this._disposed ||
        data.type === 'stale' ||
        job.generation !== this._generation ||
        this._keyVersions.get(job.key) !== job.version;

      if (isStale) {
        job.resolve(null);
      } else if (data.type === 'lod0Result' && job.kind === 'lod0') {
        const geometry = unpackTransferToGeometry(data.mesh);
        job.resolve({
          key: data.key,
          cx: data.cx,
          cz: data.cz,
          geometry,
          originY: data.originY,
          minRidgeY: data.minRidgeY,
        });
      } else if (data.type === 'lodTileResult' && job.kind === 'lodTile') {
        const geometry = unpackTransferToGeometry(data.mesh);
        job.resolve({
          key: data.key,
          level: data.level,
          tx: data.tx,
          tz: data.tz,
          geometry,
          minY: data.minY,
          maxY: data.maxY,
          minRidgeY: data.minRidgeY,
        });
      } else {
        job.resolve(null);
      }
    }

    this._drainQueue();
  }

  private _handleError(slot: WorkerSlot): void {
    const job = slot.activeJob;
    slot.busy = false;
    slot.activeJob = null;
    if (job) {
      job.resolve(null);
    }
    this._drainQueue();
  }

  private _packEditMap(edits?: ReadonlyMap<string, number>): Int32Array | null {
    if (!edits || edits.size === 0) return null;
    const packed = new Int32Array(edits.size * 4);
    let idx = 0;
    for (const [k, blockId] of edits) {
      const c1 = k.indexOf(',');
      const c2 = k.indexOf(',', c1 + 1);
      packed[idx++] = Number(k.slice(0, c1));
      packed[idx++] = Number(k.slice(c1 + 1, c2));
      packed[idx++] = Number(k.slice(c2 + 1));
      packed[idx++] = blockId;
    }
    return packed;
  }

  private _terminateWorkers(): void {
    for (let i = 0; i < this._slots.length; i++) {
      this._slots[i].worker.terminate();
    }
    this._slots.length = 0;
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    for (let i = 0; i < this._queue.length; i++) {
      this._queue[i].resolve(null);
    }
    this._queue.length = 0;
    for (let i = 0; i < this._slots.length; i++) {
      const job = this._slots[i].activeJob;
      if (job) job.resolve(null);
      this._slots[i].activeJob = null;
    }
    this._keyVersions.clear();
    this._terminateWorkers();
    this._fallbackStore = null;
    this._fallbackTerrain = null;
  }
}
