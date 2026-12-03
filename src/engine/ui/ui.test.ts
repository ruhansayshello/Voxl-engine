import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera } from '../cameras/Camera';
import { Vector3 } from '../math/Vector3';
import {
  InGameHud,
   createComputed,
  createSignal,
  projectWorldToScreen,
} from './index';

test('Signal notifies subscribers in O(1), skips identical values, and unsubscribes cleanly', () => {
  const count = createSignal(10);
  const log: Array<[number, number]> = [];

  const unsub = count.subscribe((val, prev) => {
    log.push([val, prev]);
  });

  // Immediate invocation on subscribe
  assert.equal(log.length, 1);
  assert.deepEqual(log[0], [10, 10]);

  // Setting identical value does not notify
  count.set(10);
  assert.equal(log.length, 1);

  // Updating value notifies once with (next, prev)
  count.update((n) => n + 5);
  assert.equal(count.get(), 15);
  assert.equal(log.length, 2);
  assert.deepEqual(log[1], [15, 10]);

  unsub();
  assert.equal(count.subscriberCount, 0);
  count.set(99);
  assert.equal(log.length, 2);
});

test('createComputed derives reactive values from multiple signals', () => {
  const a = createSignal(3);
  const b = createSignal(4);
  const { signal: sum, dispose } = createComputed(() => a.get() + b.get(), [a, b]);

  assert.equal(sum.get(), 7);
  a.set(10);
  assert.equal(sum.get(), 14);
  b.set(20);
  assert.equal(sum.get(), 30);

  dispose();
});

test('projectWorldToScreen & InGameHud project 3D world positions through PerspectiveCamera', () => {
  const camera = new PerspectiveCamera(60, 1440 / 900, 0.1, 200);
  camera.position.set(0, 10, 20);
  camera.lookAt(new Vector3(0, 10, 0));
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  // Point directly at camera look center should project to (720, 450)
  const centerProj = projectWorldToScreen(new Vector3(0, 10, 0), camera, 1440, 900);
  assert.equal(centerProj.visible, true);
  assert.ok(Math.abs(centerProj.x - 720) < 0.5);
  assert.ok(Math.abs(centerProj.y - 450) < 0.5);

  // Point behind the camera should be marked invisible
  const behindProj = projectWorldToScreen(new Vector3(0, 10, 50), camera, 1440, 900);
  assert.equal(behindProj.visible, false);

  // InGameHud variable & marker store works without DOM mounted
  const hud = new InGameHud();
  hud.setVariable('Score', 250);
  assert.equal(hud.getVariable('Score'), 250);
  hud.setMarker({
    id: 'watchtower',
    label: 'Watchtower Beacon',
    worldPosition: new Vector3(0, 10, 0),
  });
  assert.equal(hud.markers.size, 1);
  hud.dispose();
  assert.equal(hud.markers.size, 0);
});
