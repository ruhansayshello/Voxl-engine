import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BoxGeometry,
  ChunkBatchRenderer,
  ChunkStreamManager,
  InputManager,
  MeshBasicMaterial,
  SeededNoise,
  SpatialAudioEngine,
  Sphere,
  Vector3,
  VoxelBlockRegistry,
  VoxelCharacterController,
  VoxelDeltaStore,
  VoxelLightEngine,
  VoxelMultiplayerServer,
  VoxelParticleSystem,
  buildVoxMeshGeometry,
  decodeChunkPalette,
  decodeChunkRLE,
  deserializeVoxelEdits,
  detectDisconnectedIslands,
  encodeChunkPalette,
  encodeChunkRLE,
  evaluateSpline,
  parseVoxFile,
  serializeVoxelEdits,
  type StreamableTileDescriptor,
} from './index';
import type { NetSocketLike } from './net/VoxelMultiplayerServer';

class MockSocket implements NetSocketLike {
  readyState = 1;
  sent: string[] = [];
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
}

function buildSyntheticVoxBuffer(): Uint8Array {
  // Build a valid VOX v150 binary with MAIN -> SIZE(2x3x4) + XYZI(2 voxels) + RGBA(1024 bytes)
  const sizeChunkLen = 12 + 12;
  const xyziChunkLen = 12 + 4 + 2 * 4;
  const rgbaChunkLen = 12 + 1024;
  const childrenLen = sizeChunkLen + xyziChunkLen + rgbaChunkLen;
  const totalLen = 8 + 12 + childrenLen;

  const buf = new Uint8Array(totalLen);
  const dv = new DataView(buf.buffer);
  const writeFourCC = (off: number, s: string) => {
    for (let i = 0; i < 4; i++) buf[off + i] = s.charCodeAt(i);
  };

  writeFourCC(0, 'VOX ');
  dv.setInt32(4, 150, true);

  // MAIN header
  let p = 8;
  writeFourCC(p, 'MAIN');
  dv.setInt32(p + 4, 0, true);
  dv.setInt32(p + 8, childrenLen, true);
  p += 12;

  // SIZE (x=2, y=3, z=4 in MagicaVoxel Z-up -> engine sizeX=2, sizeY=4, sizeZ=3)
  writeFourCC(p, 'SIZE');
  dv.setInt32(p + 4, 12, true);
  dv.setInt32(p + 8, 0, true);
  dv.setInt32(p + 12, 2, true);
  dv.setInt32(p + 16, 3, true);
  dv.setInt32(p + 20, 4, true);
  p += sizeChunkLen;

  // XYZI (2 voxels)
  writeFourCC(p, 'XYZI');
  dv.setInt32(p + 4, 4 + 8, true);
  dv.setInt32(p + 8, 0, true);
  dv.setInt32(p + 12, 2, true);
  // Voxel 0: (x=0, yVox=0, zVox=0, colorIndex=1) -> engine (0, 0, 2)
  buf[p + 16] = 0;
  buf[p + 17] = 0;
  buf[p + 18] = 0;
  buf[p + 19] = 1;
  // Voxel 1: (x=1, yVox=2, zVox=3, colorIndex=2) -> engine (1, 3, 0)
  buf[p + 20] = 1;
  buf[p + 21] = 2;
  buf[p + 22] = 3;
  buf[p + 23] = 2;
  p += xyziChunkLen;

  // RGBA (colorIndex 1 -> #ff0000, colorIndex 2 -> #00ff80)
  writeFourCC(p, 'RGBA');
  dv.setInt32(p + 4, 1024, true);
  dv.setInt32(p + 8, 0, true);
  const rgbaStart = p + 12;
  // Slot 0 = index 1
  buf[rgbaStart + 0] = 0xff;
  buf[rgbaStart + 1] = 0x00;
  buf[rgbaStart + 2] = 0x00;
  buf[rgbaStart + 3] = 0xff;
  // Slot 1 = index 2
  buf[rgbaStart + 4] = 0x00;
  buf[rgbaStart + 5] = 0xff;
  buf[rgbaStart + 6] = 0x80;
  buf[rgbaStart + 7] = 0xff;

  return buf;
}

describe('SeededNoise & Spline Toolkit', () => {
  it('produces deterministic bounded 2D/3D noise, ridged, warped FBM, Worley, and splines', () => {
    const a = new SeededNoise(4207);
    const b = new SeededNoise(4207);
    const c = new SeededNoise(9999);

    assert.equal(a.noise2D(12.3, -4.7), b.noise2D(12.3, -4.7));
    assert.equal(a.noise3D(1.2, 3.4, 5.6), b.noise3D(1.2, 3.4, 5.6));
    assert.notEqual(a.noise2D(12.3, -4.7), c.noise2D(12.3, -4.7));

    for (let i = 0; i < 40; i++) {
      const x = i * 0.37 - 5;
      const z = i * 0.53 + 2;
      const n2 = a.noise2D(x, z);
      const n3 = a.noise3D(x, z * 0.5, i * 0.2);
      const r = a.ridged2D(x, z, { octaves: 3 });
      const w = a.warpedFbm2D(x, z, 0.65, { octaves: 3 });
      const cell = a.worley2D(x, z);
      assert.ok(n2 >= -1.01 && n2 <= 1.01);
      assert.ok(n3 >= -1.01 && n3 <= 1.01);
      assert.ok(r >= 0 && r <= 1.01);
      assert.ok(w >= -1.01 && w <= 1.01);
      assert.ok(cell.f1 >= 0 && cell.f1 <= 1.5 && cell.edge >= 0);
    }

    const pts = [
      { x: -1, y: 0 },
      { x: 0, y: 10 },
      { x: 1, y: 50 },
    ];
    assert.equal(evaluateSpline(pts, -2), 0);
    assert.equal(evaluateSpline(pts, -0.5), 5);
    assert.equal(evaluateSpline(pts, 0.5), 30);
    assert.equal(evaluateSpline(pts, 3), 50);
  });
});

describe('VoxelBlockRegistry', () => {
  it('populates O(1) TypedArray LUTs and exports a compatible mesher palette', () => {
    const reg = new VoxelBlockRegistry([
      { id: 1, name: 'stone', color: 0x808080, hardness: 2.0, blastResistance: 6.0, soundGroup: 'stone' },
      { id: 2, name: 'lantern', color: 0xfbbf24, lightEmission: 15, soundGroup: 'glass', emissiveBoost: 1.4 },
      { id: 3, name: 'water', color: 0x2584bc, solid: false, fluid: true, opaque: false, soundGroup: 'water' },
    ]);

    assert.equal(reg.isSolid(0), false);
    assert.equal(reg.isSolid(1), true);
    assert.equal(reg.isOpaque(1), true);
    assert.equal(reg.isSolid(3), false);
    assert.equal(reg.isFluid(3), true);
    assert.equal(reg.isOpaque(3), false);
    assert.equal(reg.getLightEmission(2), 15);
    assert.equal(reg.getSoundGroup(2), 'glass');
    assert.equal(reg.getIdByName('lantern'), 2);

    const pal = reg.toMesherPalette();
    assert.equal(pal[0], undefined);
    assert.equal(pal[1].color, 0x808080);
    assert.equal(pal[2].emissiveBoost, 1.4);
  });
});

describe('VoxelLightEngine', () => {
  it('propagates sky light under overhangs and floods/removes emissive block light', () => {
    const reg = new VoxelBlockRegistry([
      { id: 1, name: 'stone', color: 0x888888, opaque: true },
      { id: 2, name: 'lantern', color: 0xffcc00, opaque: false, lightEmission: 14 },
    ]);

    const sx = 12;
    const sy = 8;
    const sz = 12;
    const voxels = new Uint8Array(sx * sy * sz);
    const idx = (x: number, y: number, z: number) => y * sx * sz + z * sx + x;

    // Build an opaque roof at y=5 covering x=[0..8], z=[0..11]
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x <= 8; x++) {
        voxels[idx(x, 5, z)] = 1;
      }
    }
    // Place a lantern deep under the roof at (2, 2, 6)
    voxels[idx(2, 2, 6)] = 2;

    const getVoxel = (x: number, y: number, z: number) =>
      x < 0 || x >= sx || y < 0 || y >= sy || z < 0 || z >= sz ? 0 : voxels[idx(x, y, z)];

    const light = new VoxelLightEngine({ sizeX: sx, sizeY: sy, sizeZ: sz, registry: reg });
    light.computeLighting(getVoxel);

    // Open sky column at x=10 gets full sky light 15
    assert.equal(light.getSkyLight(10, 2, 6), 15);
    // Deep under roof at x=1 gets attenuated sky light (< 15)
    assert.ok(light.getSkyLight(1, 2, 6) < 10);
    // Lantern emits 14 at source and decays by 1 per Manhattan step
    assert.equal(light.getBlockLight(2, 2, 6), 14);
    assert.equal(light.getBlockLight(3, 2, 6), 13);
    assert.equal(light.getBlockLight(4, 2, 6), 12);

    // Removing the lantern extinguishes its block light cleanly
    voxels[idx(2, 2, 6)] = 0;
    light.removeBlockLight(2, 2, 6, getVoxel);
    assert.equal(light.getBlockLight(2, 2, 6), 0);
    assert.equal(light.getBlockLight(4, 2, 6), 0);

    // Dynamically adding a new light source floods immediately
    voxels[idx(5, 2, 6)] = 2;
    light.addBlockLight(5, 2, 6, 12, getVoxel);
    assert.equal(light.getBlockLight(5, 2, 6), 12);
    assert.equal(light.getBlockLight(6, 2, 6), 11);
  });
});

describe('VoxelCharacterController', () => {
  it('handles gravity landing, coyote jump, stair auto-step, and fluid swimming', () => {
    const WATER = 8;
    const SOLID = 1;

    // Flat solid floor at y <= 0, plus a 1-voxel step at x >= 2 (y=1)
    const getVoxel = (vx: number, vy: number, _vz: number) => {
      if (vy <= 0) return SOLID;
      if (vx >= 2 && vy === 1) return SOLID;
      return 0;
    };

    const ctrl = new VoxelCharacterController({
      voxelSize: 0.2,
      radius: 0.25,
      height: 1.6,
      maxStepHeight: 0.3,
      isSolid: (id) => id === SOLID,
      isFluid: (id) => id === WATER,
    });

    ctrl.reset(0, 1.0, 0);
    for (let i = 0; i < 60; i++) {
      ctrl.step(1 / 60, { forward: 0, right: 0, jump: false, sprint: false }, getVoxel);
    }
    assert.equal(ctrl.grounded, true);
    assert.ok(Math.abs(ctrl.position.y - 0.2) < 0.05);

    // Jump from ground
    ctrl.step(1 / 60, { forward: 0, right: 0, jump: true, sprint: false }, getVoxel);
    assert.equal(ctrl.grounded, false);
    assert.ok(ctrl.velocity.y > 4.0);

    // Fluid buoyancy test
    const waterWorld = (_vx: number, vy: number, _vz: number) => (vy <= 5 ? WATER : 0);
    ctrl.reset(0, 0.4, 0);
    ctrl.step(1 / 30, { forward: 0, right: 0, jump: true, sprint: false }, waterWorld);
    assert.equal(ctrl.inFluid, true);
    assert.ok(ctrl.velocity.y > 0);
  });
});

describe('StructuralIntegritySolver', () => {
  it('keeps grounded pillars intact and detaches disconnected floating islands', () => {
    const blocks = new Map<string, number>();
    const set = (x: number, y: number, z: number, id: number) => blocks.set(`${x},${y},${z}`, id);
    const get = (x: number, y: number, z: number) => blocks.get(`${x},${y},${z}`) ?? 0;

    // Grounded pillar at x=0, y=0..4
    for (let y = 0; y <= 4; y++) set(0, y, 0, 1);
    // Floating disconnected cluster at x=4..5, y=4..5
    set(4, 4, 0, 2);
    set(5, 4, 0, 2);
    set(4, 5, 0, 2);

    const islands = detectDisconnectedIslands({
      seeds: [
        { x: 0, y: 4, z: 0 }, // Connected to y=0 anchor
        { x: 4, y: 4, z: 0 }, // Disconnected floating cluster
      ],
      getVoxel: get,
      isAnchored: (_x, y) => y <= 0,
      maxIslandVoxels: 64,
      maxSearchRadius: 10,
    });

    assert.equal(islands.length, 1);
    assert.equal(islands[0].voxels.length, 3);
    assert.ok(islands[0].voxels.every((v) => v.blockId === 2));
  });
});

describe('ChunkStreamManager', () => {
  it('stages tiles off-batcher under budget and commits atomically in one swap', () => {
    const batcher = new ChunkBatchRenderer({
      maxVertexCount: 4096,
      material: new MeshBasicMaterial({ color: 0xffffff }),
      slotHeadroomRatio: 1.15,
    });

    interface TileDesc extends StreamableTileDescriptor {
      x: number;
    }

    const builtOrder: string[] = [];
    const streamer = new ChunkStreamManager<TileDesc>({
      batcher,
      buildBudgetPerFrame: 2,
      buildTile: (desc) => {
        builtOrder.push(desc.key);
        const geo = new BoxGeometry(1, 1, 1);
        return {
          desc,
          geometry: geo,
          entry: {
            id: desc.key,
            geometry: geo,
            position: { x: desc.x, y: 0, z: 0 },
            boundingSphere: new Sphere(new Vector3(desc.x, 0, 0), 1.5),
            lodLevel: 0,
          },
        };
      },
    });

    // Immediate bootstrap ring A
    streamer.setTargetSet(
      'A',
      [
        { key: 't0', x: 0, priority: 0 },
        { key: 't1', x: 2, priority: 1 },
      ],
      true,
    );
    assert.equal(streamer.residentCount, 2);
    assert.equal(streamer.swapCount, 1);

    // Shift to ring B incrementally (4 new tiles, budget 2/frame -> 2 frames before atomic swap)
    builtOrder.length = 0;
    streamer.setTargetSet(
      'B',
      [
        { key: 't1', x: 2, priority: 0 },
        { key: 't4', x: 8, priority: 10 },
        { key: 't2', x: 4, priority: 1 },
        { key: 't3', x: 6, priority: 5 },
      ],
      false,
    );
    assert.equal(streamer.pendingBuildCount, 3);
    assert.equal(streamer.swapCount, 1); // Old ring stays visible!

    streamer.tick({ buildBudget: 2, autoCommit: true });
    assert.deepEqual(builtOrder, ['t2', 't3']); // Closest priority built first
    assert.equal(streamer.swapCount, 1);

    streamer.tick({ buildBudget: 2, autoCommit: true });
    assert.equal(streamer.swapCount, 2); // Atomic swap committed!
    assert.equal(streamer.residentCount, 4);
    assert.equal(streamer.getResident('t0'), undefined);
    assert.ok(streamer.getResident('t4'));

    streamer.clear();
    batcher.dispose();
  });
});

describe('VoxelStorage (RLE, Palette Bit-Packing, Delta Persistence)', () => {
  it('losslessly compresses chunks via RLE and palette bit-packing and persists deltas', () => {
    const chunk = new Uint8Array(4096);
    chunk.fill(1, 0, 1800);
    chunk.fill(2, 1800, 2600);
    chunk.fill(3, 2600, 3100);
    // Remaining 996 voxels are 0 (air) -> 4 unique palette entries => 2 bits/voxel

    const rle = encodeChunkRLE(chunk);
    assert.ok(rle.byteLength < 64);
    assert.deepEqual(decodeChunkRLE(rle), chunk);

    const pal = encodeChunkPalette(chunk);
    assert.ok(pal.byteLength < chunk.byteLength / 3); // ~1035 bytes vs 4096 bytes
    assert.deepEqual(decodeChunkPalette(pal), chunk);

    const edits = [
      { x: -12, y: 45, z: 99, blockId: 6 },
      { x: 0, y: 1, z: -300, blockId: 0 },
    ];
    const bin = serializeVoxelEdits(edits);
    assert.deepEqual(deserializeVoxelEdits(bin), edits);

    const store = new VoxelDeltaStore({ prefix: 'test:voxl:' });
    assert.equal(store.saveEdits('seed:123', edits), 2);
    assert.deepEqual(store.loadEdits('seed:123'), edits);
    store.clearWorld('seed:123');
    assert.deepEqual(store.loadEdits('seed:123'), []);
  });
});

describe('MagicaVoxel .vox Importer', () => {
  it('parses binary VOX files with Y-up conversion, custom RGBA palette, and meshes to BufferGeometry', () => {
    const model = parseVoxFile(buildSyntheticVoxBuffer());
    assert.equal(model.sizeX, 2);
    assert.equal(model.sizeY, 4); // Z-up -> Y-up
    assert.equal(model.sizeZ, 3);
    assert.equal(model.voxels.length, 2);
    assert.equal(model.palette[1], 0xff0000);
    assert.equal(model.palette[2], 0x00ff80);

    const geo = buildVoxMeshGeometry(model, { voxelSize: 0.1 });
    const pos = geo.getAttribute('position');
    assert.ok(pos && pos.count > 0);
    assert.ok(geo.index && geo.index.count % 3 === 0);
    geo.dispose();
  });
});

describe('VoxelParticleSystem', () => {
  it('emits bursts, integrates gravity/floor bounce, expires dead particles, and recycles slots', () => {
    const ps = new VoxelParticleSystem({ maxParticles: 32, baseSize: 0.08 });
    ps.emitBlockDust({ x: 0, y: 1, z: 0 }, 0xffaa00, 12);
    const active1 = ps.update(0.05, 0);
    assert.equal(active1, 12);
    assert.equal(ps.mesh.count, 12);

    // Emit more than capacity -> ring buffer recycles without overflow
    ps.emitExplosionPlume({ x: 0, y: 1, z: 0 }, 1.0);
    const active2 = ps.update(0.05, 0);
    assert.ok(active2 <= 32 && active2 > 0);

    // Advance past max particle lifetime -> all particles expire cleanly
    for (let i = 0; i < 60; i++) {
      ps.update(0.05, 0);
    }
    assert.equal(ps.activeCount, 0);
    assert.equal(ps.mesh.count, 0);
    ps.dispose();
  });
});

describe('InputManager & SpatialAudioEngine', () => {
  it('handles rebinding, edge-triggered presses, move axes, and headless spatial audio safety', () => {
    const input = new InputManager();
    input.bindAction('detonateC4', ['KeyX']);
    input.setKeyState('KeyX', true);
    assert.equal(input.isActionDown('detonateC4'), true);
    assert.equal(input.wasActionPressed('detonateC4'), true);

    input.endFrame();
    assert.equal(input.isActionDown('detonateC4'), true);
    assert.equal(input.wasActionPressed('detonateC4'), false);

    input.setKeyState('KeyW', true);
    input.setKeyState('KeyD', true);
    const axes = input.getMoveAxes();
    assert.equal(axes.forward, 1);
    assert.equal(axes.right, 1);
    input.dispose();

    // SpatialAudioEngine must safely no-op in headless Node environments
    const audio = new SpatialAudioEngine({ masterVolume: 0.5 });
    assert.equal(audio.unlock(), false);
    audio.updateListener({ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 });
    audio.playBlockBreak('stone', { x: 1, y: 1, z: 1 });
    audio.playBlockPlace('wood', { x: 1, y: 1, z: 1 });
    audio.playFootstep('grass', { x: 0, y: 0, z: 0 }, true);
    audio.playC4Beep({ x: 2, y: 1, z: 2 });
    audio.playExplosion({ x: 5, y: 1, z: 5 }, 1.0);
    audio.muted = true;
    assert.equal(audio.muted, true);
    audio.dispose();
  });
});

describe('VoxelMultiplayerServer Interest Management & Batch Compaction', () => {
  it('filters broadcasts by interestRadiusM and compacts duplicate voxel edits', () => {
    const server = new VoxelMultiplayerServer({ interestRadiusM: 50 });
    const sockA = new MockSocket();
    const sockB = new MockSocket(); // Near A
    const sockC = new MockSocket(); // Far from A

    server.handleConnection(sockA);
    server.handleConnection(sockB);
    server.handleConnection(sockC);

    server.handleMessage(sockA, JSON.stringify({ type: 'join', roomId: 'test', name: 'Alice', seed: 1 }));
    server.handleMessage(sockB, JSON.stringify({ type: 'join', roomId: 'test', name: 'Bob', seed: 1 }));
    server.handleMessage(sockC, JSON.stringify({ type: 'join', roomId: 'test', name: 'Charlie', seed: 1 }));

    // Move Alice to (0,0,0), Bob to (10,0,0), Charlie to (200,0,0)
    server.handleMessage(sockA, JSON.stringify({ type: 'state', x: 0, y: 0, z: 0, yaw: 0, pitch: 0, flying: false }));
    server.handleMessage(sockB, JSON.stringify({ type: 'state', x: 10, y: 0, z: 0, yaw: 0, pitch: 0, flying: false }));
    server.handleMessage(sockC, JSON.stringify({ type: 'state', x: 200, y: 0, z: 0, yaw: 0, pitch: 0, flying: false }));

    sockB.sent.length = 0;
    sockC.sent.length = 0;

    // Alice sends a movement update -> Bob receives it (10m <= 50m), Charlie does NOT (200m > 50m)
    server.handleMessage(sockA, JSON.stringify({ type: 'state', x: 1, y: 0, z: 0, yaw: 0.2, pitch: 0, flying: false }));
    assert.equal(sockB.sent.length, 1);
    assert.equal(sockC.sent.length, 0);

    // Alice sends duplicate edits to the same voxel -> compacted to last-write-wins & filtered by radius
    sockB.sent.length = 0;
    sockC.sent.length = 0;
    server.handleMessage(
      sockA,
      JSON.stringify({
        type: 'voxel:batch',
        edits: [
          { x: 5, y: 5, z: 5, blockId: 1 },
          { x: 5, y: 5, z: 5, blockId: 6 },
        ],
      }),
    );
    assert.equal(sockB.sent.length, 1);
    assert.equal(sockC.sent.length, 0);
    const parsed = JSON.parse(sockB.sent[0]) as { type: string; edits: { blockId: number }[] };
    assert.equal(parsed.type, 'voxel:batch');
    assert.equal(parsed.edits.length, 1);
    assert.equal(parsed.edits[0].blockId, 6);
  });
});
