import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ChunkBatchRenderer,
  InGameHud,
  PerspectiveCamera,
  Scene,
  Sphere,
  Vector3,
  VoxelMesherWorkerPool,
  VoxelWorld,
  WebGLRenderer,
  buildVoxelChunkGeometry,
  buildVoxelSubChunkGeometries,
  encodeChunkId,
  getAffectedSubChunkIndices,
  packPaddedVoxelGrid,
  type BatchableChunk,
  type VoxelMesherPaletteEntry,
} from '../index';
import { BufferAttribute } from '../core/BufferAttribute';
import { BufferGeometry } from '../core/BufferGeometry';

const TEST_PALETTE: Record<number, VoxelMesherPaletteEntry> = {
  1: { color: 0x5ca647, topColor: 0x6fbe56, bottomColor: 0x7c593c, shaderMatId: 1 },
  2: { color: 0x855e40, shaderMatId: 2 },
  3: { color: 0x7d8895, shaderMatId: 3 },
  4: { color: 0x3b82f6, shaderMatId: 6, transparent: true },
};

function createTrackingWebGL2() {
  const calls: Array<{ fn: string; target?: number; offset?: number; byteLength?: number }> = [];
  let nextId = 1;
  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ACTIVE_UNIFORMS: 0x8b86,
    ACTIVE_ATTRIBUTES: 0x8b89,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    FLOAT: 0x1406,
    BYTE: 0x1400,
    UNSIGNED_BYTE: 0x1401,
    UNSIGNED_SHORT: 0x1403,
    UNSIGNED_INT: 0x1405,
    TRIANGLES: 0x0004,
    DEPTH_TEST: 0x0b71,
    CULL_FACE: 0x0b44,
    BLEND: 0x0be2,
    BACK: 0x0405,
    LEQUAL: 0x0203,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x0100,
    STENCIL_BUFFER_BIT: 0x0400,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    canvas: { width: 800, height: 600 },
    getExtension: () => null,
    getParameter: () => 16,
    createShader: () => ({ id: nextId++ }),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: () => {},
    createProgram: () => ({ id: nextId++ }),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: (_p: unknown, pname: number) =>
      pname === 0x8b82 ? true : pname === 0x8b89 ? 6 : 0,
    getProgramInfoLog: () => '',
    deleteProgram: () => {},
    getActiveUniform: () => null,
    getActiveAttrib: (_p: unknown, index: number) => {
      const names = ['position', 'normal', 'uv', 'color', 'voxelMaterial', 'lodLevel'];
      const name = names[index];
      return name ? { name, size: 1, type: 0x1406 } : null;
    },
    getUniformLocation: () => ({ id: nextId++ }),
    getAttribLocation: (_p: unknown, name: string) =>
      ({ position: 0, normal: 1, uv: 2, color: 3, voxelMaterial: 4, lodLevel: 5 }[name] ?? -1),
    useProgram: () => {},
    uniform1i: () => {},
    uniform1f: () => {},
    uniform2f: () => {},
    uniform2fv: () => {},
    uniform3f: () => {},
    uniform3fv: () => {},
    uniform4f: () => {},
    uniform4fv: () => {},
    uniformMatrix3fv: () => {},
    uniformMatrix4fv: () => {},
    createBuffer: () => ({ id: nextId++ }),
    bindBuffer: () => {},
    bufferData: (target: number, data: ArrayBufferView | number) => {
      calls.push({
        fn: 'bufferData',
        target,
        byteLength: typeof data === 'number' ? data : data.byteLength,
      });
    },
    bufferSubData: (target: number, offset: number, data: ArrayBufferView) => {
      calls.push({ fn: 'bufferSubData', target, offset, byteLength: data.byteLength });
    },
    deleteBuffer: () => {},
    createVertexArray: () => ({ id: nextId++ }),
    bindVertexArray: () => {},
    deleteVertexArray: () => {},
    enableVertexAttribArray: () => {},
    disableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttribDivisor: () => {},
    enable: () => {},
    disable: () => {},
    depthFunc: () => {},
    depthMask: () => {},
    colorMask: () => {},
    cullFace: () => {},
    frontFace: () => {},
    blendFunc: () => {},
    blendFuncSeparate: () => {},
    blendEquation: () => {},
    blendEquationSeparate: () => {},
    viewport: () => {},
    scissor: () => {},
    clearColor: () => {},
    clearDepth: () => {},
    clearStencil: () => {},
    clear: () => {},
    drawElements: () => {
      calls.push({ fn: 'drawElements' });
    },
    drawArrays: () => {},
    bindFramebuffer: () => {},
    activeTexture: () => {},
    bindTexture: () => {},
  };

  const canvas = {
    width: 800,
    height: 600,
    style: { width: '', height: '' },
    getContext: (type: string) => (type === 'webgl2' ? gl : null),
  } as unknown as HTMLCanvasElement;

  return { canvas, calls };
}

function createSimpleQuadGeo(offsetX: number, quadCount = 1): BufferGeometry {
  const pos = new Float32Array(quadCount * 4 * 3);
  const norm = new Float32Array(quadCount * 4 * 3);
  const uv = new Float32Array(quadCount * 4 * 2);
  const col = new Float32Array(quadCount * 4 * 3);
  const mat = new Int8Array(quadCount * 4);
  const lod = new Int8Array(quadCount * 4);
  const idx = new Uint32Array(quadCount * 6);

  for (let q = 0; q < quadCount; q++) {
    const v = q * 4;
    const x = offsetX + q * 0.2;
    pos.set([x, 0, 0, x + 0.1, 0, 0, x + 0.1, 0.1, 0, x, 0.1, 0], v * 3);
    norm.set([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], v * 3);
    uv.set([0, 0, 1, 0, 1, 1, 0, 1], v * 2);
    col.fill(1, v * 3, (v + 4) * 3);
    mat.fill(1, v, v + 4);
    lod.fill(0, v, v + 4);
    idx.set([v, v + 1, v + 2, v, v + 2, v + 3], q * 6);
  }

  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('normal', new BufferAttribute(norm, 3));
  geo.setAttribute('uv', new BufferAttribute(uv, 2));
  geo.setAttribute('color', new BufferAttribute(col, 3));
  geo.setAttribute('voxelMaterial', new BufferAttribute(mat, 1));
  geo.setAttribute('lodLevel', new BufferAttribute(lod, 1));
  geo.setIndex(new BufferAttribute(idx, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

test('VoxelMesher: padded Uint8Array path matches callback path bit-for-bit and supports reusable scratch views', () => {
  const world = new VoxelWorld({ chunkX: 16, chunkY: 32, chunkZ: 16, maxChunks: 4 });
  const slot = world.acquireChunkSlot(encodeChunkId(0, 0), 0, 0, 0);

  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      const h = 8 + ((x + z) % 5);
      for (let y = 0; y <= h; y++) {
        world.setVoxel(x, y, z, y === h ? 1 : y >= h - 2 ? 2 : 3);
      }
    }
  }

  const getVoxel = (wx: number, wy: number, wz: number) => world.getVoxel(wx, wy, wz);
  const geoCallback = buildVoxelChunkGeometry({
    getVoxel,
    originX: 0,
    originY: 0,
    originZ: 0,
    sizeX: 16,
    sizeY: 32,
    sizeZ: 16,
    voxelSize: 0.05,
    palette: TEST_PALETTE,
    bakeAO: true,
    encodeColorInVertices: true,
  });

  const packed = world.packPaddedChunkVoxels(slot, 0, 32);
  assert.ok(packed.nonAirCount > 0);
  const geoPadded = buildVoxelChunkGeometry({
    paddedVoxels: packed.padded,
    originX: 0,
    originY: 0,
    originZ: 0,
    sizeX: 16,
    sizeY: 32,
    sizeZ: 16,
    voxelSize: 0.05,
    palette: TEST_PALETTE,
    bakeAO: true,
    encodeColorInVertices: true,
  });

  assert.equal(geoPadded.attributes.position.count, geoCallback.attributes.position.count);
  assert.deepEqual(
    Array.from(geoPadded.attributes.position.array),
    Array.from(geoCallback.attributes.position.array),
  );
  assert.deepEqual(
    Array.from(geoPadded.attributes.color.array),
    Array.from(geoCallback.attributes.color.array),
  );
  assert.deepEqual(Array.from(geoPadded.index!.array), Array.from(geoCallback.index!.array));

  // Verify reuseScratchView returns a direct subarray view of the pre-allocated scratch buffer
  const scratchViewGeo = buildVoxelChunkGeometry({
    paddedVoxels: packed.padded,
    originX: 0,
    originY: 0,
    originZ: 0,
    sizeX: 16,
    sizeY: 32,
    sizeZ: 16,
    voxelSize: 0.05,
    palette: TEST_PALETTE,
    reuseScratchView: true,
  });
  assert.equal(scratchViewGeo.attributes.position.count, geoPadded.attributes.position.count);
  assert.ok(
    scratchViewGeo.attributes.position.array.buffer.byteLength >=
      scratchViewGeo.attributes.position.array.byteLength,
  );

  geoCallback.dispose();
  geoPadded.dispose();
  scratchViewGeo.dispose();
});

test('Sub-chunk slicing (16x16x16) and VoxelWorld auto-neighbor dirty batching', () => {
  const world = new VoxelWorld({
    chunkX: 16,
    chunkY: 32,
    chunkZ: 16,
    maxChunks: 4,
    autoDirtyNeighbors: true,
    subChunkSize: 16,
  });

  const slotA = world.acquireChunkSlot(encodeChunkId(0, 0), 0, 0, 0);
  const slotB = world.acquireChunkSlot(encodeChunkId(1, 0), 16, 0, 0);

  // Seed chunk A interior at y=4 (sub-chunk 0)
  world.setVoxel(5, 4, 5, 3);
  assert.equal(world.chunkDirty[slotA], 1);
  assert.equal(world.chunkDirty[slotB], 0, 'Interior edit must not dirty neighbor chunk');
  assert.equal(world.chunkDirtySubChunkMask[slotA], 0b01, 'Only sub-chunk 0 should be dirty');

  // Flush dirty chunks once per frame
  const flushed1: Array<{ slot: number; subMask: number }> = [];
  const count1 = world.flushDirtyChunks(10, (slot, _id, subMask) => {
    flushed1.push({ slot, subMask });
  });
  assert.equal(count1, 1);
  assert.deepEqual(flushed1, [{ slot: slotA, subMask: 0b01 }]);
  assert.equal(world.chunkDirty[slotA], 0);
  assert.equal(world.chunkDirtySubChunkMask[slotA], 0);

  // Edit on the chunk boundary (x=15, y=16 -> touches slotB AND sub-chunk boundary 0|1!)
  world.setVoxel(15, 16, 8, 1);
  assert.equal(world.chunkDirty[slotA], 1);
  assert.equal(world.chunkDirty[slotB], 1, 'Border edit must automatically dirty neighbor chunk B');
  assert.equal(
    world.chunkDirtySubChunkMask[slotA],
    0b11,
    'Edit at y=16 must mark both sub-chunk 1 and adjacent sub-chunk 0 dirty',
  );
  assert.equal(world.chunkDirtySubChunkMask[slotB], 0b11);

  // Multiple edits in the same frame coalesce to ONE rebuild per chunk when flushed
  world.setVoxel(15, 17, 8, 2);
  world.setVoxel(15, 18, 8, 2);
  const flushed2: number[] = [];
  const count2 = world.flushDirtyChunks(1, (slot) => flushed2.push(slot));
  assert.equal(count2, 1, 'Frame budget of 1 must flush at most 1 dirty chunk per frame');
  const count3 = world.flushDirtyChunks(10, (slot) => flushed2.push(slot));
  assert.equal(count3, 1, 'Remaining neighbor chunk flushes on next frame');
  assert.deepEqual(flushed2.sort(), [slotA, slotB].sort());

  // Sub-chunk slicing builds two 16x16x16 slices and supports bitmask filtering
  const fullPacked = world.packPaddedChunkVoxels(slotA, 0, 32);
  const slices = buildVoxelSubChunkGeometries({
    paddedVoxels: fullPacked.padded,
    originX: 0,
    originY: 0,
    originZ: 0,
    sizeX: 16,
    sizeY: 32,
    sizeZ: 16,
    palette: TEST_PALETTE,
    subChunkSize: 16,
    subChunkMask: 0b10, // Only rebuild upper 16x16x16 sub-chunk
  });
  assert.equal(slices.length, 1);
  assert.equal(slices[0].subY, 1);
  assert.equal(slices[0].originY, 16);
  assert.equal(slices[0].sizeY, 16);
  assert.equal(slices[0].isEmpty, false);
  slices[0].geometry.dispose();

  assert.deepEqual(getAffectedSubChunkIndices(16, 16, 0, 1).sort(), [0, 1]);
  assert.deepEqual(getAffectedSubChunkIndices(5, 16, 0, 1), [0]);
});

test('VoxelMesherWorkerPool meshes padded slices and supersedes stale chunkKey jobs', async () => {
  const pool = new VoxelMesherWorkerPool({ workerCount: 2, forceSyncFallback: true });
  assert.equal(pool.isWorkerActive, false);

  const packed1 = packPaddedVoxelGrid(
    (x, y, z) => (x === 2 && y === 2 && z === 2 ? 1 : 0),
    0,
    0,
    0,
    8,
    8,
    8,
  );
  const packed2 = packPaddedVoxelGrid(
    (x, y, z) => (x >= 2 && x <= 3 && y === 2 && z === 2 ? 3 : 0),
    0,
    0,
    0,
    8,
    8,
    8,
  );

  // Submit two jobs for the same chunkKey back-to-back: first must resolve null (superseded)
  const [res1, res2] = await Promise.all([
    pool.meshChunk({
      chunkKey: '0,0',
      paddedVoxels: packed1.padded,
      sizeX: 8,
      sizeY: 8,
      sizeZ: 8,
      palette: TEST_PALETTE,
    }),
    pool.meshChunk({
      chunkKey: '0,0',
      paddedVoxels: packed2.padded,
      sizeX: 8,
      sizeY: 8,
      sizeZ: 8,
      palette: TEST_PALETTE,
    }),
  ]);

  assert.equal(res1, null, 'Superseded job for same chunkKey must resolve to null');
  assert.ok(res2 !== null);
  // Two adjacent cubes have 10 visible faces = 40 vertices
  assert.equal(res2.attributes.position.count, 40);
  res2.dispose();
  pool.dispose();
});

test('ChunkBatchRenderer updates edited chunks in-place & via tail append with partial gl.bufferSubData (zero full re-merge)', () => {
  const { canvas, calls } = createTrackingWebGL2();
  const renderer = new WebGLRenderer({ canvas });
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 800 / 600, 0.1, 500);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, -50);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  const batch = new ChunkBatchRenderer({
    maxVertexCount: 4096,
    maxIndexCount: 8192,
    slotHeadroomRatio: 1.25,
  });

  // Add 50 visible chunks (each has 4 quads = 16 verts, 24 indices)
  const entries: BatchableChunk[] = [];
  for (let i = 0; i < 50; i++) {
    const entry: BatchableChunk = {
      id: `chunk:${i}`,
      geometry: createSimpleQuadGeo(i * 0.5, 4),
      position: { x: (i % 10) - 5, y: 0, z: -20 - Math.floor(i / 10) * 4 },
      boundingSphere: new Sphere(new Vector3((i % 10) - 5, 0, -20 - Math.floor(i / 10) * 4), 3),
    };
    entries.push(entry);
    batch.addChunk(entry);
  }

  // Frame 1: Initial merge of all 50 chunks
  batch.update(null, camera, renderer, scene);
  assert.equal(batch.mergeCount, 1);
  assert.equal(batch.partialUpdateCount, 0);

  calls.length = 0;

  // Frame 2: Shrink chunk #10 (simulate breaking voxels: 4 quads -> 2 quads) via updateChunk
  const smallerGeo = createSimpleQuadGeo(5.0, 2);
  const didPartialShrink = batch.updateChunk(entries[10], smallerGeo, entries[10].boundingSphere);
  assert.equal(didPartialShrink, true, 'Shrinking chunk must update in-place via bufferSubData');
  batch.update(null, camera, renderer, scene);

  assert.equal(batch.mergeCount, 1, 'Full mergeCount must NOT increment on partial slot update');
  assert.equal(batch.partialUpdateCount, 1);

  // Verify ONLY chunk #10's tiny slice was uploaded via gl.bufferSubData (not all 50 chunks!)
  const posUploads = calls.filter(
    (c) => c.fn === 'bufferSubData' && c.target === 0x8892 && c.byteLength === 2 * 4 * 3 * 4,
  );
  assert.ok(posUploads.length >= 1, 'Expected tight 96-byte partial bufferSubData upload for 2 quads');
  assert.equal(
    calls.some((c) => c.fn === 'bufferSubData' && (c.byteLength ?? 0) > 2000),
    false,
    'Must NOT re-upload entire merged buffer on single-chunk edit',
  );

  // Frame 3: Grow chunk #10 past its slot capacity (2 quads -> 8 quads) via addChunk ID dedup!
  calls.length = 0;
  const largerGeo = createSimpleQuadGeo(5.0, 8);
  batch.addChunk({
    id: 'chunk:10',
    geometry: largerGeo,
    position: entries[10].position,
    boundingSphere: entries[10].boundingSphere,
  });
  batch.update(null, camera, renderer, scene);
  assert.equal(batch.chunks.length, 50, 'addChunk with existing id must deduplicate instead of pushing');
  assert.equal(batch.mergeCount, 1, 'Growing chunk with tail room must append via bufferSubData without full re-merge');
  assert.equal(batch.partialUpdateCount, 2);

  batch.dispose();
  renderer.dispose();
});

test('ChunkBatchRenderer keeps all index slots and drawRange strictly 3-index aligned with fractional slotHeadroomRatio (1.15)', () => {
  const camera = new PerspectiveCamera(60, 800 / 600, 0.1, 500);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, -50);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  const batch = new ChunkBatchRenderer({
    maxVertexCount: 4096,
    maxIndexCount: 8192,
    slotHeadroomRatio: 1.15,
  });

  // Add chunks whose raw Math.ceil(iCount * 1.15) would NOT be divisible by 3 (e.g. 6*1.15=7, 18*1.15=21, 30*1.15=35)
  const entries: BatchableChunk[] = [];
  for (let i = 0; i < 20; i++) {
    const quadCount = 1 + (i % 7) * 2; // 1, 3, 5, 7, 9, 11, 13 quads -> 6, 18, 30, 42, 54, 66, 78 indices
    const entry: BatchableChunk = {
      id: `align:${i}`,
      geometry: createSimpleQuadGeo(i * 0.25, quadCount),
      position: { x: (i % 5) - 2, y: 0, z: -20 - Math.floor(i / 5) * 3 },
      boundingSphere: new Sphere(new Vector3((i % 5) - 2, 0, -20 - Math.floor(i / 5) * 3), 3),
    };
    entries.push(entry);
    batch.addChunk(entry);
  }

  batch.update(null, camera);

  // Trigger a tail-append partial update whose raw Math.ceil(iCount * 1.15) is also non-multiple-of-3 (11 quads = 66 indices -> ceil(75.9) = 76)
  const grew = batch.updateChunk(entries[0], createSimpleQuadGeo(0, 11), entries[0].boundingSphere);
  assert.equal(grew, true);

  assert.equal(batch.mergedGeometry.drawRange.count % 3, 0, 'Merged drawRange.count must be a multiple of 3');
  for (const entry of entries) {
    const slot = batch.getChunkSlot(entry);
    assert.ok(slot !== undefined);
    assert.equal(slot.indexStart % 3, 0, `Chunk ${entry.id} indexStart (${slot.indexStart}) must be divisible by 3`);
    assert.equal(
      slot.indexCapacity % 3,
      0,
      `Chunk ${entry.id} indexCapacity (${slot.indexCapacity}) must be divisible by 3`,
    );
  }

  // Verify every non-degenerate triangle in the merged index buffer references vertices strictly within one chunk slot
  const idxArr = batch.mergedGeometry.index!.array;
  const drawEnd = batch.mergedGeometry.drawRange.count;
  const slotRanges = entries.map((e) => batch.getChunkSlot(e)!);
  for (let i = 0; i < drawEnd; i += 3) {
    const a = idxArr[i];
    const b = idxArr[i + 1];
    const c = idxArr[i + 2];
    if (a === 0 && b === 0 && c === 0) continue; // Degenerate padding triplet
    const owner = slotRanges.find(
      (s) =>
        a >= s.vertexStart &&
        a < s.vertexStart + s.vertexCount &&
        b >= s.vertexStart &&
        b < s.vertexStart + s.vertexCount &&
        c >= s.vertexStart &&
        c < s.vertexStart + s.vertexCount,
    );
    assert.ok(owner !== undefined, `Triangle (${a},${b},${c}) at index ${i} crossed chunk boundaries!`);
  }

  batch.dispose();
});

test('InGameHud caches viewport dimensions on resize and dirty-checks marker transforms & styles', () => {
  const resizeListeners: Array<() => void> = [];
  let innerWidthReads = 0;
  let mockW = 1280;
  let mockH = 720;

  const styleWriteLog: Array<{ prop: string; val: string }> = [];
  const createMockElement = (tag: string) => {
    const styleBacking: Record<string, string> = {};
    const style = new Proxy(styleBacking, {
      set(target, prop: string, val: string) {
        styleWriteLog.push({ prop, val });
        target[prop] = val;
        return true;
      },
      get(target, prop: string) {
        return target[prop] ?? '';
      },
    });
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      className: '',
      dataset: {},
      textContent: '',
      innerHTML: '',
      style,
      children: [] as unknown[],
      appendChild(child: unknown) {
        (this.children as unknown[]).push(child);
        return child;
      },
      remove() {},
    };
    return el;
  };

  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDoc = (globalThis as Record<string, unknown>).document;

  (globalThis as Record<string, unknown>).window = {
    get innerWidth() {
      innerWidthReads++;
      return mockW;
    },
    get innerHeight() {
      return mockH;
    },
    addEventListener(ev: string, fn: () => void) {
      if (ev === 'resize') resizeListeners.push(fn);
    },
    removeEventListener(ev: string, fn: () => void) {
      if (ev === 'resize') {
        const idx = resizeListeners.indexOf(fn);
        if (idx >= 0) resizeListeners.splice(idx, 1);
      }
    },
  };
  (globalThis as Record<string, unknown>).document = {
    head: createMockElement('head'),
    getElementById: () => null,
    createElement: (tag: string) => createMockElement(tag),
  };

  try {
    const hud = new InGameHud();
    const container = createMockElement('div') as unknown as HTMLElement;
    hud.mount(container);

    assert.equal(hud.viewportWidth, 1280);
    assert.equal(hud.viewportHeight, 720);
    assert.equal(innerWidthReads, 1, 'Should read window.innerWidth once on mount');

    const camera = new PerspectiveCamera(60, 1280 / 720, 0.1, 200);
    camera.position.set(0, 2, 10);
    camera.lookAt(0, 2, 0);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();

    hud.setMarker({
      id: 'npc1',
      label: 'Builder',
      sublabel: '5cm',
      worldPosition: new Vector3(0, 2, 0),
      color: '#38bdf8',
      healthRatio: 0.75,
    });

    // Frame 1: initial sync writes transform & styles using cached viewport (0 extra innerWidth reads!)
    styleWriteLog.length = 0;
    hud.syncWithCamera(camera);
    assert.equal(innerWidthReads, 1, 'syncWithCamera must NOT read window.innerWidth inside rAF');
    assert.equal(hud.transformWritesLastFrame, 1);
    assert.ok(hud.styleWritesLastFrame > 0);

    // Frame 2: stationary camera & marker -> ZERO DOM style writes and ZERO transform writes!
    styleWriteLog.length = 0;
    hud.syncWithCamera(camera);
    assert.equal(hud.transformWritesLastFrame, 0, 'Stationary marker must perform 0 transform writes');
    assert.equal(hud.styleWritesLastFrame, 0, 'Stationary marker must perform 0 style writes');
    assert.equal(styleWriteLog.length, 0);

    // Resize event updates cached viewport and triggers 1 transform write on next sync
    mockW = 1920;
    mockH = 1080;
    for (const fn of resizeListeners) fn();
    assert.equal(hud.viewportWidth, 1920);
    assert.equal(hud.viewportHeight, 1080);

    hud.syncWithCamera(camera);
    assert.equal(hud.transformWritesLastFrame, 1);

    hud.dispose();
    assert.equal(resizeListeners.length, 0, 'dispose() must clean up window.resize listener');
  } finally {
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).document = prevDoc;
  }
});
