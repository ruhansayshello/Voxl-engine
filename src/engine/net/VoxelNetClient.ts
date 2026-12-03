import {
  MAX_VOXEL_BATCH_SIZE,
  parseServerMessage,
  sanitizePlayerName,
  sanitizeRoomId,
  type ClientToServerMessage,
  type NetConnectionStatus,
  type NetPlayerState,
  type NetVoxelEdit,
  type ServerErrorMessage,
  type ServerToClientMessage,
  type ServerVoxelBatchMessage,
  type ServerWelcomeMessage,
  type ServerWorldSeedMessage,
} from './protocol.js';

export interface InterpolatedRemotePlayer {
  id: string;
  name: string;
  colorHex: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  flying: boolean;
  speed: number;
}

interface SnapshotSample {
  t: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  flying: boolean;
}

interface RemotePlayerTrack {
  id: string;
  name: string;
  colorHex: number;
  samples: SnapshotSample[];
  lastX: number;
  lastY: number;
  lastZ: number;
  lastYaw: number;
  lastPitch: number;
  lastFlying: boolean;
}

/**
 * Shortest-angle interpolation (in radians) so remote avatars never spin 360deg across +/-PI.
 */
export function lerpAngleRad(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

/**
 * Smoothly interpolates remote player transforms using a small jitter buffer (default 90ms).
 * Decoupled from WebSockets so it can be unit-tested deterministically.
 */
export class RemotePlayerInterpolator {
  private readonly renderDelayMs: number;
  private readonly tracks = new Map<string, RemotePlayerTrack>();

  constructor(renderDelayMs = 90) {
    this.renderDelayMs = renderDelayMs;
  }

  upsertPlayer(player: NetPlayerState, nowMs = Date.now()): void {
    const existing = this.tracks.get(player.id);
    if (existing) {
      existing.name = player.name;
      existing.colorHex = player.colorHex;
      this.pushState(
        player.id,
        player.x,
        player.y,
        player.z,
        player.yaw,
        player.pitch,
        player.flying,
        nowMs,
      );
      return;
    }

    this.tracks.set(player.id, {
      id: player.id,
      name: player.name,
      colorHex: player.colorHex,
      samples: [
        {
          t: nowMs,
          x: player.x,
          y: player.y,
          z: player.z,
          yaw: player.yaw,
          pitch: player.pitch,
          flying: player.flying,
        },
      ],
      lastX: player.x,
      lastY: player.y,
      lastZ: player.z,
      lastYaw: player.yaw,
      lastPitch: player.pitch,
      lastFlying: player.flying,
    });
  }

  pushState(
    playerId: string,
    x: number,
    y: number,
    z: number,
    yaw: number,
    pitch: number,
    flying: boolean,
    nowMs = Date.now(),
  ): void {
    const track = this.tracks.get(playerId);
    if (!track) return;

    const samples = track.samples;
    const prev = samples.length > 0 ? samples[samples.length - 1] : null;
    // Snap cleanly on teleports (> 8m jump) so avatar does not streak across the map
    if (prev && Math.hypot(x - prev.x, y - prev.y, z - prev.z) > 8.0) {
      samples.length = 0;
    }

    samples.push({ t: nowMs, x, y, z, yaw, pitch, flying });
    if (samples.length > 12) {
      samples.splice(0, samples.length - 12);
    }
  }

  removePlayer(playerId: string): void {
    this.tracks.delete(playerId);
  }

  clear(): void {
    this.tracks.clear();
  }

  get size(): number {
    return this.tracks.size;
  }

  sampleAll(nowMs = Date.now()): InterpolatedRemotePlayer[] {
    const renderT = nowMs - this.renderDelayMs;
    const result: InterpolatedRemotePlayer[] = [];

    for (const track of this.tracks.values()) {
      const samples = track.samples;
      if (samples.length === 0) continue;

      let x = track.lastX;
      let y = track.lastY;
      let z = track.lastZ;
      let yaw = track.lastYaw;
      let pitch = track.lastPitch;
      let flying = track.lastFlying;
      let speed = 0;

      if (samples.length === 1 || renderT <= samples[0].t) {
        const s0 = samples[0];
        x = s0.x;
        y = s0.y;
        z = s0.z;
        yaw = s0.yaw;
        pitch = s0.pitch;
        flying = s0.flying;
      } else {
        const last = samples[samples.length - 1];
        if (renderT >= last.t) {
          x = last.x;
          y = last.y;
          z = last.z;
          yaw = last.yaw;
          pitch = last.pitch;
          flying = last.flying;
          const prev = samples[samples.length - 2];
          const dtSec = Math.max(0.016, (last.t - prev.t) / 1000);
          const staleMs = renderT - last.t;
          if (staleMs < 180) {
            speed = Math.hypot(last.x - prev.x, last.z - prev.z) / dtSec;
          }
        } else {
          // Find bracketing snapshots [a, b] containing renderT
          for (let i = 0; i < samples.length - 1; i++) {
            const a = samples[i];
            const b = samples[i + 1];
            if (renderT >= a.t && renderT <= b.t) {
              const span = Math.max(1, b.t - a.t);
              const alpha = (renderT - a.t) / span;
              x = a.x + (b.x - a.x) * alpha;
              y = a.y + (b.y - a.y) * alpha;
              z = a.z + (b.z - a.z) * alpha;
              yaw = lerpAngleRad(a.yaw, b.yaw, alpha);
              pitch = a.pitch + (b.pitch - a.pitch) * alpha;
              flying = b.flying;
              speed = Math.hypot(b.x - a.x, b.z - a.z) / (span / 1000);
              break;
            }
          }
        }
      }

      track.lastX = x;
      track.lastY = y;
      track.lastZ = z;
      track.lastYaw = yaw;
      track.lastPitch = pitch;
      track.lastFlying = flying;

      result.push({
        id: track.id,
        name: track.name,
        colorHex: track.colorHex,
        x,
        y,
        z,
        yaw,
        pitch,
        flying,
        speed,
      });
    }

    return result;
  }
}

export interface BrowserWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
}

export interface VoxelNetClientOptions {
  /** WebSocket endpoint URL (defaults to current browser host `/ws`). */
  url?: string;
  roomId?: string;
  playerName?: string;
  initialSeed?: number;
  autoReconnect?: boolean;
  /** Minimum interval between outgoing player transform packets (default 50ms = 20Hz). */
  stateSendIntervalMs?: number;
  /** Optional custom WebSocket factory (handy for Node tests or custom transports). */
  createWebSocket?: (url: string) => BrowserWebSocketLike;
}

export interface VoxelNetClientEventMap {
  status: (status: NetConnectionStatus) => void;
  welcome: (msg: ServerWelcomeMessage) => void;
  'player:joined': (player: NetPlayerState) => void;
  'player:left': (playerId: string) => void;
  'voxel:batch': (msg: ServerVoxelBatchMessage) => void;
  'world:seed': (msg: ServerWorldSeedMessage) => void;
  error: (msg: ServerErrorMessage) => void;
}

type EventKey = keyof VoxelNetClientEventMap;

export function resolveDefaultWebSocketUrl(): string {
  if (typeof window === 'undefined' || !window.location) {
    return 'ws://127.0.0.1:3000/ws';
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

/**
 * Real-time WebSocket multiplayer client built into @voxl.
 *
 * Features:
 * - Event-based communication with idempotent handlers
 * - Auto-reconnect with capped exponential backoff + pending edit queue flush
 * - 20 Hz throttled player state transmission with dirty-checking
 * - Built-in remote player interpolation + RTT ping/pong measurement
 */
export class VoxelNetClient {
  readonly interpolator = new RemotePlayerInterpolator(90);

  private readonly url: string;
  private readonly autoReconnect: boolean;
  private readonly stateSendIntervalMs: number;
  private readonly createWebSocket: (url: string) => BrowserWebSocketLike;

  private ws: BrowserWebSocketLike | null = null;
  private status: NetConnectionStatus = 'disconnected';
  private roomId: string;
  private playerName: string;
  private initialSeed: number;
  private localPlayerId: string | null = null;
  private rttMs = 0;

  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  // Pending edits buffered while disconnected (keyed by "x,y,z" for natural last-write-wins coalescing)
  private readonly pendingEdits = new Map<string, NetVoxelEdit>();

  // Dirty-check & throttle state for outgoing local player transform
  private lastSentStateMs = 0;
  private lastSentX = Number.NaN;
  private lastSentY = Number.NaN;
  private lastSentZ = Number.NaN;
  private lastSentYaw = Number.NaN;
  private lastSentPitch = Number.NaN;
  private lastSentFlying = false;

  private readonly listeners: { [K in EventKey]: Set<VoxelNetClientEventMap[K]> } = {
    status: new Set(),
    welcome: new Set(),
    'player:joined': new Set(),
    'player:left': new Set(),
    'voxel:batch': new Set(),
    'world:seed': new Set(),
    error: new Set(),
  };

  constructor(options: VoxelNetClientOptions = {}) {
    this.url = options.url ?? resolveDefaultWebSocketUrl();
    this.roomId = sanitizeRoomId(options.roomId, 'lobby');
    this.playerName = sanitizePlayerName(options.playerName, 'Explorer');
    this.initialSeed = options.initialSeed ?? 4207;
    this.autoReconnect = options.autoReconnect ?? true;
    this.stateSendIntervalMs = options.stateSendIntervalMs ?? 50;
    this.createWebSocket =
      options.createWebSocket ??
      ((targetUrl: string) => new WebSocket(targetUrl) as unknown as BrowserWebSocketLike);
  }

  getStatus(): NetConnectionStatus {
    return this.status;
  }

  getPlayerId(): string | null {
    return this.localPlayerId;
  }

  getRoomId(): string {
    return this.roomId;
  }

  getPlayerName(): string {
    return this.playerName;
  }

  getRttMs(): number {
    return this.rttMs;
  }

  getRemotePlayerCount(): number {
    return this.interpolator.size;
  }

  getTotalPlayerCount(): number {
    return this.status === 'connected' ? this.interpolator.size + 1 : 1;
  }

  on<K extends EventKey>(event: K, handler: VoxelNetClientEventMap[K]): () => void {
    this.listeners[event].add(handler);
    return () => {
      this.listeners[event].delete(handler);
    };
  }

  connect(): void {
    if (this.disposed) return;
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;

    this.clearReconnectTimer();
    this.setStatus(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting');

    let ws: BrowserWebSocketLike;
    try {
      ws = this.createWebSocket(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    const onOpen = () => {
      if (this.disposed || this.ws !== ws) return;
      this.reconnectAttempt = 0;
      this.setStatus('connected');
      this.sendRaw({
        type: 'join',
        roomId: this.roomId,
        name: this.playerName,
        seed: this.initialSeed,
      });
      this.startPingLoop();
    };

    const onMessage = (event: { data: unknown }) => {
      if (this.disposed || this.ws !== ws) return;
      const text = typeof event.data === 'string' ? event.data : String(event.data ?? '');
      const msg = parseServerMessage(text);
      if (!msg) return;
      this.handleServerMessage(msg);
    };

    const onClose = () => {
      if (this.ws !== ws) return;
      this.stopPingLoop();
      this.ws = null;
      this.localPlayerId = null;
      this.interpolator.clear();
      if (!this.disposed) {
        if (this.autoReconnect) {
          this.scheduleReconnect();
        } else {
          this.setStatus('disconnected');
        }
      }
    };

    const onError = () => {
      // Close event handles reconnect cleanly
    };

    ws.addEventListener('open', onOpen);
    ws.addEventListener('message', onMessage);
    ws.addEventListener('close', onClose);
    ws.addEventListener('error', onError);
  }

  disconnect(): void {
    this.clearReconnectTimer();
    this.stopPingLoop();
    const ws = this.ws;
    this.ws = null;
    this.localPlayerId = null;
    this.interpolator.clear();
    if (ws) {
      try {
        ws.close(1000, 'Client disconnect');
      } catch {
        // Ignore close errors
      }
    }
    this.setStatus('disconnected');
  }

  dispose(): void {
    this.disposed = true;
    this.pendingEdits.clear();
    this.disconnect();
    for (const key of Object.keys(this.listeners) as EventKey[]) {
      this.listeners[key].clear();
    }
  }

  /**
   * Switches to a different multiplayer room (clears pending edits from the previous room).
   */
  joinRoom(nextRoomId: string, nextName?: string, seed?: number): void {
    this.roomId = sanitizeRoomId(nextRoomId, 'lobby');
    if (nextName !== undefined) {
      this.playerName = sanitizePlayerName(nextName, this.playerName);
    }
    if (seed !== undefined) {
      this.initialSeed = seed;
    }
    this.pendingEdits.clear();
    this.interpolator.clear();

    if (this.ws && this.ws.readyState === 1) {
      this.sendRaw({
        type: 'join',
        roomId: this.roomId,
        name: this.playerName,
        seed: this.initialSeed,
      });
    } else if (!this.disposed) {
      this.connect();
    }
  }

  /**
   * Sends local player position/look state at most `stateSendIntervalMs` when changed.
   */
  sendLocalState(
    x: number,
    y: number,
    z: number,
    yaw: number,
    pitch: number,
    flying: boolean,
    nowMs = Date.now(),
  ): boolean {
    if (!this.ws || this.ws.readyState !== 1 || !this.localPlayerId) return false;
    if (nowMs - this.lastSentStateMs < this.stateSendIntervalMs) return false;

    const moved =
      Math.abs(x - this.lastSentX) > 0.005 ||
      Math.abs(y - this.lastSentY) > 0.005 ||
      Math.abs(z - this.lastSentZ) > 0.005 ||
      Math.abs(yaw - this.lastSentYaw) > 0.005 ||
      Math.abs(pitch - this.lastSentPitch) > 0.005 ||
      flying !== this.lastSentFlying;

    if (!moved) return false;

    this.lastSentStateMs = nowMs;
    this.lastSentX = x;
    this.lastSentY = y;
    this.lastSentZ = z;
    this.lastSentYaw = yaw;
    this.lastSentPitch = pitch;
    this.lastSentFlying = flying;

    return this.sendRaw({
      type: 'state',
      x: Math.round(x * 1000) / 1000,
      y: Math.round(y * 1000) / 1000,
      z: Math.round(z * 1000) / 1000,
      yaw: Math.round(yaw * 1000) / 1000,
      pitch: Math.round(pitch * 1000) / 1000,
      flying,
    });
  }

  /**
   * Sends a batch of voxel edits immediately when connected, or queues them for reconnect flush.
   */
  sendVoxelEdits(edits: NetVoxelEdit[]): void {
    if (edits.length === 0) return;

    if (!this.ws || this.ws.readyState !== 1 || !this.localPlayerId) {
      for (let i = 0; i < edits.length; i++) {
        const e = edits[i];
        this.pendingEdits.set(`${e.x},${e.y},${e.z}`, e);
      }
      return;
    }

    for (let offset = 0; offset < edits.length; offset += MAX_VOXEL_BATCH_SIZE) {
      const slice = edits.slice(offset, offset + MAX_VOXEL_BATCH_SIZE);
      this.sendRaw({ type: 'voxel:batch', edits: slice });
    }
  }

  /**
   * Requests an authoritative room seed change (clears room edits and syncs all peers).
   */
  sendWorldSeed(seed: number): void {
    this.initialSeed = seed;
    this.pendingEdits.clear();
    if (this.ws && this.ws.readyState === 1 && this.localPlayerId) {
      this.sendRaw({ type: 'world:seed', seed });
    }
  }

  sampleRemotePlayers(nowMs = Date.now()): InterpolatedRemotePlayer[] {
    return this.interpolator.sampleAll(nowMs);
  }

  private handleServerMessage(msg: ServerToClientMessage): void {
    switch (msg.type) {
      case 'welcome': {
        this.localPlayerId = msg.playerId;
        this.roomId = msg.roomId;
        this.initialSeed = msg.seed;
        this.interpolator.clear();
        const now = Date.now();
        for (const p of msg.players) {
          if (p.id === msg.playerId) continue;
          this.interpolator.upsertPlayer(p, now);
        }
        // Reset dirty transform cache so we immediately transmit our position to the room
        this.lastSentX = Number.NaN;
        this.emit('welcome', msg);
        // Flush any voxel edits buffered while offline/reconnecting
        this.flushPendingEdits();
        return;
      }

      case 'player:joined': {
        if (msg.player.id === this.localPlayerId) return;
        this.interpolator.upsertPlayer(msg.player, Date.now());
        this.emit('player:joined', msg.player);
        return;
      }

      case 'player:left': {
        this.interpolator.removePlayer(msg.playerId);
        this.emit('player:left', msg.playerId);
        return;
      }

      case 'player:state': {
        if (msg.playerId === this.localPlayerId) return;
        this.interpolator.pushState(
          msg.playerId,
          msg.x,
          msg.y,
          msg.z,
          msg.yaw,
          msg.pitch,
          msg.flying,
          Date.now(),
        );
        return;
      }

      case 'voxel:batch': {
        if (msg.playerId === this.localPlayerId) return;
        this.emit('voxel:batch', msg);
        return;
      }

      case 'world:seed': {
        this.initialSeed = msg.seed;
        this.emit('world:seed', msg);
        return;
      }

      case 'pong': {
        const rtt = Math.max(0, Date.now() - msg.t);
        this.rttMs = this.rttMs === 0 ? rtt : Math.round(this.rttMs * 0.7 + rtt * 0.3);
        return;
      }

      case 'error': {
        this.emit('error', msg);
        return;
      }
    }
  }

  private flushPendingEdits(): void {
    if (this.pendingEdits.size === 0) return;
    const queued = Array.from(this.pendingEdits.values());
    this.pendingEdits.clear();
    this.sendVoxelEdits(queued);
  }

  private sendRaw(msg: ClientToServerMessage): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  private setStatus(next: NetConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.emit('status', next);
  }

  private emit<K extends EventKey>(
    event: K,
    ...args: Parameters<VoxelNetClientEventMap[K]>
  ): void {
    for (const fn of this.listeners[event]) {
      (fn as (...a: Parameters<VoxelNetClientEventMap[K]>) => void)(...args);
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    this.setStatus('reconnecting');
    const delayMs = Math.min(8000, 1000 * Math.pow(2, Math.min(this.reconnectAttempt, 3)));
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.disposed) this.connect();
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.sendRaw({ type: 'ping', t: Date.now() });
    this.pingTimer = setInterval(() => {
      this.sendRaw({ type: 'ping', t: Date.now() });
    }, 5000);
  }

  private stopPingLoop(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }
}
