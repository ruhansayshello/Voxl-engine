import test from 'node:test';
import assert from 'node:assert/strict';
import { DynamicResolutionScaler } from './DynamicResolutionScaler';

test('DynamicResolutionScaler steps down under sustained GPU load and respects cooldown', () => {
  const drs = new DynamicResolutionScaler({
    minScale: 0.6,
    maxScale: 1.0,
    targetFrameMs: 16.67,
    stepDown: 0.1,
    stepUp: 0.05,
    cooldownMs: 750,
    consecutiveDownSamples: 4,
    consecutiveUpSamples: 6,
    emaAlpha: 0.5,
  });

  // First 3 slow frames shouldn't trigger yet (consecutiveDownSamples = 4)
  for (let i = 0; i < 3; i++) {
    const r = drs.update(28, i * 28, true);
    assert.equal(r.changed, false);
    assert.equal(r.scale, 1.0);
  }

  // 4th slow frame triggers first step-down
  const r4 = drs.update(28, 120, true);
  assert.equal(r4.changed, true);
  assert.equal(r4.direction, -1);
  assert.ok(r4.scale < 1.0 && r4.scale >= 0.6);
  const droppedScale = r4.scale;

  // Immediate slow frames during cooldown (< 750ms) must NOT thrash resolution
  for (let i = 0; i < 10; i++) {
    const r = drs.update(35, 200 + i * 35, true);
    assert.equal(r.changed, false);
    assert.equal(r.scale, droppedScale);
  }

  // After cooldown passes, sustained lag steps down further and clamps at minScale
  let t = 1200;
  for (let i = 0; i < 30; i++) {
    drs.update(40, t, true);
    t += 200;
  }
  assert.equal(drs.getScale(), 0.6);
});

test('DynamicResolutionScaler smoothly recovers when headroom returns and resets when disabled', () => {
  const drs = new DynamicResolutionScaler({
    minScale: 0.6,
    maxScale: 1.0,
    initialScale: 0.7,
    targetFrameMs: 16.67,
    stepUp: 0.05,
    cooldownMs: 500,
    consecutiveUpSamples: 5,
    emaAlpha: 0.5,
  });

  let recovered = false;
  for (let i = 0; i < 10; i++) {
    const r = drs.update(8.0, 1000 + i * 20, true);
    if (r.changed && r.direction === 1) {
      recovered = true;
      assert.equal(r.scale, 0.75);
      break;
    }
  }
  assert.equal(recovered, true);

  // Disabling DRS immediately restores maxScale
  const off = drs.update(30, 2000, false);
  assert.equal(off.changed, true);
  assert.equal(off.scale, 1.0);
});
