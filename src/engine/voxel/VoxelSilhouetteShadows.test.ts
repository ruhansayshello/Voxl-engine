import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VOXEL_GRAPHICS_PRESETS,
  VoxelSilhouetteShadows,
  VoxelWorld,
  Vector3,
  detectSilhouetteEdges,
  encodeChunkId,
  projectSilhouetteEdges,
} from '../index';

function createFlatGroundAndWallWorld(): VoxelWorld {
  const world = new VoxelWorld({
    chunkX: 16,
    chunkY: 16,
    chunkZ: 16,
    maxChunks: 4,
  });
  world.acquireChunkSlot(encodeChunkId(0, 0), 0, 0, 0);
  world.acquireChunkSlot(encodeChunkId(1, 0), 16, 0, 0);

  // Solid ground floor at y = 0 across x in [0..31], z in [0..15]
  for (let z = 0; z < 16; z++) {
    for (let x = 0; x < 32; x++) {
      world.setVoxel(x, 0, z, 1);
    }
  }

  return world;
}

test('VoxelSilhouetteShadows: detects sun-to-shadow silhouette edges and merges collinear grid edges', () => {
  const world = createFlatGroundAndWallWorld();

  // Build an 8-voxel-wide wall along X at (x = 4..11, y = 1..4, z = 8)
  for (let y = 1; y <= 4; y++) {
    for (let x = 4; x <= 11; x++) {
      world.setVoxel(x, y, 8, 3);
    }
  }

  const sunDir = new Vector3(0.45, 0.8, 0.4).normalize();
  const edges = detectSilhouetteEdges({
    originX: 2,
    originY: 1,
    originZ: 2,
    sizeX: 12,
    sizeY: 8,
    sizeZ: 12,
    getVoxel: (x, y, z) => world.getVoxel(x, y, z),
    sunDirection: sunDir,
  });

  assert.ok(edges.length > 0, 'Must detect silhouette edges on exposed wall');

  // Every detected edge must separate a sun-facing face (dot > 0) and a shadow-facing face (dot <= 0)
  for (const edge of edges) {
    const sunDot = edge.sunNormal.dot(sunDir);
    const shadowDot = edge.shadowNormal.dot(sunDir);
    assert.ok(sunDot > 0, `Expected sunNormal dot > 0, got ${sunDot}`);
    assert.ok(shadowDot <= 0, `Expected shadowNormal dot <= 0, got ${shadowDot}`);
  }

  // The 8-voxel-wide top edge along X must merge into a single segment with mergedUnitCount === 8
  const topMergedX = edges.find((e) => e.axis === 0 && e.mergedUnitCount === 8);
  assert.ok(topMergedX, 'Expected 8 collinear top X edges to merge into 1 segment of length 8');
  assert.equal(topMergedX.end.x - topMergedX.start.x, 8);

  // The 4-voxel-tall vertical corner edges along Y must merge into single segments of length 4
  const verticalMergedY = edges.filter((e) => e.axis === 1 && e.mergedUnitCount === 4);
  assert.equal(
    verticalMergedY.length,
    2,
    'Expected 2 vertical silhouette corner edges each merged from 4 unit edges into 1 segment',
  );
});

test('VoxelSilhouetteShadows: casts 3D DDA rays along -sunDirection onto ground and writes extrudeDist attribute', () => {
  const world = createFlatGroundAndWallWorld();

  // 1x4x1 pillar at (8, 1..4, 8) above y=0 ground floor
  for (let y = 1; y <= 4; y++) {
    world.setVoxel(8, y, 8, 2);
  }

  const sunDir = new Vector3(0.5, 0.75, 0.4).normalize();
  const edges = detectSilhouetteEdges({
    originX: 4,
    originY: 1,
    originZ: 4,
    sizeX: 8,
    sizeY: 8,
    sizeZ: 8,
    getVoxel: (x, y, z) => world.getVoxel(x, y, z),
    sunDirection: sunDir,
  });

  const quads = projectSilhouetteEdges({
    edges,
    sunDirection: sunDir,
    getVoxel: (x, y, z) => world.getVoxel(x, y, z),
    maxRayDistance: 24,
  });

  assert.ok(quads.length > 0, 'Must project silhouette edges onto ground floor');
  for (const q of quads) {
    // Ground floor voxel is at wy = 0, so its top surface is at y = 1.0
    assert.ok(
      Math.abs(q.groundStart.y - 1.0) < 1e-3 || Math.abs(q.groundEnd.y - 1.0) < 1e-3,
      'Projected shadow rays must hit the top surface of the solid ground floor (y = 1.0)',
    );
    assert.ok(
      q.extrudeDistStart > 0 || q.extrudeDistEnd > 0,
      'Projected shadow quad must record positive ray travel distance (extrudeDist)',
    );
  }

  const shadows = new VoxelSilhouetteShadows({
    getVoxel: (x, y, z) => world.getVoxel(x, y, z),
    sunDirection: sunDir,
    preset: 'balanced',
    minCasterY: 1,
  });
  shadows.registerSlice('chunk-0', {
    originX: 0,
    originY: 1,
    originZ: 0,
    sizeX: 16,
    sizeY: 15,
    sizeZ: 16,
  });

  const rebuilt = shadows.update();
  assert.equal(rebuilt, true);
  assert.equal(shadows.material.polygonOffset, true, 'Shadow mesh must enable polygonOffset');
  assert.equal(shadows.material.depthWrite, false, 'Shadow mesh must disable depthWrite');
  assert.equal(shadows.material.transparent, true);
  assert.ok(
    shadows.material.vertexShader.includes('extrudeDist') &&
      shadows.material.fragmentShader.includes('vExtrudeDist'),
    'Shadow shader must fade penumbra using extrudeDist',
  );

  const extrudeAttr = shadows.geometry.getAttribute('extrudeDist');
  const posAttr = shadows.geometry.getAttribute('position');
  assert.ok(extrudeAttr && extrudeAttr.count > 0, 'Merged geometry must have extrudeDist attribute');
  assert.ok(posAttr, 'Merged geometry must have position attribute');
  assert.equal(extrudeAttr.count, posAttr.count);

  // Verify caster vertices have extrudeDist === 0 and projected ground vertices have extrudeDist > 0
  let zeroCount = 0;
  let positiveCount = 0;
  for (let i = 0; i < extrudeAttr.count; i++) {
    const d = extrudeAttr.getX(i);
    if (d === 0) zeroCount++;
    else if (d > 0) positiveCount++;
  }
  assert.ok(zeroCount > 0, 'Caster edge vertices must have extrudeDist === 0');
  assert.ok(positiveCount > 0, 'Projected ground hit vertices must have extrudeDist > 0');

  shadows.dispose();
});

test('VoxelSilhouetteShadows: event-driven deferred updates and sun angle threshold have zero static overhead', () => {
  const world = createFlatGroundAndWallWorld();
  for (let y = 1; y <= 3; y++) {
    world.setVoxel(6, y, 6, 3);
    world.setVoxel(22, y, 6, 3);
  }

  const sunDir = new Vector3(0.45, 0.82, 0.35).normalize();
  const shadows = new VoxelSilhouetteShadows({
    getVoxel: (x, y, z) => world.getVoxel(x, y, z),
    sunDirection: sunDir,
    sunAngleThreshold: 0.02,
    minCasterY: 1,
  });

  shadows.registerSlice('slice-west', {
    originX: 0,
    originY: 1,
    originZ: 0,
    sizeX: 16,
    sizeY: 15,
    sizeZ: 16,
  });
  shadows.registerSlice('slice-east', {
    originX: 16,
    originY: 1,
    originZ: 0,
    sizeX: 16,
    sizeY: 15,
    sizeZ: 16,
  });

  // Initial build processes both dirty slices
  assert.equal(shadows.update(), true);
  assert.equal(shadows.rebuildsLastUpdate, 2);

  // Static frame: no voxel edits and identical sun angle -> zero rebuilds
  assert.equal(shadows.update(sunDir), false);
  assert.equal(shadows.rebuildsLastUpdate, 0);

  // Tiny sun jitter below sunAngleThreshold (0.002 rad < 0.02 rad) -> zero rebuilds
  const tinyJitterSun = sunDir.clone().add(new Vector3(0.001, 0, -0.001)).normalize();
  assert.equal(shadows.update(tinyJitterSun), false);
  assert.equal(shadows.rebuildsLastUpdate, 0);

  // Break a block in slice-west and push to the deferred breaking queue
  world.setVoxel(6, 3, 6, 0);
  shadows.enqueueBrokenVoxel(6, 3, 6);
  assert.equal(shadows.pendingVoxelQueueSize, 1);

  // Next update rebuilds ONLY the affected west slice (1 slice instead of 2)
  assert.equal(shadows.update(), true);
  assert.equal(shadows.rebuildsLastUpdate, 1);
  assert.equal(shadows.pendingVoxelQueueSize, 0);

  // Rotating the sun direction past sunAngleThreshold rebuilds all slices
  const rotatedSun = new Vector3(-0.5, 0.8, 0.3).normalize();
  assert.equal(shadows.update(rotatedSun), true);
  assert.equal(shadows.rebuildsLastUpdate, 2);

  // Graphics settings preset toggle ('balanced' / 'high' / 'low')
  shadows.applyGraphicsPreset('high');
  assert.equal(shadows.presetId, 'high');
  assert.equal(shadows.enabled, true);
  assert.equal(shadows.maxRayDistance, VOXEL_GRAPHICS_PRESETS.high.maxRayDistance);
  assert.equal(shadows.update(), true);

  shadows.applyGraphicsPreset('low');
  assert.equal(shadows.presetId, 'low');
  assert.equal(shadows.enabled, false);
  assert.equal(shadows.mesh.visible, false);
  assert.equal(shadows.update(), false);

  shadows.applyGraphicsPreset('balanced');
  assert.equal(shadows.presetId, 'balanced');
  assert.equal(shadows.enabled, true);
  assert.equal(shadows.mesh.visible, true);

  shadows.dispose();
});
