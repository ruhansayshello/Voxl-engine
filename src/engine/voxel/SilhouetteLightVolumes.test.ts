import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AdditiveBlending,
  GodRayShaftMesh,
  SilhouetteLightVolumes,
  Vector3,
  VoxelWorld,
  detectOpeningSilhouettes,
  encodeChunkId,
  projectOpeningLightVolumes,
} from '../index';

const BLOCK_AIR = 0;
const BLOCK_STONE = 3;
const BLOCK_STAINED_GLASS_AMBER = 6;
const BLOCK_STAINED_GLASS_CYAN = 7;

function createEnclosedRoomWorld(): VoxelWorld {
  const world = new VoxelWorld({
    chunkX: 16,
    chunkY: 16,
    chunkZ: 16,
    maxChunks: 4,
  });
  world.acquireChunkSlot(encodeChunkId(0, 0), 0, 0, 0);

  // Build an enclosed hollow stone room from x = 3..12, y = 0..6, z = 3..12
  // Floor at y = 0, roof at y = 6, walls at x=3, x=12, z=3, z=12
  for (let y = 0; y <= 6; y++) {
    for (let z = 3; z <= 12; z++) {
      for (let x = 3; x <= 12; x++) {
        const isBoundary =
          y === 0 || y === 6 || x === 3 || x === 12 || z === 3 || z === 12;
        if (isBoundary) {
          world.setVoxel(x, y, z, BLOCK_STONE);
        }
      }
    }
  }

  return world;
}

test('SilhouetteLightVolumes: extracts roof breaches, doorways, and stained-glass openings with merged perimeter edges', () => {
  const world = createEnclosedRoomWorld();

  // 1. Blow open a 2x2 C4 roof breach at (x = 6..7, y = 6, z = 6..7)
  world.setVoxel(6, 6, 6, BLOCK_AIR);
  world.setVoxel(7, 6, 6, BLOCK_AIR);
  world.setVoxel(6, 6, 7, BLOCK_AIR);
  world.setVoxel(7, 6, 7, BLOCK_AIR);

  // 2. Place a 1x2 stained-glass window in the roof at (x = 9, y = 6, z = 6..7)
  world.setVoxel(9, 6, 6, BLOCK_STAINED_GLASS_AMBER);
  world.setVoxel(9, 6, 7, BLOCK_STAINED_GLASS_AMBER);

  // 3. Carve a doorway in the sun-facing +X east wall at (x = 12, y = 1..2, z = 8)
  world.setVoxel(12, 1, 8, BLOCK_AIR);
  world.setVoxel(12, 2, 8, BLOCK_AIR);

  const sunDir = new Vector3(0.45, 0.82, 0.35).normalize();
  const result = detectOpeningSilhouettes({
    originX: 2,
    originY: 0,
    originZ: 2,
    sizeX: 12,
    sizeY: 10,
    sizeZ: 12,
    getVoxel: (x, y, z) => world.getVoxel(x, y, z),
    isTranslucent: (id) =>
      id === BLOCK_STAINED_GLASS_AMBER || id === BLOCK_STAINED_GLASS_CYAN,
    getTranslucentColor: (id) =>
      id === BLOCK_STAINED_GLASS_AMBER ? 0xf59e0b : 0x38bdf8,
    sunColor: 0xfff3d1,
    sunDirection: sunDir,
  });

  const breachCells = result.cells.filter((c) => c.kind === 'breach');
  const glassCells = result.cells.filter((c) => c.kind === 'translucent');
  const doorwayCells = result.cells.filter((c) => c.kind === 'doorway');

  assert.equal(breachCells.length, 4, 'Expected 4 roof breach cells for 2x2 C4 hole');
  assert.equal(glassCells.length, 2, 'Expected 2 translucent stained-glass opening cells');
  assert.equal(doorwayCells.length, 2, 'Expected 2 doorway opening cells in sun-facing east wall');

  // The 2x2 C4 roof breach must merge its 8 unit perimeter edges into exactly 4 segments of length 2
  const breachEdges = result.perimeterEdges.filter((e) => e.kind === 'breach');
  assert.equal(breachEdges.length, 4, '2x2 roof breach perimeter must merge into 4 collinear segments');
  for (const edge of breachEdges) {
    assert.equal(edge.mergedUnitCount, 2, 'Each side of the 2x2 roof breach must merge 2 unit edges');
  }
});

test('SilhouetteLightVolumes: extrudes GodRayShaftMesh sunbeams, colored floor light patches, and 1-bounce fake GI cards', () => {
  const world = createEnclosedRoomWorld();

  // Place a colored stained-glass skylight at (x = 7..8, y = 6, z = 7..8)
  for (let z = 7; z <= 8; z++) {
    for (let x = 7; x <= 8; x++) {
      world.setVoxel(x, 6, z, BLOCK_STAINED_GLASS_CYAN);
    }
  }

  const sunDir = new Vector3(0.25, 0.92, 0.2).normalize();
  const detected = detectOpeningSilhouettes({
    originX: 2,
    originY: 0,
    originZ: 2,
    sizeX: 12,
    sizeY: 10,
    sizeZ: 12,
    getVoxel: (x, y, z) => world.getVoxel(x, y, z),
    isTranslucent: (id) => id === BLOCK_STAINED_GLASS_CYAN,
    getTranslucentColor: () => 0x38bdf8,
    sunDirection: sunDir,
  });

  const projected = projectOpeningLightVolumes({
    cells: detected.cells,
    perimeterEdges: detected.perimeterEdges,
    sunDirection: sunDir,
    getVoxel: (x, y, z) => world.getVoxel(x, y, z),
    isTranslucent: (id) => id === BLOCK_STAINED_GLASS_CYAN,
    maxRayDistance: 24,
  });

  assert.equal(projected.shaftQuads.length, 4, '2x2 skylight must extrude 4 sunbeam side-wall quads');
  assert.equal(projected.lightPatches.length, 1, '2x2 skylight must project 1 merged floor light patch');
  assert.equal(projected.bounceCards.length, 1, 'Sunlit floor patch must spawn 1 upward-facing 1-bounce GI card');

  // Floor voxel is at wy = 0 -> top surface is at y = 1.0
  for (const shaft of projected.shaftQuads) {
    assert.ok(Math.abs(shaft.floorStart.y - 1.0) < 1e-3, 'Sunbeam shaft must hit interior floor at y = 1.0');
    assert.ok(shaft.extrudeDistStart > 4.0, 'Sunbeam shaft must record positive ray travel distance');
    assert.equal(shaft.color.getHex(), 0x38bdf8, 'Sunbeam shaft must inherit stained-glass cyan color');
  }

  const patch = projected.lightPatches[0];
  assert.equal(patch.color.getHex(), 0x38bdf8, 'Projected floor patch must inherit stained-glass color');
  assert.ok(Math.abs(patch.center.y - 1.0) < 0.05, 'Projected light patch must sit on interior floor');

  const bounce = projected.bounceCards[0];
  assert.equal(bounce.normal.y, 1, '1-bounce fake GI card must face upward (normal = (0, 1, 0))');
  assert.ok(bounce.center.y > patch.center.y, '1-bounce GI card must hover slightly above sunlit floor patch');
  assert.equal(bounce.color.getHex(), 0x38bdf8, '1-bounce GI card must carry tinted floor patch color');
});

test('SilhouetteLightVolumes: batches into 1-2 draw calls, animates uTime dust motes, and rebuilds only on voxel/sun events', () => {
  const world = createEnclosedRoomWorld();

  const sunDir = new Vector3(0.3, 0.9, 0.25).normalize();
  const volumes = new SilhouetteLightVolumes({
    getVoxel: (x, y, z) => world.getVoxel(x, y, z),
    isTranslucent: (id) => id === BLOCK_STAINED_GLASS_AMBER,
    getTranslucentColor: () => 0xf59e0b,
    sunDirection: sunDir,
    sunAngleThreshold: 0.02,
    preset: 'balanced',
  });

  assert.ok(volumes.shaftMesh instanceof GodRayShaftMesh);
  assert.equal(volumes.shaftMaterial.depthWrite, false);
  assert.equal(volumes.shaftMaterial.blending, AdditiveBlending);
  assert.ok(
    volumes.shaftMaterial.fragmentShader.includes('fresnelFade') &&
      volumes.shaftMaterial.fragmentShader.includes('uTime'),
    'GodRayShaftMesh shader must include Fresnel edge fade and uTime dust-mote shimmer',
  );
  assert.equal(volumes.bounceMaterial.depthWrite, false);
  assert.equal(volumes.bounceMaterial.polygonOffset, true);

  volumes.registerSlice('room-slice', {
    originX: 2,
    originY: 0,
    originZ: 2,
    sizeX: 12,
    sizeY: 10,
    sizeZ: 12,
  });

  // Closed room initially has 0 openings -> 0 active draw calls
  assert.equal(volumes.update(sunDir, 0), true);
  assert.equal(volumes.openingCount, 0);
  assert.equal(volumes.drawCallCount, 0);

  // Static frame with time update advances uTime for dust motes without rebuilding geometry
  assert.equal(volumes.update(sunDir, 1.5), false);
  assert.equal(volumes.rebuildsLastUpdate, 0);
  assert.equal(volumes.shaftMaterial.uniforms.uTime.value, 1.5);

  // Simulate C4 blowing a 2x2 hole in the roof at (x = 7..8, y = 6, z = 7..8)
  for (let z = 7; z <= 8; z++) {
    for (let x = 7; x <= 8; x++) {
      world.setVoxel(x, 6, z, BLOCK_AIR);
      volumes.enqueueBrokenVoxel(x, 6, z);
    }
  }

  // Next update rebuilds the dirty slice and activates the 2 batched draw calls (shafts + patch/GI)
  assert.equal(volumes.update(sunDir, 2.0), true);
  assert.equal(volumes.rebuildsLastUpdate, 1);
  assert.equal(volumes.openingCount, 4);
  assert.equal(volumes.perimeterEdgeCount, 4);
  assert.equal(volumes.shaftQuadCount, 4);
  assert.equal(volumes.lightPatchCount, 1);
  assert.equal(volumes.bounceCardCount, 1);
  assert.equal(volumes.drawCallCount, 2, 'All shafts, floor patches, and GI cards must batch into 2 draw calls');

  // Subsequent static frame performs zero rebuilds
  assert.equal(volumes.update(sunDir, 2.5), false);
  assert.equal(volumes.rebuildsLastUpdate, 0);

  // Graphics preset toggle ('high' -> 'low' -> 'balanced')
  volumes.applyGraphicsPreset('high');
  assert.equal(volumes.presetId, 'high');
  assert.equal(volumes.enabled, true);

  volumes.applyGraphicsPreset('low');
  assert.equal(volumes.presetId, 'low');
  assert.equal(volumes.enabled, false);
  assert.equal(volumes.drawCallCount, 0);

  volumes.applyGraphicsPreset('balanced');
  assert.equal(volumes.presetId, 'balanced');
  assert.equal(volumes.enabled, true);
  assert.equal(volumes.drawCallCount, 2);

  volumes.dispose();
});
