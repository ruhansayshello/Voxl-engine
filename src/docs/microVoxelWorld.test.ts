import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene, Vector3, VoxelWorld, buildVoxelChunkGeometry } from '../engine';
import {
  BLOCKS,
  CHUNK_X,
  CHUNK_Y,
  CHUNK_Z,
  GRID_CHUNKS,
  MICRO_VOXEL_PALETTE,
  VOXEL_SIZE,
  WORLD_X,
  WORLD_Y,
  WORLD_Z,
  InfiniteMicroVoxelStore,
  MicroVoxelPlayer,
  SKY_PRESETS,
  createSkyDome,
  isVoxelSolidForPhysics,
  populateMicroVoxelWorld,
} from './microVoxelWorld';
import {
  AGGRESSIVE_LOD_TIERS,
  VIEW_DISTANCE_PRESETS,
  ProceduralTerrain,
  buildLodTerrainTileGeometry,
  computeNestedLodLayout,
  sampleLandmarkVoxel,
  type WorldLandmarkDescriptor,
  type WorldPropDescriptor,
  type WorldTreeDescriptor,
} from './proceduralTerrain';
import { WorldMesherPool } from './worldMesherPool';
import { packGeometryToTransfer, unpackTransferToGeometry } from './worldMesherProtocol';
import { WorldWildlifeSystem } from './worldWildlife';

test('populateMicroVoxelWorld generates human-scale 5cm clearing with trees, open doorway, pond & unobstructed spawn', () => {
  const world = new VoxelWorld({
    chunkX: CHUNK_X,
    chunkY: CHUNK_Y,
    chunkZ: CHUNK_Z,
    maxChunks: GRID_CHUNKS * GRID_CHUNKS,
  });

  const meta = populateMicroVoxelWorld(world);
  assert.equal(meta.chunkKeys.length, GRID_CHUNKS * GRID_CHUNKS);

  const getVoxel = (x: number, y: number, z: number) =>
    x < 0 || x >= WORLD_X || y < 0 || y >= WORLD_Y || z < 0 || z >= WORLD_Z
      ? 0
      : world.getVoxel(x, y, z);

  // Spawn must be unobstructed so player does not start stuck in geometry
  const player = new MicroVoxelPlayer();
  player.reset(meta.spawnX, meta.spawnY, meta.spawnZ, meta.spawnYaw, meta.spawnPitch);
  assert.equal(
    player.collidesAt(player.position.x, player.position.y, player.position.z, getVoxel),
    false,
    'Player spawn must be free of solid voxels'
  );

  // Cottage arched doorway must be walkable open air (x=93, z=78, y=25)
  assert.equal(world.getVoxel(93, 25, 78), BLOCKS.AIR, 'Cottage doorway must be open');
  // Cottage brick wall next to doorway must be solid (x=93, z=60, y=30)
  assert.equal(world.getVoxel(93, 30, 60), BLOCKS.BRICK, 'Cottage brick wall must be solid');

  // Pond center must contain water
  assert.equal(world.getVoxel(46, 9, 78), BLOCKS.WATER, 'Courtyard pond must contain water');

  // Tall trees must reach at least y=62 (> 3.1 meters tall in 5cm micro-voxels!)
  let hasHighLeaves = false;
  for (let y = 62; y < WORLD_Y; y++) {
    for (let x = 20; x < 50; x++) {
      for (let z = 28; z < 56; z++) {
        if (world.getVoxel(x, y, z) === BLOCKS.LEAVES) {
          hasHighLeaves = true;
          break;
        }
      }
      if (hasHighLeaves) break;
    }
    if (hasHighLeaves) break;
  }
  assert.equal(hasHighLeaves, true, 'Hero oak tree must tower above 3.1m in 5cm scale');

  // Verify a chunk meshes cleanly at 5cm metric scale
  const sampleGeo = buildVoxelChunkGeometry({
    getVoxel,
    originX: 3 * CHUNK_X,
    originY: 0,
    originZ: 2 * CHUNK_Z,
    sizeX: CHUNK_X,
    sizeY: CHUNK_Y,
    sizeZ: CHUNK_Z,
    voxelSize: VOXEL_SIZE,
    palette: MICRO_VOXEL_PALETTE,
    bakeAO: true,
    encodeColorInVertices: true,
  });
  assert.ok(sampleGeo.getAttribute('position')!.count > 500, 'Cottage chunk must produce rich micro-voxel geometry');
  sampleGeo.dispose();
});

test('MicroVoxelPlayer lands with gravity, jumps, auto-climbs 15cm stairs, and stops at tall walls', () => {
  // Flat floor at y=0..4 (top at y = 5 * 0.05 = 0.25m), 15cm step (3 voxels) at x >= 40, tall wall at x >= 60
  const getVoxel = (x: number, y: number, _z: number): number => {
    if (y <= 4) return BLOCKS.STONE;
    if (x >= 60 && y <= 40) return BLOCKS.BRICK;
    if (x >= 40 && y <= 7) return BLOCKS.STONE; // 3-voxel = 15cm step!
    return BLOCKS.AIR;
  };

  const player = new MicroVoxelPlayer();
  // Drop player from y = 0.80m above floor
  player.reset(1.5, 0.8, 2.0, -Math.PI / 2, 0); // yaw=-PI/2 faces +X

  // 1. Gravity lands player cleanly on top of y=4 (0.25m)
  for (let i = 0; i < 60; i++) {
    player.step(1 / 60, { forward: 0, right: 0, jump: false, sprint: false }, getVoxel);
  }
  assert.equal(player.grounded, true, 'Player should land grounded');
  assert.ok(Math.abs(player.position.y - 0.25) < 0.01, `Expected feet at 0.25m, got ${player.position.y}`);

  // 2. Jump launches upward and leaves ground
  player.step(1 / 60, { forward: 0, right: 0, jump: true, sprint: false }, getVoxel);
  assert.equal(player.grounded, false, 'Jumping should leave ground');
  assert.ok(player.velocity.y > 4.0, 'Jumping should impart upward velocity');

  // Settle back on ground before stair test
  for (let i = 0; i < 60; i++) {
    player.step(1 / 60, { forward: 0, right: 0, jump: false, sprint: false }, getVoxel);
  }
  assert.equal(player.grounded, true);

  // 3. Walk forward (+X) across the 15cm (3 micro-voxel) step at x=2.0m (voxel 40)
  for (let i = 0; i < 60; i++) {
    player.step(1 / 60, { forward: 1, right: 0, jump: false, sprint: false }, getVoxel);
  }
  assert.ok(player.position.x > 2.2, `Player should walk smoothly up 15cm step, x=${player.position.x}`);
  assert.ok(Math.abs(player.position.y - 0.40) < 0.01, `Player should stand on 0.40m step, y=${player.position.y}`);

  // 4. Keep walking forward into tall brick wall at x=3.0m (voxel 60) — must stop before wall
  for (let i = 0; i < 60; i++) {
    player.step(1 / 60, { forward: 1, right: 0, jump: false, sprint: false }, getVoxel);
  }
  assert.ok(player.position.x < 3.0 - player.radius + 0.02, 'Tall wall must block horizontal movement');

  // 5. overlapsVoxel detects player body voxels
  const pvx = Math.floor(player.position.x / VOXEL_SIZE);
  const pvy = Math.floor((player.position.y + 0.5) / VOXEL_SIZE);
  const pvz = Math.floor(player.position.z / VOXEL_SIZE);
  assert.equal(player.overlapsVoxel(pvx, pvy, pvz), true);
  assert.equal(player.overlapsVoxel(pvx + 20, pvy, pvz), false);
});

test('createSkyDome builds BackSide procedural sky dome that follows camera, updates time, and switches presets', () => {
  const sky = createSkyDome(new Vector3(0.5, 0.8, 0.3));
  assert.equal(sky.mesh.frustumCulled, false);
  assert.equal(sky.material.depthWrite, false);

  sky.update(new Vector3(3.2, 1.8, 4.5), 12.5);
  assert.equal(sky.mesh.position.x, 3.2);
  assert.equal(sky.mesh.position.y, 1.8);
  assert.equal(sky.mesh.position.z, 4.5);
  assert.equal(sky.material.uniforms.uTime.value, 12.5);

  assert.equal(SKY_PRESETS.length, 3);
  for (const preset of SKY_PRESETS) {
    sky.applyPreset(preset);
    const sunDir = sky.material.uniforms.uSunDir.value as Vector3;
    const len = Math.hypot(sunDir.x, sunDir.y, sunDir.z);
    assert.ok(Math.abs(len - 1) < 1e-4, `Preset ${preset.id} sun direction must be normalized`);
  }

  sky.dispose();
});

test('5-tier nested LOD layout contains the full starter clearing at spawn, fits batcher limits, and matches trees across LOD 0 & LOD 1', () => {
  const terrain = new ProceduralTerrain({ seed: 4207, includeStarterClearing: true });
  const store = new InfiniteMicroVoxelStore(terrain);
  const spawn = store.getSpawnPoint();

  const layout = computeNestedLodLayout(spawn.x, spawn.z, 4);
  assert.equal(layout.lod0Chunks.length, 81, 'LOD 0 should cover a generous 9x9 = 81 chunk (14.4m x 14.4m) ring');
  assert.equal(layout.distantTiles.length, 4 * 72, 'LOD 1..4 should emit exactly 4 rings x 72 tiles = 288 distant tiles');

  // Verify the entire 8m x 8m starter clearing (cx=0..4, cz=0..4) is strictly inside LOD 0 at spawn (no sliced cottage!)
  const lod0Keys = new Set(layout.lod0Chunks.map((c) => c.key));
  for (let cz = 0; cz < GRID_CHUNKS; cz++) {
    for (let cx = 0; cx < GRID_CHUNKS; cx++) {
      assert.equal(lod0Keys.has(`0:${cx},${cz}`), true, `Clearing chunk (${cx},${cz}) must be inside LOD 0 at spawn`);
    }
  }

  // Verify zero horizontal overlap between LOD 0 bounds and any LOD 1..4 distant tile
  let lod0MinX = Infinity, lod0MaxX = -Infinity, lod0MinZ = Infinity, lod0MaxZ = -Infinity;
  for (const c of layout.lod0Chunks) {
    if (c.worldMinX < lod0MinX) lod0MinX = c.worldMinX;
    if (c.worldMinX + 1.6 > lod0MaxX) lod0MaxX = c.worldMinX + 1.6;
    if (c.worldMinZ < lod0MinZ) lod0MinZ = c.worldMinZ;
    if (c.worldMinZ + 1.6 > lod0MaxZ) lod0MaxZ = c.worldMinZ + 1.6;
  }
  for (const tile of layout.distantTiles) {
    const tileMaxX = tile.worldMinX + tile.tileSpan;
    const tileMaxZ = tile.worldMinZ + tile.tileSpan;
    const overlapsX = tile.worldMinX + 1e-4 < lod0MaxX && tileMaxX - 1e-4 > lod0MinX;
    const overlapsZ = tile.worldMinZ + 1e-4 < lod0MaxZ && tileMaxZ - 1e-4 > lod0MinZ;
    assert.equal(overlapsX && overlapsZ, false, `Distant tile ${tile.key} must not overlap LOD 0`);
  }

  // Verify vertex budgets for both LOD 0 (nearBatcher 1.45M) and LOD 1..4 (lodBatcher 960k)
  let totalLod0Verts = 0;
  for (const c of layout.lod0Chunks) {
    const built = store.buildLod0ChunkGeometry(c.cx, c.cz);
    totalLod0Verts += built.geometry.getAttribute('position')?.count ?? 0;
    built.geometry.dispose();
  }
  let totalDistantVerts = 0;
  for (const tile of layout.distantTiles) {
    const built = buildLodTerrainTileGeometry(
      terrain,
      AGGRESSIVE_LOD_TIERS[tile.level],
      tile.tx,
      tile.tz,
      tile.innerSeamMask
    );
    totalDistantVerts += built.geometry.getAttribute('position')?.count ?? 0;
    built.geometry.dispose();
  }
  assert.ok(totalLod0Verts > 50000 && totalLod0Verts < 1100000, `LOD 0 vertex count (${totalLod0Verts}) must fit cleanly under nearBatcher 1.45M capacity`);
  assert.ok(totalDistantVerts > 50000 && totalDistantVerts < 800000, `LOD 1..4 vertex count (${totalDistantVerts}) must fit cleanly under lodBatcher 960k capacity`);

  // Verify deterministic world-space tree appears at identical coordinates in sampleProceduralVoxel AND LOD-0 chunk meshing
  const foundTrees: WorldTreeDescriptor[] = [];
  terrain.forEachTreeInBounds(-120, -120, 120, 120, (t) => {
    if (foundTrees.length === 0) foundTrees.push(t);
  });
  assert.ok(foundTrees.length > 0, 'Procedural terrain must generate world-space trees');
  const tree = foundTrees[0];
  const trunkVx = Math.floor(tree.worldX / VOXEL_SIZE);
  const trunkVy = Math.floor((tree.groundY + 0.45) / VOXEL_SIZE);
  const trunkVz = Math.floor(tree.worldZ / VOXEL_SIZE);
  const expectedTrunkBlock =
    tree.type === 'jungle'
      ? BLOCKS.JUNGLE_WOOD
      : tree.type === 'birch'
        ? BLOCKS.BIRCH_WOOD
        : BLOCKS.WOOD;
  assert.equal(
    store.getVoxel(trunkVx, trunkVy, trunkVz),
    expectedTrunkBlock,
    `LOD-0 store must report solid ${tree.type} trunk wood at world-space tree base`
  );

  const treeCx = Math.floor(trunkVx / CHUNK_X);
  const treeCz = Math.floor(trunkVz / CHUNK_Z);
  const treeChunk = store.buildLod0ChunkGeometry(treeCx, treeCz);
  const posAttr = treeChunk.geometry.getAttribute('position')!;
  let maxChunkY = -Infinity;
  for (let i = 0; i < posAttr.count; i++) {
    const wy = treeChunk.originY + posAttr.getY(i);
    if (wy > maxChunkY) maxChunkY = wy;
  }
  assert.ok(maxChunkY >= tree.groundY + tree.heightM - 0.25, `LOD-0 chunk with tree must mesh canopy up to tree top (${maxChunkY.toFixed(2)}m vs ${(tree.groundY + tree.heightM).toFixed(2)}m)`);
  treeChunk.geometry.dispose();
});

test('LOD 1..4 maintain exact 5cm height parity with LOD 0, seal inner cutout seams, and keep fog inside world bounds', () => {
  const terrain = new ProceduralTerrain({ seed: 4207, includeStarterClearing: false });
  const layout = computeNestedLodLayout(0, 0, 4);

  // 1. Every distant ring (LOD 1..4) must mark the 12 inner-cutout-adjacent tiles with non-zero innerSeamMask
  for (let level = 1; level <= 4; level++) {
    const ringTiles = layout.distantTiles.filter((t) => t.level === level);
    const seamTiles = ringTiles.filter((t) => t.innerSeamMask !== 0);
    assert.equal(
      seamTiles.length,
      12,
      `LOD ${level} should mark exactly 12 tiles bordering the LOD ${level - 1} cutout (got ${seamTiles.length})`
    );
  }

  // 2. On flat ground, LOD 1..4 top vertex Y must match LOD 0's (Math.floor(h / 0.05) + 1) * 0.05 height exactly
  const flatTerrain = {
    seed: 1,
    sampleColumn: (_x: number, _z: number, out?: Record<string, unknown>) => {
      const target = out ?? {};
      target.surfaceHeightM = 1.38;
      target.hasWater = false;
      target.waterHeightM = 0.4;
      target.biome = 'plains';
      target.surfaceBlock = BLOCKS.GRASS;
      target.subsurfaceBlock = BLOCKS.DIRT;
      target.deepBlock = BLOCKS.STONE;
      target.tintR = 1;
      target.tintG = 1;
      target.tintB = 1;
      target.clearingWeight = 0;
      return target;
    },
    forEachTreeInBounds: () => {},
  } as unknown as ProceduralTerrain;

  const expectedTopY = (Math.floor(1.38 / VOXEL_SIZE) + 1) * VOXEL_SIZE; // 1.40m
  for (let level = 1; level <= 4; level++) {
    const built = buildLodTerrainTileGeometry(flatTerrain, AGGRESSIVE_LOD_TIERS[level], 0, 0, 0);
    const pos = built.geometry.getAttribute('position')!;
    let maxY = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y > maxY) maxY = y;
    }
    assert.ok(
      Math.abs(maxY - expectedTopY) < 1e-4,
      `LOD ${level} flat surface Y (${maxY.toFixed(4)}m) must match LOD 0 (${expectedTopY.toFixed(4)}m)`
    );
    built.geometry.dispose();
  }

  // 3. Every view-distance preset's fogFar must be strictly inside the minimum outer world edge
  for (const preset of VIEW_DISTANCE_PRESETS) {
    const outerTier = AGGRESSIVE_LOD_TIERS[preset.maxLodLevel];
    // Minimum distance from player to outer edge occurs when player is at the far side of the inner snap cell
    const minOuterEdgeM = 3.0 * outerTier.tileSpan;
    assert.ok(
      preset.fogFar < minOuterEdgeM,
      `Preset ${preset.id} fogFar (${preset.fogFar}m) must be < min outer world edge (${minOuterEdgeM.toFixed(1)}m)`
    );
  }

  // Verify innerSeamMask emits additional seal geometry on sloped terrain
  const slopedTileNoMask = buildLodTerrainTileGeometry(terrain, AGGRESSIVE_LOD_TIERS[2], 2, 0, 0);
  const slopedTileWithMask = buildLodTerrainTileGeometry(terrain, AGGRESSIVE_LOD_TIERS[2], 2, 0, 1);
  assert.ok(
    slopedTileWithMask.geometry.getAttribute('position')!.count >=
      slopedTileNoMask.geometry.getAttribute('position')!.count,
    'innerSeamMask must emit seam-sealing quads without reducing geometry'
  );
  slopedTileNoMask.geometry.dispose();
  slopedTileWithMask.geometry.dispose();
});

test('Living world generates tropical jungle, all 5 tree species, ground flora/props, ancient ruins/temples, and pass-through foliage physics', () => {
  const terrain = new ProceduralTerrain({ seed: 4207, includeStarterClearing: true });
  const store = new InfiniteMicroVoxelStore(terrain);

  // 1. Tropical jungle valley exists near spawn so players can discover it immediately
  const jungleSample = terrain.sampleColumn(46, -28);
  assert.equal(jungleSample.biome, 'jungle', 'Nearby jungle ridge should generate tropical jungle biome');

  // 2. All 5 tree species (oak, birch, pine, jungle, palm) appear across the world
  const speciesSeen = new Set<string>();
  let vineTrees = 0;
  terrain.forEachTreeInBounds(-420, -420, 420, 420, (t) => {
    speciesSeen.add(t.type);
    if (t.hasVines) vineTrees++;
  });
  for (const sp of ['oak', 'birch', 'pine', 'jungle', 'palm']) {
    assert.equal(speciesSeen.has(sp), true, `Expected world terrain to generate '${sp}' trees`);
  }
  assert.ok(vineTrees > 0, 'Jungle trees should spawn hanging vines');

  // 3. Rich ground-level flora and micro-props appear across biomes
  const propsSeen = new Set<string>();
  const sampleProps: WorldPropDescriptor[] = [];
  terrain.forEachPropInBounds(-380, -380, 380, 380, (p) => {
    propsSeen.add(p.kind);
    if (sampleProps.length < 20) sampleProps.push(p);
  });
  for (const kind of ['bush', 'boulder', 'fallen_log', 'cactus', 'flower_patch', 'tall_grass', 'mushroom_cluster']) {
    assert.equal(propsSeen.has(kind), true, `Expected world terrain to generate '${kind}' props`);
  }

  // 4. Non-solid pass-through foliage allows walking smoothly through wildflowers, grass, vines, mushrooms & lily pads
  for (const nonSolid of [
    BLOCKS.VINE,
    BLOCKS.FLOWER_RED,
    BLOCKS.FLOWER_YELLOW,
    BLOCKS.FLOWER_BLUE,
    BLOCKS.TALL_GRASS,
    BLOCKS.MUSHROOM,
    BLOCKS.LILY_PAD,
  ]) {
    assert.equal(isVoxelSolidForPhysics(nonSolid), false, `Flora block ${nonSolid} must be non-solid for player walking`);
  }
  assert.equal(isVoxelSolidForPhysics(BLOCKS.MOSSY_STONE), true, 'Mossy stone ruins must be solid');
  assert.equal(isVoxelSolidForPhysics(BLOCKS.CACTUS), true, 'Desert cacti must be solid');

  // 5. Ancient mossy stone ruins & stepped jungle temples generate with walkable doorways & lantern shrines
  const landmarks: WorldLandmarkDescriptor[] = [];
  terrain.forEachLandmarkInBounds(-220, -220, 220, 220, (lm) => {
    landmarks.push(lm);
  });
  assert.ok(landmarks.length > 0, 'World must generate ancient mossy ruins and jungle temples');
  const kinds = new Set(landmarks.map((l) => l.kind));
  assert.equal(kinds.has('jungle_temple'), true, 'World must generate stepped jungle temples');
  assert.equal(kinds.has('mossy_ruin'), true, 'World must generate mossy stone ruins');

  const temple = landmarks.find((l) => l.kind === 'jungle_temple')!;
  // Temple doorway on +Z must be open air while foundation plinth is solid mossy/stone
  const doorBlock = sampleLandmarkVoxel(temple, temple.worldX, temple.groundY + 0.9, temple.worldZ + temple.halfSizeM - 0.15);
  assert.equal(doorBlock, BLOCKS.AIR, 'Jungle temple front doorway must be walkable open air');
  const floorBlock = sampleLandmarkVoxel(temple, temple.worldX, temple.groundY + 0.05, temple.worldZ);
  assert.ok(
    floorBlock === BLOCKS.MOSSY_STONE || floorBlock === BLOCKS.STONE,
    'Jungle temple foundation plinth must be solid stone/mossy stone'
  );
  // Temple meshes cleanly in LOD 0 without throwing
  const lmCx = Math.floor(Math.floor(temple.worldX / VOXEL_SIZE) / CHUNK_X);
  const lmCz = Math.floor(Math.floor(temple.worldZ / VOXEL_SIZE) / CHUNK_Z);
  const lmChunk = store.buildLod0ChunkGeometry(lmCx, lmCz);
  assert.ok((lmChunk.geometry.getAttribute('position')?.count ?? 0) > 100, 'Temple LOD 0 chunk must emit voxel faces');
  lmChunk.geometry.dispose();
});

test('WorldWildlifeSystem simulates soaring bird flocks, grounded deer & rabbits with flee AI, and biome-aware ambient life', () => {
  const terrain = new ProceduralTerrain({ seed: 4207, includeStarterClearing: true });
  const scene = new Scene();
  const anchor = { x: 2.7, y: 2.0, z: 6.6 };

  const wildlife = new WorldWildlifeSystem(scene, terrain, anchor);
  assert.equal(scene.children.length, 3, 'WorldWildlifeSystem should render all birds, critters & ambient life in 3 draw calls');

  const initialStats = wildlife.getStats();
  assert.equal(initialStats.birds, 24);
  assert.equal(initialStats.deer, 6);
  assert.equal(initialStats.rabbits, 8);

  // Step wildlife forward and verify birds chirp nearby
  for (let i = 0; i < 30; i++) {
    wildlife.update(1 / 30, anchor, i / 30, 'day', false);
  }
  const chirp = wildlife.sampleChirpPosition(anchor);
  assert.ok(chirp !== null && Number.isFinite(chirp.y), 'Soaring birds should provide a valid 3D chirp position');

  // Verify critters stay grounded near terrain surface
  for (const c of wildlife.critters) {
    const groundY = terrain.sampleColumn(c.x, c.z).surfaceHeightM;
    assert.ok(Math.abs(c.y - groundY) < 2.0, `Critter ${c.kind} should stay grounded near terrain surface`);
  }

  // Trigger explosion/sprint scare near first critter -> must enter 'flee' state and bolt away
  const target = wildlife.critters[0];
  const scaredCount = wildlife.scareNear({ x: target.x, y: target.y, z: target.z }, 12.0);
  assert.ok(scaredCount >= 1, 'scareNear must spook nearby critters');
  assert.equal(target.state, 'flee', 'Scared critter must transition to flee state');

  // Twilight sky preset should illuminate fireflies across the biome
  wildlife.update(1 / 30, anchor, 2.0, 'twilight', false);
  assert.ok(wildlife.getStats().fireflies > 0, 'Twilight sky preset should activate glowing fireflies');

  // Clean disposal removes all 3 instanced meshes from scene
  wildlife.dispose();
  assert.equal(scene.children.length, 0, 'dispose() must remove all wildlife meshes from scene');
});

test('WorldMesherPool & TransferableVoxelMesh protocol round-trip LOD 0 chunks, LOD 1..4 tiles, and mirrored voxel edits', async () => {
  const terrain = new ProceduralTerrain({ seed: 4207, includeStarterClearing: true });
  const store = new InfiniteMicroVoxelStore(terrain);
  const directChunk = store.buildLod0ChunkGeometry(1, 2);
  const expectedVerts = directChunk.geometry.getAttribute('position')!.count;

  // 1. Verify zero-copy transferable packing & unpacking preserves exact vertex/index counts and bounds
  const packed = packGeometryToTransfer(directChunk.geometry);
  assert.equal(packed.transfer.length, 7);
  const unpackedGeo = unpackTransferToGeometry(packed.mesh);
  assert.equal(unpackedGeo.getAttribute('position')!.count, expectedVerts);
  assert.equal(
    unpackedGeo.getIndex()!.count,
    directChunk.geometry.getIndex()!.count
  );
  directChunk.geometry.dispose();
  unpackedGeo.dispose();

  // 2. Verify WorldMesherPool builds LOD 0 chunks, mirrors voxel edits, and builds distant LOD tiles
  const pool = new WorldMesherPool({
    seed: 4207,
    includeStarterClearing: true,
    forceSyncFallback: true,
  });

  const lod0Res = await pool.requestLod0Chunk('0:1,2', 1, 2, 1);
  assert.ok(lod0Res !== null, 'Pool should resolve LOD-0 chunk geometry');
  assert.equal(lod0Res.geometry.getAttribute('position')!.count, expectedVerts);
  lod0Res.geometry.dispose();

  // Push a voxel edit into chunk (1, 2) and verify rebuilt geometry reflects the edit
  pool.pushEdits([{ x: 40, y: 55, z: 72, blockId: BLOCKS.LANTERN }]);
  const editedRes = await pool.requestLod0Chunk('0:1,2', 1, 2, 0);
  assert.ok(editedRes !== null, 'Pool should resolve edited LOD-0 chunk');
  assert.notEqual(
    editedRes.geometry.getAttribute('position')!.count,
    expectedVerts,
    'Placing a floating block inside chunk (1,2) must change meshed vertex count'
  );
  editedRes.geometry.dispose();

  const layout = computeNestedLodLayout(2.7, 6.6, 4);
  const sampleTile = layout.distantTiles[0];
  const tileRes = await pool.requestLodTile(sampleTile);
  assert.ok(tileRes !== null, 'Pool should resolve distant LOD tile');
  assert.ok(tileRes.geometry.getAttribute('position')!.count > 0);
  tileRes.geometry.dispose();

  pool.dispose();
});




