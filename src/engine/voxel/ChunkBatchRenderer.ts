import { Box3, Frustum, Matrix3, Matrix4, Sphere, Vector3 } from '../math/index.js';
import { BufferAttribute } from '../core/BufferAttribute.js';
import { BufferGeometry } from '../core/BufferGeometry.js';
import { DynamicDrawUsage } from '../core/constants.js';
import { Mesh } from '../core/Mesh.js';
import type { Material } from '../materials/Material.js';
import type { RenderCameraLike, RenderableObjectLike, WebGLRenderer } from '../renderers/WebGLRenderer.js';
import type { Scene } from '../scenes/Scene.js';
import type { GPUChunkCuller } from './GPUChunkCuller.js';
import type { HorizonOcclusionCuller } from './HorizonOcclusionCuller.js';
import { createVoxelPotatoMaterial } from './VoxelPotatoShader.js';

export interface BatchableChunk {
  id?: number | string;
  geometry: BufferGeometry;
  boundingSphere?: Sphere | null;
  position?: { x: number; y: number; z: number };
  matrixWorld?: Matrix4;
  visible?: boolean;
  /** Optional conservative minimum solid ridge height for HorizonOcclusionCuller */
  minRidgeY?: number;
  /** Optional default voxel material ID (0..6) when geometry lacks a `voxelMaterial` attribute. */
  defaultMaterialId?: number;
  /** Optional LOD tier (0, 1, or 2) stamped into merged `lodLevel` attribute for GPU LOD switching. */
  lodLevel?: number;
}

export interface ChunkBufferSlot {
  vertexStart: number;
  vertexCapacity: number;
  vertexCount: number;
  indexStart: number;
  indexCapacity: number;
  indexCount: number;
}

export interface ChunkBatchRendererOptions {
  maxVertexCount?: number;
  maxIndexCount?: number;
  material?: Material;
  enableGpuLod?: boolean;
  /**
   * Optional WebGL2 Transform Feedback culler.
   * NOTE: Leave `null` (default) on WebGL / Pentium integrated GPUs to avoid synchronous
   * `gl.getBufferSubData()` GPU-to-CPU pipeline readback stalls; CPU `Frustum.cullChunkArray`
   * runs in microseconds with zero readbacks.
   */
  gpuCuller?: GPUChunkCuller | null;
  horizonCuller?: HorizonOcclusionCuller | null;
  /**
   * Optional extra slot capacity factor (e.g. `1.15` for 15% in-place growth headroom when
   * chunks are frequently edited). Defaults to `1.0` (tightly packed contiguous slots).
   */
  slotHeadroomRatio?: number;
  /**
   * Whether to perform per-frame CPU frustum culling and re-merge when chunks enter/leave the frustum.
   * Set to `false` when all resident chunks fit in the VBO so camera rotation never triggers CPU
   * vertex re-transforms or WebGL buffer uploads. Defaults to `true`.
   */
  frustumCulled?: boolean;
}

const _projScreenMatrix = new Matrix4();
const _frustum = new Frustum();
const _worldSphere = new Sphere();
const _normalMatrix = new Matrix3();
const _box3 = new Box3();
const _camPos = new Vector3();

export class ChunkBatchRenderer {
  readonly mergedGeometry: BufferGeometry;
  mergedMaterial: Material;
  readonly mesh: Mesh;

  readonly maxVertexCount: number;
  readonly maxIndexCount: number;
  readonly slotHeadroomRatio: number;
  frustumCulled: boolean;

  chunks: BatchableChunk[] = [];
  visibleChunks: BatchableChunk[] = [];
  dirty = true;

  mergedVertexCount = 0;
  mergedIndexCount = 0;
  mergeCount = 0;
  /** Number of in-place or tail-appended partial `gl.bufferSubData` chunk updates performed without full re-merge. */
  partialUpdateCount = 0;
  drawCallsLastFrame = 0;

  private _posArray: Float32Array;
  private _normArray: Float32Array;
  private _uvArray: Float32Array;
  private _colorArray: Float32Array;
  private _matIdArray: Int8Array;
  private _lodArray: Int8Array;
  private _indexArray: Uint32Array;

  private _posAttr: BufferAttribute;
  private _normAttr: BufferAttribute;
  private _uvAttr: BufferAttribute;
  private _colorAttr: BufferAttribute;
  private _matIdAttr: BufferAttribute;
  private _lodAttr: BufferAttribute;
  private _indexAttr: BufferAttribute;

  gpuCuller: GPUChunkCuller | null;
  horizonCuller: HorizonOcclusionCuller | null;

  private _prevVisibleChunks: BatchableChunk[] = [];
  private _cullPool: Array<{ chunk: BatchableChunk; boundingSphere: Sphere }> = [];
  private _cullCandidates: Array<{ chunk: BatchableChunk; boundingSphere: Sphere }> = [];
  private _gpuSpheres: Sphere[] = [];
  private _horizonDistMap = new Map<BatchableChunk, number>();
  private _horizonSorted: BatchableChunk[] = [];
  private _horizonKept = new Set<BatchableChunk>();

  private _chunkById = new Map<number | string, BatchableChunk>();
  private _chunkSlots = new Map<BatchableChunk, ChunkBufferSlot>();
  private _tailVertexOffset = 0;
  private _tailIndexOffset = 0;

  constructor(options: ChunkBatchRendererOptions = {}) {
    this.maxVertexCount = Math.max(3, Math.floor(options.maxVertexCount ?? 262144));
    const rawMaxIndices = Math.max(3, Math.floor(options.maxIndexCount ?? this.maxVertexCount * 2));
    this.maxIndexCount = rawMaxIndices - (rawMaxIndices % 3);
    this.slotHeadroomRatio = Math.max(1.0, options.slotHeadroomRatio ?? 1.0);
    this.frustumCulled = options.frustumCulled ?? true;
    this.gpuCuller = options.gpuCuller ?? null;
    this.horizonCuller = options.horizonCuller ?? null;

    // Pre-allocate all merged buffers ONCE at startup (zero per-frame heap allocations)
    this._posArray = new Float32Array(this.maxVertexCount * 3);
    this._normArray = new Float32Array(this.maxVertexCount * 3);
    this._uvArray = new Float32Array(this.maxVertexCount * 2);
    this._colorArray = new Float32Array(this.maxVertexCount * 3);
    this._matIdArray = new Int8Array(this.maxVertexCount);
    this._lodArray = new Int8Array(this.maxVertexCount);
    this._indexArray = new Uint32Array(this.maxIndexCount);

    this._posAttr = new BufferAttribute(this._posArray, 3, false).setUsage(DynamicDrawUsage);
    this._normAttr = new BufferAttribute(this._normArray, 3, false).setUsage(DynamicDrawUsage);
    this._uvAttr = new BufferAttribute(this._uvArray, 2, false).setUsage(DynamicDrawUsage);
    this._colorAttr = new BufferAttribute(this._colorArray, 3, false).setUsage(DynamicDrawUsage);
    this._matIdAttr = new BufferAttribute(this._matIdArray, 1, false).setUsage(DynamicDrawUsage);
    this._lodAttr = new BufferAttribute(this._lodArray, 1, false).setUsage(DynamicDrawUsage);
    this._indexAttr = new BufferAttribute(this._indexArray, 1, false).setUsage(DynamicDrawUsage);

    this.mergedGeometry = new BufferGeometry();
    this.mergedGeometry.isVoxelGeometry = true;
    this.mergedGeometry.setAttribute('position', this._posAttr);
    this.mergedGeometry.setAttribute('normal', this._normAttr);
    this.mergedGeometry.setAttribute('uv', this._uvAttr);
    this.mergedGeometry.setAttribute('color', this._colorAttr);
    this.mergedGeometry.setAttribute('voxelMaterial', this._matIdAttr);
    this.mergedGeometry.setAttribute('lodLevel', this._lodAttr);
    this.mergedGeometry.setIndex(this._indexAttr);
    this.mergedGeometry.setDrawRange(0, 0);

    this.mergedMaterial =
      options.material ?? createVoxelPotatoMaterial({ enableGpuLod: options.enableGpuLod });

    this.mesh = new Mesh(this.mergedGeometry, this.mergedMaterial);
    this.mesh.name = 'ChunkBatchMergedMesh';
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.matrixWorldAutoUpdate = false;
    this.mesh.matrix.identity();
    this.mesh.matrixWorld.identity();
  }

  /**
   * Registers a chunk in the batcher.
   * If a chunk with the same `chunk.id` already exists, automatically performs a partial
   * `gl.bufferSubData` slot update instead of adding a duplicate or triggering a full rebuild.
   */
  addChunk(chunk: BatchableChunk): void {
    if (chunk.id !== undefined) {
      const existing = this._chunkById.get(chunk.id);
      if (existing !== undefined) {
        existing.geometry = chunk.geometry;
        existing.boundingSphere = chunk.boundingSphere;
        existing.position = chunk.position;
        existing.matrixWorld = chunk.matrixWorld;
        existing.visible = chunk.visible;
        existing.minRidgeY = chunk.minRidgeY;
        existing.defaultMaterialId = chunk.defaultMaterialId;
        existing.lodLevel = chunk.lodLevel;
        this.updateChunk(existing);
        return;
      }
      this._chunkById.set(chunk.id, chunk);
    }

    if (this.chunks.indexOf(chunk) === -1) {
      this.chunks.push(chunk);
      this.dirty = true;
    }
  }

  /**
   * Updates an existing chunk's geometry/transform in the merged GPU buffer using a tight
   * `gl.bufferSubData` update range on ONLY that chunk's slot—avoiding full buffer re-merging
   * and full VBO re-uploads when breaking or placing voxels.
   *
   * Returns `true` if handled via partial GPU sub-buffer update, or `false` if deferred to a
   * full compacting merge on the next `update()`.
   */
  updateChunk(
    chunk: BatchableChunk,
    nextGeometry?: BufferGeometry,
    nextBoundingSphere?: Sphere | null,
  ): boolean {
    if (nextGeometry !== undefined) {
      chunk.geometry = nextGeometry;
      if (nextBoundingSphere !== undefined) {
        chunk.boundingSphere = nextBoundingSphere;
      } else {
        chunk.boundingSphere = undefined;
      }
    }

    // If a full merge is already scheduled or this chunk isn't resident in the GPU buffer yet,
    // let the next update() merge cleanly.
    if (this.dirty || this.mergeCount === 0) {
      this.dirty = true;
      return false;
    }

    const slot = this._chunkSlots.get(chunk);
    if (slot === undefined) {
      // Chunk was previously culled or empty; if it now has geometry, schedule a merge
      const posAttr = chunk.geometry.attributes.position;
      if (posAttr && posAttr.count > 0) {
        this.dirty = true;
      }
      return false;
    }

    const posAttr = chunk.geometry.attributes.position;
    const newVCount = posAttr ? posAttr.count : 0;
    const srcIdx = chunk.geometry.index;
    const newICount = newVCount > 0 ? (srcIdx !== null ? srcIdx.count : newVCount) : 0;

    // Case 1: Fits inside the chunk's existing GPU buffer slot -> pure in-place gl.bufferSubData!
    if (newVCount <= slot.vertexCapacity && newICount <= slot.indexCapacity) {
      if (newVCount > 0) {
        this._writeChunkToBuffer(chunk, slot.vertexStart, slot.indexStart);
        this._queueVertexUploadRange(slot.vertexStart, newVCount);
      }
      if (newICount < slot.indexCapacity) {
        // Zero out unused trailing indices as degenerate (0,0,0) triangles (zero GPU raster cost)
        this._indexArray.fill(0, slot.indexStart + newICount, slot.indexStart + slot.indexCapacity);
      }
      if (slot.indexCapacity > 0) {
        this._indexAttr.addUpdateRange(slot.indexStart, slot.indexCapacity);
        this._indexAttr.needsUpdate = true;
      }

      this.mergedVertexCount += newVCount - slot.vertexCount;
      this.mergedIndexCount += newICount - slot.indexCount;
      slot.vertexCount = newVCount;
      slot.indexCount = newICount;
      this.partialUpdateCount++;
      return true;
    }

    // Case 2: Chunk grew past its original slot, but tail capacity has room ->
    // zero out old index slice and append ONLY this chunk at the tail via gl.bufferSubData!
    const allocVCap = Math.max(newVCount, Math.ceil(newVCount * this.slotHeadroomRatio));
    const rawAllocICap = Math.max(newICount, Math.ceil(newICount * this.slotHeadroomRatio));
    // Must stay a multiple of 3 so gl.TRIANGLES never misaligns subsequent chunk slots
    const allocICap = rawAllocICap + ((3 - (rawAllocICap % 3)) % 3);
    const vCap = Math.min(allocVCap, this.maxVertexCount - this._tailVertexOffset);
    const remainingIndices = this.maxIndexCount - this._tailIndexOffset;
    const iCap = Math.min(allocICap, remainingIndices - (remainingIndices % 3));

    if (newVCount <= vCap && newICount <= iCap) {
      // Degenerate old slot indices so old triangles vanish immediately
      if (slot.indexCapacity > 0) {
        this._indexArray.fill(0, slot.indexStart, slot.indexStart + slot.indexCapacity);
        this._indexAttr.addUpdateRange(slot.indexStart, slot.indexCapacity);
      }

      const newVStart = this._tailVertexOffset;
      const newIStart = this._tailIndexOffset;

      if (newVCount > 0) {
        this._writeChunkToBuffer(chunk, newVStart, newIStart);
        this._queueVertexUploadRange(newVStart, newVCount);
      }
      if (newICount < iCap) {
        this._indexArray.fill(0, newIStart + newICount, newIStart + iCap);
      }
      if (iCap > 0) {
        this._indexAttr.addUpdateRange(newIStart, iCap);
      }
      this._indexAttr.needsUpdate = true;

      this.mergedVertexCount += newVCount - slot.vertexCount;
      this.mergedIndexCount += newICount - slot.indexCount;

      slot.vertexStart = newVStart;
      slot.vertexCapacity = vCap;
      slot.vertexCount = newVCount;
      slot.indexStart = newIStart;
      slot.indexCapacity = iCap;
      slot.indexCount = newICount;

      this._tailVertexOffset = newVStart + vCap;
      this._tailIndexOffset = newIStart + iCap;
      this.mergedGeometry.setDrawRange(0, this._tailIndexOffset);
      this.partialUpdateCount++;
      return true;
    }

    // Case 3: Buffer tail is full -> trigger a compacting full merge on next update()
    this.dirty = true;
    return false;
  }

  /** Convenience helper to update a resident chunk by its `id` using partial GPU sub-buffer upload. */
  updateChunkById(
    id: number | string,
    nextGeometry: BufferGeometry,
    nextBoundingSphere?: Sphere | null,
  ): boolean {
    const existing = this._chunkById.get(id);
    if (!existing) return false;
    return this.updateChunk(existing, nextGeometry, nextBoundingSphere);
  }

  /**
   * Replaces an outgoing resident chunk with a newly streamed chunk in-place, reusing the outgoing
   * chunk's VBO/IBO slot (or tail capacity) via partial `gl.bufferSubData` so ring shifts do not
   * re-merge or re-upload unchanged resident chunks.
   */
  replaceChunk(oldChunk: BatchableChunk, nextChunk: BatchableChunk): boolean {
    const idx = this.chunks.indexOf(oldChunk);
    if (idx === -1) {
      this.addChunk(nextChunk);
      return false;
    }

    if (oldChunk.id !== undefined && this._chunkById.get(oldChunk.id) === oldChunk) {
      this._chunkById.delete(oldChunk.id);
    }
    if (nextChunk.id !== undefined) {
      this._chunkById.set(nextChunk.id, nextChunk);
    }

    this.chunks[idx] = nextChunk;
    const prevVisIdx = this._prevVisibleChunks.indexOf(oldChunk);
    if (prevVisIdx !== -1) {
      this._prevVisibleChunks[prevVisIdx] = nextChunk;
    }
    const visIdx = this.visibleChunks.indexOf(oldChunk);
    if (visIdx !== -1) {
      this.visibleChunks[visIdx] = nextChunk;
    }

    const slot = this._chunkSlots.get(oldChunk);
    if (slot !== undefined) {
      this._chunkSlots.delete(oldChunk);
      this._chunkSlots.set(nextChunk, slot);
    }

    return this.updateChunk(nextChunk);
  }

  getChunkSlot(chunk: BatchableChunk): ChunkBufferSlot | undefined {
    return this._chunkSlots.get(chunk);
  }

  removeChunk(chunk: BatchableChunk): boolean {
    const idx = this.chunks.indexOf(chunk);
    if (idx !== -1) {
      this.chunks.splice(idx, 1);
      if (chunk.id !== undefined && this._chunkById.get(chunk.id) === chunk) {
        this._chunkById.delete(chunk.id);
      }
      this._chunkSlots.delete(chunk);
      this.dirty = true;
      return true;
    }
    return false;
  }

  clearChunks(): void {
    this.chunks.length = 0;
    this.visibleChunks.length = 0;
    this._prevVisibleChunks.length = 0;
    this._chunkById.clear();
    this._chunkSlots.clear();
    this.mergedVertexCount = 0;
    this.mergedIndexCount = 0;
    this._tailVertexOffset = 0;
    this._tailIndexOffset = 0;
    this.mergedGeometry.setDrawRange(0, 0);
    this.dirty = true;
  }

  markDirty(): void {
    this.dirty = true;
  }

  private _queueVertexUploadRange(vertexStart: number, vertexCount: number): void {
    if (vertexCount <= 0) return;
    this._posAttr.addUpdateRange(vertexStart * 3, vertexCount * 3);
    this._posAttr.needsUpdate = true;

    this._normAttr.addUpdateRange(vertexStart * 3, vertexCount * 3);
    this._normAttr.needsUpdate = true;

    this._uvAttr.addUpdateRange(vertexStart * 2, vertexCount * 2);
    this._uvAttr.needsUpdate = true;

    this._colorAttr.addUpdateRange(vertexStart * 3, vertexCount * 3);
    this._colorAttr.needsUpdate = true;

    this._matIdAttr.addUpdateRange(vertexStart, vertexCount);
    this._matIdAttr.needsUpdate = true;

    this._lodAttr.addUpdateRange(vertexStart, vertexCount);
    this._lodAttr.needsUpdate = true;
  }

  private resolveChunkWorldSphere(chunk: BatchableChunk): Sphere | null {
    if (chunk.boundingSphere !== undefined && chunk.boundingSphere !== null) {
      if (chunk.position) {
        _worldSphere.copy(chunk.boundingSphere);
        if (chunk.boundingSphere === chunk.geometry.boundingSphere) {
          _worldSphere.center.x += chunk.position.x;
          _worldSphere.center.y += chunk.position.y;
          _worldSphere.center.z += chunk.position.z;
        }
        return _worldSphere;
      }
      if (chunk.matrixWorld && chunk.boundingSphere === chunk.geometry.boundingSphere) {
        return _worldSphere.copy(chunk.boundingSphere).applyMatrix4(chunk.matrixWorld);
      }
      return chunk.boundingSphere;
    }

    const geo = chunk.geometry;
    if (geo.boundingSphere === null) {
      geo.computeBoundingSphere();
    }
    if (geo.boundingSphere === null) return null;

    _worldSphere.copy(geo.boundingSphere);
    if (chunk.position) {
      _worldSphere.center.x += chunk.position.x;
      _worldSphere.center.y += chunk.position.y;
      _worldSphere.center.z += chunk.position.z;
    } else if (chunk.matrixWorld) {
      _worldSphere.applyMatrix4(chunk.matrixWorld);
    }
    return _worldSphere;
  }

  private cullChunks(sourceChunks: BatchableChunk[], camera: RenderCameraLike): BatchableChunk[] {
    this.visibleChunks.length = 0;

    // Fast path: when all resident chunks stay in the static VBO (frustumCulled = false),
    // skip per-frame CPU frustum & horizon re-merges so rotating/moving the camera uploads 0 bytes.
    if (!this.frustumCulled) {
      for (let i = 0; i < sourceChunks.length; i++) {
        const chunk = sourceChunks[i];
        if (chunk.visible === false) continue;
        const posAttr = chunk.geometry.attributes.position;
        if (posAttr === undefined || posAttr.count === 0) continue;
        this.visibleChunks.push(chunk);
      }
      return this.visibleChunks;
    }

    _projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreenMatrix);

    // Prepare world-space sphere descriptors for bulk Frustum.cullChunkArray with zero per-frame allocations
    this._cullCandidates.length = 0;

    let poolIdx = 0;
    for (let i = 0; i < sourceChunks.length; i++) {
      const chunk = sourceChunks[i];
      if (chunk.visible === false) continue;

      const posAttr = chunk.geometry.attributes.position;
      if (posAttr === undefined || posAttr.count === 0) continue;

      const sphere = this.resolveChunkWorldSphere(chunk);
      if (sphere === null) {
        this.visibleChunks.push(chunk);
        continue;
      }

      let record = this._cullPool[poolIdx];
      if (record === undefined) {
        record = { chunk, boundingSphere: new Sphere() };
        this._cullPool[poolIdx] = record;
      }
      record.chunk = chunk;
      record.boundingSphere.copy(sphere);
      this._cullCandidates.push(record);
      poolIdx++;
    }

    if (this._cullCandidates.length > 0) {
      if (this.gpuCuller !== null) {
        this._gpuSpheres.length = this._cullCandidates.length;
        for (let i = 0; i < this._cullCandidates.length; i++) {
          this._gpuSpheres[i] = this._cullCandidates[i].boundingSphere;
        }
        const vis = this.gpuCuller.cullSpheres(this._gpuSpheres, camera);
        for (let i = 0; i < vis.length; i++) {
          if (vis[i] > 0.5) {
            this.visibleChunks.push(this._cullCandidates[i].chunk);
          }
        }
      } else {
        const culledIndices = _frustum.cullChunkArray(this._cullCandidates);
        for (let i = 0; i < culledIndices.length; i++) {
          this.visibleChunks.push(this._cullCandidates[culledIndices[i]].chunk);
        }
      }
    }

    if (this.horizonCuller !== null && this.visibleChunks.length > 1) {
      _camPos.setFromMatrixPosition(camera.matrixWorld);
      const cx = _camPos.x;
      const cy = _camPos.y;
      const cz = _camPos.z;
      this.horizonCuller.beginFrame(cx, cy, cz);

      // Sort front-to-back in a scratch array so visibleChunks keeps its canonical order
      const distMap = this._horizonDistMap;
      const sorted = this._horizonSorted;
      const kept = this._horizonKept;
      distMap.clear();
      kept.clear();
      sorted.length = this.visibleChunks.length;
      for (let i = 0; i < this.visibleChunks.length; i++) {
        const ch = this.visibleChunks[i];
        sorted[i] = ch;
        const sp = this.resolveChunkWorldSphere(ch);
        if (sp) {
          const dx = sp.center.x - cx;
          const dy = sp.center.y - cy;
          const dz = sp.center.z - cz;
          distMap.set(ch, dx * dx + dy * dy + dz * dz);
        } else {
          distMap.set(ch, 0);
        }
      }
      sorted.sort((a, b) => (distMap.get(a) ?? 0) - (distMap.get(b) ?? 0));

      for (let i = 0; i < sorted.length; i++) {
        const ch = sorted[i];
        const geo = ch.geometry;
        if (geo.boundingBox === null) geo.computeBoundingBox();
        if (geo.boundingBox !== null) {
          _box3.copy(geo.boundingBox);
          if (ch.matrixWorld) {
            _box3.applyMatrix4(ch.matrixWorld);
          } else if (ch.position) {
            _box3.min.x += ch.position.x;
            _box3.min.y += ch.position.y;
            _box3.min.z += ch.position.z;
            _box3.max.x += ch.position.x;
            _box3.max.y += ch.position.y;
            _box3.max.z += ch.position.z;
          }
          const ridgeY = typeof ch.minRidgeY === 'number' ? ch.minRidgeY : _box3.min.y;
          if (!this.horizonCuller.testAndInsert(_box3.min.x, ridgeY, _box3.max.y, _box3.min.z, _box3.max.x, _box3.max.z)) {
            continue;
          }
        }
        kept.add(ch);
      }

      let writeIdx = 0;
      for (let i = 0; i < this.visibleChunks.length; i++) {
        const ch = this.visibleChunks[i];
        if (kept.has(ch)) {
          this.visibleChunks[writeIdx++] = ch;
        }
      }
      this.visibleChunks.length = writeIdx;
    }

    return this.visibleChunks;
  }

  private hasVisibleSetChanged(next: BatchableChunk[]): boolean {
    const prev = this._prevVisibleChunks;
    if (prev.length !== next.length) return true;
    for (let i = 0; i < next.length; i++) {
      if (prev[i] !== next[i]) return true;
    }
    return false;
  }

  private _writeChunkToBuffer(
    chunk: BatchableChunk,
    vOffset: number,
    iOffset: number,
  ): { vCount: number; iCount: number } {
    const posDst = this._posArray;
    const normDst = this._normArray;
    const uvDst = this._uvArray;
    const colDst = this._colorArray;
    const matDst = this._matIdArray;
    const lodDst = this._lodArray;
    const idxDst = this._indexArray;

    const geo = chunk.geometry;
    const posAttr = geo.attributes.position;
    if (!posAttr || posAttr.count === 0) return { vCount: 0, iCount: 0 };

    const vCount = posAttr.count;
    const srcIdx = geo.index;
    const iCount = srcIdx !== null ? srcIdx.count : vCount;

    // Resolve chunk world transform (full 4x4 matrixWorld if rotated/scaled, fast path for translation-only)
    let ox = 0;
    let oy = 0;
    let oz = 0;
    let useFullMatrix = false;
    const mw = chunk.matrixWorld;
    if (mw) {
      const e = mw.elements;
      useFullMatrix =
        e[0] !== 1 || e[1] !== 0 || e[2] !== 0 ||
        e[4] !== 0 || e[5] !== 1 || e[6] !== 0 ||
        e[8] !== 0 || e[9] !== 0 || e[10] !== 1;
      ox = e[12];
      oy = e[13];
      oz = e[14];
    } else if (chunk.position) {
      ox = chunk.position.x;
      oy = chunk.position.y;
      oz = chunk.position.z;
    }

    // 1. Copy positions with world transform baked in
    const srcPos = posAttr.array;
    const baseFloat = vOffset * 3;
    if (useFullMatrix && mw) {
      const e = mw.elements;
      const m0 = e[0], m1 = e[1], m2 = e[2];
      const m4 = e[4], m5 = e[5], m6 = e[6];
      const m8 = e[8], m9 = e[9], m10 = e[10];
      const m12 = e[12], m13 = e[13], m14 = e[14];
      for (let i = 0; i < vCount; i++) {
        const si = i * 3;
        const di = baseFloat + si;
        const px = srcPos[si];
        const py = srcPos[si + 1];
        const pz = srcPos[si + 2];
        posDst[di] = m0 * px + m4 * py + m8 * pz + m12;
        posDst[di + 1] = m1 * px + m5 * py + m9 * pz + m13;
        posDst[di + 2] = m2 * px + m6 * py + m10 * pz + m14;
      }
    } else if (ox === 0 && oy === 0 && oz === 0) {
      posDst.set(srcPos.subarray(0, vCount * 3), baseFloat);
    } else {
      for (let i = 0; i < vCount; i++) {
        const si = i * 3;
        const di = baseFloat + si;
        posDst[di] = srcPos[si] + ox;
        posDst[di + 1] = srcPos[si + 1] + oy;
        posDst[di + 2] = srcPos[si + 2] + oz;
      }
    }

    // 2. Copy normals (handling both Float32 and normalized Int8 + full normalMatrix when rotated/scaled)
    const normAttr = geo.attributes.normal;
    if (normAttr) {
      if (useFullMatrix && mw) {
        _normalMatrix.getNormalMatrix(mw);
        const n = _normalMatrix.elements;
        for (let i = 0; i < vCount; i++) {
          const di = baseFloat + i * 3;
          const nx = normAttr.getX(i);
          const ny = normAttr.getY(i);
          const nz = normAttr.getZ(i);
          let tx = n[0] * nx + n[3] * ny + n[6] * nz;
          let ty = n[1] * nx + n[4] * ny + n[7] * nz;
          let tz = n[2] * nx + n[5] * ny + n[8] * nz;
          const len = Math.hypot(tx, ty, tz);
          if (len > 1e-6) {
            tx /= len;
            ty /= len;
            tz /= len;
          }
          normDst[di] = tx;
          normDst[di + 1] = ty;
          normDst[di + 2] = tz;
        }
      } else if (!normAttr.normalized && normAttr.array instanceof Float32Array) {
        normDst.set(normAttr.array.subarray(0, vCount * 3), baseFloat);
      } else {
        for (let i = 0; i < vCount; i++) {
          const di = baseFloat + i * 3;
          normDst[di] = normAttr.getX(i);
          normDst[di + 1] = normAttr.getY(i);
          normDst[di + 2] = normAttr.getZ(i);
        }
      }
    } else {
      for (let i = 0; i < vCount; i++) {
        const di = baseFloat + i * 3;
        normDst[di] = 0;
        normDst[di + 1] = 1;
        normDst[di + 2] = 0;
      }
    }

    // 2b. Copy UVs if present
    const uvAttr = geo.attributes.uv;
    const baseUv = vOffset * 2;
    if (uvAttr) {
      if (!uvAttr.normalized && uvAttr.array instanceof Float32Array) {
        uvDst.set(uvAttr.array.subarray(0, vCount * 2), baseUv);
      } else {
        for (let i = 0; i < vCount; i++) {
          const di = baseUv + i * 2;
          uvDst[di] = uvAttr.getX(i);
          uvDst[di + 1] = uvAttr.getY(i);
        }
      }
    } else {
      uvDst.fill(0, baseUv, baseUv + vCount * 2);
    }

    // 3. Copy vertex colors / baked AO (default white 1,1,1)
    const colAttr = geo.attributes.color;
    if (colAttr) {
      if (!colAttr.normalized && colAttr.array instanceof Float32Array) {
        colDst.set(colAttr.array.subarray(0, vCount * 3), baseFloat);
      } else {
        for (let i = 0; i < vCount; i++) {
          const di = baseFloat + i * 3;
          colDst[di] = colAttr.getX(i);
          colDst[di + 1] = colAttr.getY(i);
          colDst[di + 2] = colAttr.getZ(i);
        }
      }
    } else {
      colDst.fill(1.0, baseFloat, baseFloat + vCount * 3);
    }

    // 4. Copy or stamp voxelMaterial (Int8)
    const matAttr = geo.attributes.voxelMaterial;
    if (matAttr) {
      if (matAttr.array instanceof Int8Array) {
        matDst.set(matAttr.array.subarray(0, vCount), vOffset);
      } else {
        for (let i = 0; i < vCount; i++) {
          matDst[vOffset + i] = matAttr.array[i];
        }
      }
    } else {
      matDst.fill(chunk.defaultMaterialId ?? 0, vOffset, vOffset + vCount);
    }

    // 5. Copy or stamp lodLevel (Int8)
    const lodAttr = geo.attributes.lodLevel;
    if (lodAttr) {
      if (lodAttr.array instanceof Int8Array) {
        lodDst.set(lodAttr.array.subarray(0, vCount), vOffset);
      } else {
        for (let i = 0; i < vCount; i++) {
          lodDst[vOffset + i] = lodAttr.array[i];
        }
      }
    } else {
      lodDst.fill(chunk.lodLevel ?? 0, vOffset, vOffset + vCount);
    }

    // 6. Offset indices by current vertex offset
    if (srcIdx !== null) {
      const idxArr = srcIdx.array;
      for (let i = 0; i < iCount; i++) {
        idxDst[iOffset + i] = idxArr[i] + vOffset;
      }
    } else {
      for (let i = 0; i < vCount; i++) {
        idxDst[iOffset + i] = vOffset + i;
      }
    }

    return { vCount, iCount };
  }

  private mergeVisibleChunks(): void {
    this._chunkSlots.clear();

    let vOffset = 0;
    let iOffset = 0;
    let totalVerts = 0;
    let totalIndices = 0;
    const headroom = this.slotHeadroomRatio;

    for (let c = 0; c < this.visibleChunks.length; c++) {
      const chunk = this.visibleChunks[c];
      const geo = chunk.geometry;
      const posAttr = geo.attributes.position;
      if (!posAttr || posAttr.count === 0) continue;

      const vCount = posAttr.count;
      const srcIdx = geo.index;
      const iCount = srcIdx !== null ? srcIdx.count : vCount;

      if (vOffset + vCount > this.maxVertexCount || iOffset + iCount > this.maxIndexCount) {
        // Capacity reached — stop merging cleanly without crashing or reallocating
        break;
      }

      const vCap =
        headroom > 1.0
          ? Math.min(Math.ceil(vCount * headroom), this.maxVertexCount - vOffset)
          : vCount;
      // Round index slot capacity up to a multiple of 3 so gl.TRIANGLES stays triangle-aligned across chunks
      const remainingIndices = this.maxIndexCount - iOffset;
      const alignedRemainingIndices = remainingIndices - (remainingIndices % 3);
      let iCap: number;
      if (headroom > 1.0) {
        const rawICap = Math.ceil(iCount * headroom);
        const alignedICap = rawICap + ((3 - (rawICap % 3)) % 3);
        iCap = Math.min(alignedICap, alignedRemainingIndices);
      } else {
        iCap = iCount + ((3 - (iCount % 3)) % 3);
      }

      this._writeChunkToBuffer(chunk, vOffset, iOffset);

      if (iCap > iCount) {
        this._indexArray.fill(0, iOffset + iCount, iOffset + iCap);
      }

      this._chunkSlots.set(chunk, {
        vertexStart: vOffset,
        vertexCapacity: vCap,
        vertexCount: vCount,
        indexStart: iOffset,
        indexCapacity: iCap,
        indexCount: iCount,
      });

      totalVerts += vCount;
      totalIndices += iCount;
      vOffset += vCap;
      iOffset += iCap;
    }

    this._tailVertexOffset = vOffset;
    this._tailIndexOffset = iOffset;
    this.mergedVertexCount = totalVerts;
    this.mergedIndexCount = totalIndices;
    this.mergedGeometry.setDrawRange(0, iOffset);

    // Flag tight GPU sub-ranges for fast bufferSubData uploads
    if (vOffset > 0) {
      this._posAttr.clearUpdateRanges();
      this._posAttr.addUpdateRange(0, vOffset * 3);
      this._posAttr.needsUpdate = true;

      this._normAttr.clearUpdateRanges();
      this._normAttr.addUpdateRange(0, vOffset * 3);
      this._normAttr.needsUpdate = true;

      this._uvAttr.clearUpdateRanges();
      this._uvAttr.addUpdateRange(0, vOffset * 2);
      this._uvAttr.needsUpdate = true;

      this._colorAttr.clearUpdateRanges();
      this._colorAttr.addUpdateRange(0, vOffset * 3);
      this._colorAttr.needsUpdate = true;

      this._matIdAttr.clearUpdateRanges();
      this._matIdAttr.addUpdateRange(0, vOffset);
      this._matIdAttr.needsUpdate = true;

      this._lodAttr.clearUpdateRanges();
      this._lodAttr.addUpdateRange(0, vOffset);
      this._lodAttr.needsUpdate = true;

      this._indexAttr.clearUpdateRanges();
      this._indexAttr.addUpdateRange(0, iOffset);
      this._indexAttr.needsUpdate = true;
    }

    this.dirty = false;
    this.mergeCount++;

    // Snapshot visible chunk list for next-frame change detection
    this._prevVisibleChunks.length = this.visibleChunks.length;
    for (let i = 0; i < this.visibleChunks.length; i++) {
      this._prevVisibleChunks[i] = this.visibleChunks[i];
    }
  }

  /**
   * Frustum-culls chunks, re-merges ONLY if dirty or visible set changed,
   * and optionally issues ONE single draw call via renderer.renderBufferDirect().
   */
  update(
    chunks: BatchableChunk[] | null,
    camera: RenderCameraLike,
    renderer?: WebGLRenderer,
    scene: Scene | null = null,
  ): number {
    const source = chunks ?? this.chunks;
    this.cullChunks(source, camera);

    if (this.dirty || this.hasVisibleSetChanged(this.visibleChunks)) {
      this.mergeVisibleChunks();
    }

    this.drawCallsLastFrame = 0;
    if (renderer !== undefined && this._tailIndexOffset > 0) {
      this.render(renderer, camera, scene);
    }

    return this.visibleChunks.length;
  }

  render(renderer: WebGLRenderer, camera: RenderCameraLike, scene: Scene | null = null): void {
    if (this._tailIndexOffset === 0) {
      this.drawCallsLastFrame = 0;
      return;
    }

    renderer.renderBufferDirect(
      camera,
      scene,
      this.mergedGeometry,
      this.mergedMaterial,
      this.mesh as unknown as RenderableObjectLike,
      null,
    );
    this.drawCallsLastFrame = 1;
  }

  dispose(): void {
    this.mergedGeometry.dispose();
    this.mergedMaterial.dispose();
    this.chunks.length = 0;
    this.visibleChunks.length = 0;
    this._prevVisibleChunks.length = 0;
    this._chunkById.clear();
    this._chunkSlots.clear();
    this._cullPool.length = 0;
    this._cullCandidates.length = 0;
    this._horizonDistMap.clear();
  }
}
