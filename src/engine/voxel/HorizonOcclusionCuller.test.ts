import test from 'node:test';
import assert from 'node:assert/strict';
import { HorizonOcclusionCuller } from './HorizonOcclusionCuller';

test('HorizonOcclusionCuller culls low chunks behind a close tall mountain ridge', () => {
  const culler = new HorizonOcclusionCuller({
    numBins: 256,
    minCullDistance: 32,
    safetyMarginY: 1.5,
  });

  // Camera at origin, height 10m
  culler.beginFrame(0, 10, 0);

  // Wide foreground mountain wall at z = [20..36], x = [-32..32], solid ridge height = 45m
  const wallVisible = culler.testAndInsert(-32, 45, 50, 20, 32, 36);
  assert.equal(wallVisible, true);

  // Distant low valley chunk directly behind the mountain at z = [80..96], x = [-8..8], max height = 20m
  const hiddenValleyVisible = culler.testAndInsert(-8, 12, 20, 80, 8, 96);
  assert.equal(hiddenValleyVisible, false);
  assert.equal(culler.culledCount, 1);

  // Distant towering skyscraper/peak behind the mountain at z = [80..96], max height = 180m -> MUST stay visible!
  const tallPeakVisible = culler.testAndInsert(-8, 120, 180, 80, 8, 96);
  assert.equal(tallPeakVisible, true);

  // Distant chunk off to the side (outside mountain azimuth) -> MUST stay visible!
  const sideChunkVisible = culler.testAndInsert(100, 10, 16, 0, 116, 16);
  assert.equal(sideChunkVisible, true);
});

test('HorizonOcclusionCuller never culls chunks inside minCullDistance or resets between frames', () => {
  const culler = new HorizonOcclusionCuller({
    numBins: 256,
    minCullDistance: 48,
    safetyMarginY: 1.5,
  });

  culler.beginFrame(0, 10, 0);
  culler.insertOccluder(-40, 60, 10, 40, 26);

  // Chunk at z = 30..46 is within minCullDistance (48m) -> must never be culled
  assert.equal(culler.isOccluded(-8, 15, 30, 8, 46), false);

  // New frame clears horizon buffer completely
  culler.beginFrame(0, 10, 0);
  assert.equal(culler.isOccluded(-8, 15, 90, 8, 106), false);
  assert.equal(culler.culledCount, 0);
});

test('HorizonOcclusionCuller never falsely culls flat or gently rolling terrain below an elevated/flying camera', () => {
  const culler = new HorizonOcclusionCuller({
    numBins: 192,
    minCullDistance: 18,
    safetyMarginY: 1.5,
  });

  // Flying high at y = 40m over flat ground at y = 1m
  culler.beginFrame(0, 40, 0);
  culler.insertOccluder(14.4, 1.0, -14.4, 28.8, 14.4);
  assert.equal(
    culler.isOccluded(28.8, 1.0, -7.2, 43.2, 7.2),
    false,
    'Visible flat ground directly behind foreground ground must never be culled from above',
  );

  culler.insertOccluder(28.8, 1.0, -28.8, 43.2, 28.8);
  assert.equal(
    culler.isOccluded(43.2, 1.0, -15, 86.4, 15),
    false,
    'Distant LOD plain viewed from high altitude must remain visible',
  );
});

