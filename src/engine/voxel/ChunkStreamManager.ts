import type { BufferGeometry } from '../core/BufferGeometry.js';
import type { BatchableChunk, ChunkBatchRenderer } from './ChunkBatchRenderer.js';

export interface StreamableTileDescriptor {
  key: string;
  /** Priority metric (lower builds first, e.g. squared distance from camera). */
  priority?: number;
}

export interface StreamableTileRecord<TDesc extends StreamableTileDescriptor> {
  desc: TDesc;
  geometry: BufferGeometry;
  entry: BatchableChunk;
}

export interface ChunkStreamLayerOptions<TDesc extends StreamableTileDescriptor> {
  /** Target ChunkBatchRenderer that owns resident geometry for this layer. */
  batcher: ChunkBatchRenderer;
  /** Builder callback producing a ready-to-batch tile/chunk record off-batcher. */
  buildTile: (desc: TDesc) => StreamableTileRecord<TDesc>;
  /** Optional custom disposal hook (defaults to `record.geometry.dispose()`). */
  disposeTile?: (record: StreamableTileRecord<TDesc>) => void;
  /** Max tiles built per frame during incremental streaming (default 12). */
  buildBudgetPerFrame?: number;
}

/**
 * Generic Engine-Level Chunk & Clipmap LOD Streamer with True Staged Atomic Swap.
 *
 * Builds newly required chunks/tiles off-batcher under a per-frame CPU budget and swaps
 * outgoing & incoming rings into the `ChunkBatchRenderer` in ONE single frame once ready—
 * guaranteeing zero overlapping LOD Z-fighting, zero empty streaming holes, and immediate
 * in-place `gl.bufferSubData` updates for player voxel edits.
 */
export class ChunkStreamManager<TDesc extends StreamableTileDescriptor> {
  readonly batcher: ChunkBatchRenderer;
  buildBudgetPerFrame: number;

  private readonly _buildTile: (desc: TDesc) => StreamableTileRecord<TDesc>;
  private readonly _disposeTile: (record: StreamableTileRecord<TDesc>) => void;

  private readonly _resident = new Map<string, StreamableTileRecord<TDesc>>();
  private readonly _staged = new Map<string, StreamableTileRecord<TDesc>>();
  private readonly _buildQueue = new Map<string, TDesc>();
  private readonly _editQueue = new Map<string, TDesc>();
  private readonly _wantedKeys = new Set<string>();

  private _displayedAnchor = '';
  private _pendingAnchor = '';

  /** Total atomic ring swaps committed since creation. */
  swapCount = 0;

  constructor(options: ChunkStreamLayerOptions<TDesc>) {
    this.batcher = options.batcher;
    this._buildTile = options.buildTile;
    this._disposeTile = options.disposeTile ?? ((r) => r.geometry.dispose());
    this.buildBudgetPerFrame = Math.max(1, Math.floor(options.buildBudgetPerFrame ?? 12));
  }

  get residentCount(): number {
    return this._resident.size;
  }

  get pendingBuildCount(): number {
    return this._buildQueue.size;
  }

  get stagedCount(): number {
    return this._staged.size;
  }

  get isReadyToCommit(): boolean {
    return this._pendingAnchor !== this._displayedAnchor && this._buildQueue.size === 0;
  }

  hasKey(key: string): boolean {
    return this._resident.has(key) || this._staged.has(key);
  }

  getResident(key: string): StreamableTileRecord<TDesc> | undefined {
    return this._resident.get(key);
  }

  /**
   * Declares a new desired set of tiles for an anchor key (e.g. snapped player cell + LOD preset + seed).
   * If `immediate` is true, builds all missing tiles synchronously and commits immediately.
   */
  setTargetSet(anchorKey: string, descriptors: readonly TDesc[], immediate = false): void {
    if (!immediate && anchorKey === this._pendingAnchor) return;

    if (!immediate && anchorKey === this._displayedAnchor) {
      this._clearStaged();
      this._pendingAnchor = this._displayedAnchor;
      return;
    }

    this._pendingAnchor = anchorKey;
    this._wantedKeys.clear();
    this._buildQueue.clear();

    // Sort missing descriptors by priority (closest first)
    const missing: TDesc[] = [];
    for (let i = 0; i < descriptors.length; i++) {
      const desc = descriptors[i];
      this._wantedKeys.add(desc.key);
      if (!this._resident.has(desc.key) && !this._staged.has(desc.key)) {
        missing.push(desc);
      }
    }
    missing.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
    for (let i = 0; i < missing.length; i++) {
      this._buildQueue.set(missing[i].key, missing[i]);
    }

    // Prune staged tiles that are no longer needed for the new target
    for (const [key, rec] of this._staged) {
      if (!this._wantedKeys.has(key)) {
        this._disposeTile(rec);
        this._staged.delete(key);
      }
    }

    if (immediate) {
      for (const [key, desc] of this._buildQueue) {
        this._staged.set(key, this._buildTile(desc));
      }
      this._buildQueue.clear();
      this.commitSwap();
    } else if (this._buildQueue.size === 0) {
      this.commitSwap();
    }
  }

  /** Marks an active resident or staged tile dirty for immediate voxel-edit rebuild via partial bufferSubData. */
  markEdited(desc: TDesc): void {
    if (this._resident.has(desc.key) || this._staged.has(desc.key)) {
      this._editQueue.set(desc.key, desc);
    }
  }

  /**
   * Advances incremental staging and applies immediate voxel edits.
   * Pass `autoCommit = false` when synchronizing multiple layers (e.g. LOD 0 + LOD 1..4) so
   * both layers commit in the exact same frame once every layer reports `isReadyToCommit`.
   */
  tick(options?: { buildBudget?: number; editBudget?: number; autoCommit?: boolean }): number {
    const editBudget = options?.editBudget ?? 12;
    const buildBudget = options?.buildBudget ?? this.buildBudgetPerFrame;
    const autoCommit = options?.autoCommit ?? true;

    let editsDone = 0;
    for (const [key, desc] of this._editQueue) {
      if (editsDone >= editBudget) break;
      this._editQueue.delete(key);

      const resident = this._resident.get(key);
      if (resident) {
        const next = this._buildTile(desc);
        resident.desc = next.desc;
        resident.entry.position = next.entry.position;
        resident.entry.minRidgeY = next.entry.minRidgeY;
        this.batcher.updateChunk(resident.entry, next.geometry, next.entry.boundingSphere);
        this._disposeTile(resident);
        resident.geometry = next.geometry;
      }

      const staged = this._staged.get(key);
      if (staged) {
        this._disposeTile(staged);
        this._staged.set(key, this._buildTile(desc));
      }
      editsDone++;
    }

    let builtCount = 0;
    for (const [key, desc] of this._buildQueue) {
      if (builtCount >= buildBudget) break;
      this._buildQueue.delete(key);
      this._staged.set(key, this._buildTile(desc));
      builtCount++;
    }

    if (autoCommit && this.isReadyToCommit) {
      this.commitSwap();
    }

    return builtCount;
  }

  /** Atomically removes outgoing tiles and inserts staged replacements in a single frame. */
  commitSwap(): void {
    for (const [key, rec] of this._resident) {
      if (!this._wantedKeys.has(key)) {
        this.batcher.removeChunk(rec.entry);
        this._disposeTile(rec);
        this._resident.delete(key);
      }
    }

    for (const [key, rec] of this._staged) {
      if (this._wantedKeys.has(key) && !this._resident.has(key)) {
        this._resident.set(key, rec);
        this.batcher.addChunk(rec.entry);
      } else {
        this._disposeTile(rec);
      }
    }
    this._staged.clear();
    this._displayedAnchor = this._pendingAnchor;
    this.swapCount++;
  }

  clear(): void {
    this._clearStaged();
    this._editQueue.clear();
    this._wantedKeys.clear();
    for (const rec of this._resident.values()) {
      this.batcher.removeChunk(rec.entry);
      this._disposeTile(rec);
    }
    this._resident.clear();
    this._displayedAnchor = '';
    this._pendingAnchor = '';
  }

  private _clearStaged(): void {
    for (const rec of this._staged.values()) {
      this._disposeTile(rec);
    }
    this._staged.clear();
    this._buildQueue.clear();
  }
}
