import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocketServer, WebSocket as WsClient } from 'ws';
import { Scene } from '../scenes/Scene';
import {
  RemoteAvatarManager,
  RemotePlayerInterpolator,
  VoxelMultiplayerServer,
  VoxelNetClient,
  lerpAngleRad,
  parseClientMessage,
  sanitizePlayerName,
  sanitizeRoomId,
  validateVoxelEdit,
  type BrowserWebSocketLike,
  type NetSocketLike,
  type ServerVoxelBatchMessage,
  type ServerWelcomeMessage,
  type ServerWorldSeedMessage,
} from './index';

test('Multiplayer protocol validators sanitize inputs and reject malformed or out-of-range payloads', () => {
  assert.equal(sanitizeRoomId('  My Room! #1  '), 'myroom1');
  assert.equal(sanitizeRoomId('../../../etc/passwd'), 'etcpasswd');
  assert.equal(sanitizeRoomId('   ', 'lobby'), 'lobby');

  assert.equal(sanitizePlayerName('<script>alert(1)</script>'), 'scriptalert(1)/scrip');
  assert.equal(sanitizePlayerName('  Alice_99  '), 'Alice_99');
  assert.equal(sanitizePlayerName('   ', 'Explorer'), 'Explorer');

  assert.deepEqual(validateVoxelEdit({ x: 10, y: 20, z: -5, blockId: 4 }), {
    x: 10,
    y: 20,
    z: -5,
    blockId: 4,
  });
  assert.equal(validateVoxelEdit({ x: 1.5, y: 2, z: 3, blockId: 4 }), null);
  assert.equal(validateVoxelEdit({ x: 999_999, y: 0, z: 0, blockId: 1 }), null);
  assert.equal(validateVoxelEdit({ x: 0, y: 0, z: 0, blockId: 300 }), null);

  assert.equal(parseClientMessage('{invalid json'), null);
  assert.equal(parseClientMessage(JSON.stringify({ type: 'state', x: Number.NaN, y: 0, z: 0, yaw: 0, pitch: 0 })), null);
  assert.equal(parseClientMessage(JSON.stringify({ type: 'state', x: 999999, y: 0, z: 0, yaw: 0, pitch: 0 })), null);

  const validState = parseClientMessage(
    JSON.stringify({ type: 'state', x: 1, y: 2, z: 3, yaw: 0.5, pitch: 9.0, flying: true }),
  );
  assert.ok(validState && validState.type === 'state');
  assert.ok(validState.pitch <= Math.PI * 0.5 + 1e-6, 'Pitch must be clamped safely');
});

test('RemotePlayerInterpolator smoothly interpolates positions and shortest-angle yaw across +/-PI, and RemoteAvatarManager tracks meshes', () => {
  const interp = new RemotePlayerInterpolator(100);
  interp.upsertPlayer(
    {
      id: 'p1',
      name: 'Alice',
      colorHex: 0x38bdf8,
      x: 0,
      y: 2,
      z: 0,
      yaw: Math.PI - 0.1,
      pitch: 0,
      flying: false,
      updatedAt: 1000,
    },
    1000,
  );
  interp.pushState('p1', 4, 2, 0, -Math.PI + 0.1, 0.2, false, 1100);

  // Sample at now=1150 -> renderT=1050 (midpoint between 1000 and 1100)
  const mid = interp.sampleAll(1150);
  assert.equal(mid.length, 1);
  assert.ok(Math.abs(mid[0].x - 2.0) < 1e-3, `Expected midpoint x=2, got ${mid[0].x}`);
  // Shortest path from +(PI - 0.1) to -(PI - 0.1) passes through PI (abs(yaw) ~ PI)
  assert.ok(
    Math.abs(Math.abs(mid[0].yaw) - Math.PI) < 0.05,
    `Shortest angle across +/-PI should stay near +/-PI, got ${mid[0].yaw}`,
  );
  assert.ok(Math.abs(lerpAngleRad(0, Math.PI * 0.5, 0.5) - Math.PI * 0.25) < 1e-6);

  // Large jump (> 8m) snaps cleanly instead of streaking across the map
  interp.pushState('p1', 30, 2, 0, 0, 0, false, 1200);
  const snapped = interp.sampleAll(1250);
  assert.equal(snapped[0].x, 30);

  // RemoteAvatarManager creates, animates, and removes 3D voxel avatars cleanly
  const scene = new Scene();
  const avatars = new RemoteAvatarManager(scene);
  avatars.sync(mid, 1 / 60, 1.0);
  assert.equal(avatars.count, 1);
  assert.equal(scene.children.length, 1);

  avatars.sync([], 1 / 60, 2.0);
  assert.equal(avatars.count, 0);
  assert.equal(scene.children.length, 0);
  avatars.dispose();
});

test('VoxelMultiplayerServer + VoxelNetClient end-to-end real WebSocket sync, late-join snapshot, seed reset, room isolation, and reconnect edit flush', async () => {
  const mpServer = new VoxelMultiplayerServer({ defaultSeed: 4207 });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 });
  const httpServer = http.createServer();

  wss.on('connection', (ws) => {
    const adapter = ws as unknown as NetSocketLike;
    mpServer.handleConnection(adapter);
    ws.on('message', (data) => {
      mpServer.handleMessage(adapter, typeof data === 'string' ? data : data.toString('utf8'));
    });
    ws.on('close', () => mpServer.handleDisconnect(adapter));
  });

  httpServer.on('upgrade', (req, socket, head) => {
    if ((req.url || '/').split('?')[0] !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const addr = httpServer.address();
  assert.ok(addr && typeof addr === 'object');
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;

  const wsFactory = (url: string): BrowserWebSocketLike =>
    new WsClient(url) as unknown as BrowserWebSocketLike;

  const clientA = new VoxelNetClient({
    url: wsUrl,
    roomId: 'alpha',
    playerName: 'Alice',
    autoReconnect: false,
    stateSendIntervalMs: 0,
    createWebSocket: wsFactory,
  });
  const clientB = new VoxelNetClient({
    url: wsUrl,
    roomId: 'alpha',
    playerName: 'Bob',
    autoReconnect: false,
    stateSendIntervalMs: 0,
    createWebSocket: wsFactory,
  });
  const clientOther = new VoxelNetClient({
    url: wsUrl,
    roomId: 'beta',
    playerName: 'Carol',
    autoReconnect: false,
    stateSendIntervalMs: 0,
    createWebSocket: wsFactory,
  });

  try {
    // 1. Connect Client A and Client B to room "alpha", Client C to room "beta"
    const welcomeA = new Promise<ServerWelcomeMessage>((res) => clientA.on('welcome', res));
    clientA.connect();
    const wA = await welcomeA;
    assert.equal(wA.roomId, 'alpha');
    assert.equal(wA.seed, 4207);

    const joinedOnA = new Promise<string>((res) => clientA.on('player:joined', (p) => res(p.name)));
    const welcomeB = new Promise<ServerWelcomeMessage>((res) => clientB.on('welcome', res));
    clientB.connect();
    const [wB, joinedName] = await Promise.all([welcomeB, joinedOnA]);
    assert.equal(wB.players.length, 2);
    assert.equal(joinedName, 'Bob');

    // Connect Carol in separate room "beta" — must NOT receive "alpha" edits
    const welcomeOther = new Promise<ServerWelcomeMessage>((res) => clientOther.on('welcome', res));
    let otherGotAlphaEdit = false;
    clientOther.on('voxel:batch', () => {
      otherGotAlphaEdit = true;
    });
    clientOther.connect();
    await welcomeOther;
    assert.equal(mpServer.getRoomSummaries().length, 2);

    // 2. Client A broadcasts movement state -> Client B receives interpolated transform
    clientA.sendLocalState(12.5, 4.0, -3.25, 1.2, -0.1, true, Date.now());
    await new Promise((r) => setTimeout(r, 120));
    const sampledOnB = clientB.sampleRemotePlayers(Date.now() + 120);
    assert.equal(sampledOnB.length, 1);
    assert.ok(Math.abs(sampledOnB[0].x - 12.5) < 0.01);
    assert.equal(sampledOnB[0].flying, true);

    // 3. Client A sends 5cm voxel edits -> Client B receives exact batch
    const batchOnB = new Promise<ServerVoxelBatchMessage>((res) => clientB.on('voxel:batch', res));
    clientA.sendVoxelEdits([
      { x: 40, y: 12, z: 45, blockId: 6 },
      { x: 41, y: 12, z: 45, blockId: 0 },
    ]);
    const receivedBatch = await batchOnB;
    assert.equal(receivedBatch.edits.length, 2);
    assert.deepEqual(receivedBatch.edits[0], { x: 40, y: 12, z: 45, blockId: 6 });

    // 4. Late joiner in "alpha" receives all persisted voxel edits in initial welcome snapshot
    const lateClient = new VoxelNetClient({
      url: wsUrl,
      roomId: 'alpha',
      playerName: 'Dave',
      autoReconnect: false,
      createWebSocket: wsFactory,
    });
    const welcomeLate = new Promise<ServerWelcomeMessage>((res) => lateClient.on('welcome', res));
    lateClient.connect();
    const wLate = await welcomeLate;
    assert.equal(wLate.edits.length, 2, 'Late joiner must receive authoritative room voxel edits');
    lateClient.dispose();

    // 5. Disconnect Client B, queue an offline edit, reconnect, and verify it flushes to Client A
    clientB.disconnect();
    await new Promise((r) => setTimeout(r, 40));
    clientB.sendVoxelEdits([{ x: 55, y: 15, z: 55, blockId: 7 }]);

    const flushedOnA = new Promise<ServerVoxelBatchMessage>((res) => clientA.on('voxel:batch', res));
    clientB.connect();
    const flushed = await flushedOnA;
    assert.deepEqual(flushed.edits[0], { x: 55, y: 15, z: 55, blockId: 7 });

    // 6. Authoritative world seed reset clears room edits & notifies everyone in room "alpha"
    const seedOnB = new Promise<ServerWorldSeedMessage>((res) => clientB.on('world:seed', res));
    clientA.sendWorldSeed(9911);
    const seedMsg = await seedOnB;
    assert.equal(seedMsg.seed, 9911);
    const alphaSummary = mpServer.getRoomSummaries().find((r) => r.roomId === 'alpha');
    assert.ok(alphaSummary);
    assert.equal(alphaSummary.seed, 9911);
    assert.equal(alphaSummary.editCount, 0);

    // 7. Room isolation check: Carol in "beta" never received "alpha" edits
    assert.equal(otherGotAlphaEdit, false, 'Rooms must remain strictly isolated');
  } finally {
    clientA.dispose();
    clientB.dispose();
    clientOther.dispose();
    for (const c of wss.clients) c.terminate();
    wss.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
});
