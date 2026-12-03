import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ENGINE_API_MODULES,
  ENGINE_CATEGORIES,
  QUICK_START_STEPS,
  filterApiModules,
} from './apiCatalog';
import {
  PREVIEW_CHUNK_X,
  PREVIEW_CHUNK_Y,
  PREVIEW_CHUNK_Z,
  PREVIEW_PALETTE,
  populateDemoIsland,
} from './livePreview';
import { VoxelWorld, buildVoxelChunkGeometry } from '../engine';

test('apiCatalog contains all core VOXL engine modules with valid categories', () => {
  assert.equal(ENGINE_API_MODULES.length, 13);
  const validCategories = new Set(
    ENGINE_CATEGORIES.map((c) => c.id).filter((id) => id !== 'all')
  );

  for (const mod of ENGINE_API_MODULES) {
    assert.ok(validCategories.has(mod.category), `Invalid category for ${mod.id}`);
    assert.ok(mod.exports.length > 0, `Missing exports for ${mod.id}`);
    assert.ok(mod.snippet.includes('@voxl'), `Snippet for ${mod.id} should import from @voxl`);
  }
  assert.equal(QUICK_START_STEPS.length, 3);
});

test('filterApiModules filters accurately by category and search query', () => {
  const all = filterApiModules(ENGINE_API_MODULES, 'all', '');
  assert.equal(all.length, ENGINE_API_MODULES.length);

  const voxelOnly = filterApiModules(ENGINE_API_MODULES, 'voxel', '');
  assert.ok(voxelOnly.length >= 4);
  assert.ok(voxelOnly.every((m) => m.category === 'voxel'));

  const uiOnly = filterApiModules(ENGINE_API_MODULES, 'ui', '');
  assert.equal(uiOnly.length, 1);
  assert.equal(uiOnly[0].id, 'voxl-native-ui');

  const symbolMatch = filterApiModules(ENGINE_API_MODULES, 'all', 'InGameHud');
  assert.equal(symbolMatch.length, 1);
  assert.equal(symbolMatch[0].id, 'voxl-native-ui');

  const noMatch = filterApiModules(ENGINE_API_MODULES, 'all', 'nonexistent-symbol-xyz');
  assert.equal(noMatch.length, 0);
});

test('populateDemoIsland builds a deterministic voxel island that meshes cleanly', () => {
  const world = new VoxelWorld({
    chunkX: PREVIEW_CHUNK_X,
    chunkY: PREVIEW_CHUNK_Y,
    chunkZ: PREVIEW_CHUNK_Z,
  });

  const voxelCount = populateDemoIsland(world);
  assert.ok(voxelCount > 500, `Expected rich island (>500 voxels), got ${voxelCount}`);

  const geo = buildVoxelChunkGeometry({
    getVoxel: (x, y, z) => world.getVoxel(x, y, z),
    originX: 0,
    originY: 0,
    originZ: 0,
    sizeX: PREVIEW_CHUNK_X,
    sizeY: PREVIEW_CHUNK_Y,
    sizeZ: PREVIEW_CHUNK_Z,
    palette: PREVIEW_PALETTE,
    bakeAO: true,
    encodeColorInVertices: true,
  });

  const posAttr = geo.getAttribute('position');
  assert.ok(posAttr && posAttr.count > 1000, 'Expected non-trivial meshed geometry');
  geo.dispose();
});
