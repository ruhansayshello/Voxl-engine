import test from 'node:test';
import assert from 'node:assert/strict';
import { Color, Vector3 } from '../math';
import {
  CLOUD_FRAGMENT_SHADER,
  CLOUD_VERTEX_SHADER,
  CloudLOD0Entity,
  CloudLOD1Entity,
  CloudLOD2Entity,
  CloudLODSystem,
  CloudShaderMaterial,
  VOLUME_WAKE_MAX_SLOTS,
  VOXEL_POTATO_FRAGMENT_SHADER,
  VolumeWakeField,
  WAKE_MODE_SHOCKWAVE,
  WAKE_MODE_TUNNEL,
  createVoxelPotatoMaterial,
} from '../index';

test('VolumeWakeField wraps its 32-slot circular buffer with zero reallocations and expires entries automatically', () => {
  const field = new VolumeWakeField();
  assert.equal(field.capacity, VOLUME_WAKE_MAX_SLOTS);
  assert.equal(field.wakePos.length, VOLUME_WAKE_MAX_SLOTS * 4);
  assert.equal(field.wakeParams.length, VOLUME_WAKE_MAX_SLOTS * 4);
  assert.equal(field.activeWakeCount, 0);

  // Keep references to the pre-allocated Float32Arrays to prove zero buffer reallocations
  const posBufRef = field.wakePos;
  const paramsBufRef = field.wakeParams;

  // Insert 40 entries (exceeding 32 slots -> wraps around slots 0..7 cleanly)
  for (let i = 0; i < 40; i++) {
    if (i % 2 === 0) {
      field.addWakePoint(
        { x: i * 2, y: 40, z: -i },
        { radius: 8, healDuration: i < 20 ? 2.0 : 10.0, time: 1.0 },
      );
    } else {
      field.emitShockwave(
        { x: i * 2, y: 5, z: i },
        { startRadius: 1, maxRadius: 45, duration: i < 20 ? 1.5 : 8.0, time: 1.0 },
      );
    }
  }

  // Exact same Float32Array instances — zero reallocations!
  assert.equal(field.wakePos, posBufRef);
  assert.equal(field.wakeParams, paramsBufRef);
  assert.equal(field.totalWrites, 40);
  assert.equal(field.writeCursor, 40 % VOLUME_WAKE_MAX_SLOTS);
  assert.equal(field.activeWakeCount, VOLUME_WAKE_MAX_SLOTS);

  // Verify the wrapped entries (indices 32..39) replaced old slots 0..7
  let foundLatestShockwave = false;
  for (let i = 0; i < field.activeWakeCount; i++) {
    const o = i * 4;
    if (field.wakePos[o] === 39 * 2 && field.wakeParams[o + 3] === WAKE_MODE_SHOCKWAVE) {
      foundLatestShockwave = true;
      break;
    }
  }
  assert.equal(foundLatestShockwave, true, 'Latest wrapped shockwave must be present in packed active slots');

  // Advance time to t = 3.5s: short-lived entries (duration <= 2.0s born at t=1.0s) must expire!
  const remaining = field.update(3.5);
  assert.equal(field.wakePos, posBufRef);
  assert.equal(field.wakeParams, paramsBufRef);
  assert.ok(remaining > 0 && remaining < VOLUME_WAKE_MAX_SLOTS, `Expected partial expiration, got ${remaining}`);

  // All remaining entries must be packed contiguously in [0..remaining-1] and tail slots zeroed
  for (let i = 0; i < remaining; i++) {
    const o = i * 4;
    const duration = field.wakeParams[o + 2];
    assert.ok(duration >= 8.0, `Surviving slot ${i} should have duration >= 8.0, got ${duration}`);
    assert.ok(
      field.wakeParams[o + 3] === WAKE_MODE_TUNNEL || field.wakeParams[o + 3] === WAKE_MODE_SHOCKWAVE,
    );
  }
  for (let i = remaining; i < VOLUME_WAKE_MAX_SLOTS; i++) {
    assert.equal(field.wakeParams[i * 4 + 2], 0, `Expired tail slot ${i} must be zeroed`);
  }

  // Advance past all durations (t = 12.0s) -> 0 active entries
  assert.equal(field.update(12.0), 0);
  assert.equal(field.activeWakeCount, 0);
});

test('CloudLODSystem builds 3 single-draw-call rings, shares VolumeWakeField buffers, recycles around camera, and integrates with VoxelPotatoShader', () => {
  const wakeField = new VolumeWakeField();
  const clouds = new CloudLODSystem({
    wakeField,
    seed: 4207,
    cloudBaseY: 50,
    windVelocity: [4.0, 2.0],
  });

  // One entity per LOD tier = 3 total draw calls
  assert.ok(clouds.lod0 instanceof CloudLOD0Entity);
  assert.ok(clouds.lod1 instanceof CloudLOD1Entity);
  assert.ok(clouds.lod2 instanceof CloudLOD2Entity);
  assert.equal(clouds.group.children.length, 3);
  assert.ok(clouds.lod0.material instanceof CloudShaderMaterial);

  // Verify shader guards & mode uniforms
  assert.equal(clouds.lod0.material.uniforms.uWakeEnabled.value, 1.0);
  assert.equal(clouds.lod1.material.uniforms.uWakeEnabled.value, 0.0);
  assert.equal(clouds.lod2.material.uniforms.uBillboardMode.value, 1.0);
  assert.equal(clouds.lod0.material.uniforms.uWakePos.value, wakeField.wakePos);
  assert.equal(clouds.lod0.material.uniforms.uWakeParams.value, wakeField.wakeParams);
  assert.ok(CLOUD_VERTEX_SHADER.includes('uActiveWakeCount > 0'));
  assert.ok(CLOUD_FRAGMENT_SHADER.includes('dot(N, sunDir) * 0.5 + 0.5'));

  // Emit a tunnel wake & shockwave, then advance CloudLODSystem around a far-away camera
  wakeField.addWakePoint({ x: 10, y: 55, z: 10 }, { radius: 9, healDuration: 5, time: 1.0 });
  wakeField.emitShockwave({ x: 0, y: 2, z: 0 }, { startRadius: 1, maxRadius: 50, duration: 3, time: 1.0 });
  wakeField.update(1.5);

  const farCam = new Vector3(1400, 50, -900);
  for (let step = 0; step < 8; step++) {
    clouds.update(0.1, farCam, 1.5 + step * 0.1);
  }

  // Every LOD 0 cloud must seamlessly wrap within [-maxRadius, +maxRadius] of the far camera
  for (let i = 0; i < clouds.lod0.count; i++) {
    assert.ok(
      Math.abs(clouds.lod0.posX[i] - farCam.x) <= clouds.lod0.maxRadius + 1e-3,
      `LOD0 cloud ${i} X did not wrap around camera`,
    );
    assert.ok(
      Math.abs(clouds.lod0.posZ[i] - farCam.z) <= clouds.lod0.maxRadius + 1e-3,
      `LOD0 cloud ${i} Z did not wrap around camera`,
    );
  }
  assert.equal(clouds.lod0.material.uniforms.uActiveWakeCount.value, 2);

  // Atmosphere sync updates all 3 LOD materials cleanly
  clouds.applyAtmosphere({
    sunDir: new Vector3(0.2, 0.3, -0.9),
    sunColor: 0xffb36b,
    shadowColor: 0x3b4d6b,
    horizonColor: 0xf4a261,
    silverIntensity: 1.2,
  });
  assert.equal((clouds.lod2.material.uniforms.uSunColor.value as Color).getHex(), 0xffb36b);
  assert.equal(clouds.lod0.material.uniforms.uSilverIntensity.value, 1.2);

  // VoxelPotatoShader binds VolumeWakeField directly and guards shockwave ray-sphere fog clearing
  const voxelMat = createVoxelPotatoMaterial({ fogEnabled: true, wakeField });
  assert.equal(voxelMat.uniforms.uWakePos.value, wakeField.wakePos);
  assert.equal(voxelMat.uniforms.uWakeParams.value, wakeField.wakeParams);
  assert.equal(voxelMat.uniforms.uActiveWakeCount.value, 2);
  assert.ok(VOXEL_POTATO_FRAGMENT_SHADER.includes('if (uActiveWakeCount > 0)'));

  voxelMat.dispose();
  clouds.dispose();
});
