/**
 * @voxl Multiplayer Protocol & Shared Runtime Validators
 *
 * Strictly validated, minimal-payload event protocol shared by both
 * VoxelMultiplayerServer (authoritative Node WebSocket room server) and
 * VoxelNetClient (browser/Node WebSocket client).
 */

export const NET_PROTOCOL_VERSION = 1;
export const MAX_ROOM_ID_LEN = 24;
export const MAX_PLAYER_NAME_LEN = 20;
export const MAX_VOXEL_BATCH_SIZE = 128;
export const MAX_VOXEL_COORD = 100_000;
export const MAX_WORLD_COORD_M = 10_000;
export const MAX_ROOM_PLAYERS = 32;
export const MAX_ROOM_VOXEL_EDITS = 20_000;
export const MAX_ROOMS = 64;

export type NetConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export interface NetVoxelEdit {
  x: number;
  y: number;
  z: number;
  blockId: number;
}

export interface NetPlayerState {
  id: string;
  name: string;
  colorHex: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  flying: boolean;
  updatedAt: number;
}

export interface NetRoomSummary {
  roomId: string;
  playerCount: number;
  editCount: number;
  seed: number;
}

// ---------------------------------------------------------------------------
// Client -> Server Messages
// ---------------------------------------------------------------------------

export interface ClientJoinMessage {
  type: 'join';
  roomId?: string;
  name?: string;
  seed?: number;
}

export interface ClientStateMessage {
  type: 'state';
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  flying: boolean;
}

export interface ClientVoxelBatchMessage {
  type: 'voxel:batch';
  edits: NetVoxelEdit[];
}

export interface ClientWorldSeedMessage {
  type: 'world:seed';
  seed: number;
}

export interface ClientPingMessage {
  type: 'ping';
  t: number;
}

export type ClientToServerMessage =
  | ClientJoinMessage
  | ClientStateMessage
  | ClientVoxelBatchMessage
  | ClientWorldSeedMessage
  | ClientPingMessage;

// ---------------------------------------------------------------------------
// Server -> Client Messages
// ---------------------------------------------------------------------------

export interface ServerWelcomeMessage {
  type: 'welcome';
  protocol: number;
  playerId: string;
  roomId: string;
  seed: number;
  seq: number;
  players: NetPlayerState[];
  edits: NetVoxelEdit[];
}

export interface ServerPlayerJoinedMessage {
  type: 'player:joined';
  player: NetPlayerState;
}

export interface ServerPlayerLeftMessage {
  type: 'player:left';
  playerId: string;
}

export interface ServerPlayerStateMessage {
  type: 'player:state';
  playerId: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  flying: boolean;
  serverTime: number;
}

export interface ServerVoxelBatchMessage {
  type: 'voxel:batch';
  playerId: string;
  seq: number;
  edits: NetVoxelEdit[];
}

export interface ServerWorldSeedMessage {
  type: 'world:seed';
  playerId: string;
  seed: number;
  seq: number;
}

export interface ServerPongMessage {
  type: 'pong';
  t: number;
  serverTime: number;
}

export interface ServerErrorMessage {
  type: 'error';
  code: string;
  message: string;
}

export type ServerToClientMessage =
  | ServerWelcomeMessage
  | ServerPlayerJoinedMessage
  | ServerPlayerLeftMessage
  | ServerPlayerStateMessage
  | ServerVoxelBatchMessage
  | ServerWorldSeedMessage
  | ServerPongMessage
  | ServerErrorMessage;

// ---------------------------------------------------------------------------
// Sanitization & Validation Helpers (Defends against untrusted payloads)
// ---------------------------------------------------------------------------

export const PLAYER_AVATAR_PALETTE: readonly number[] = [
  0x38bdf8, // sky blue
  0xf97316, // vibrant orange
  0xa855f7, // violet
  0x22c55e, // emerald
  0xf43f5e, // rose
  0xeab308, // amber
  0x14b8a6, // teal
  0xec4899, // pink
];

export function sanitizeRoomId(raw: unknown, fallback = 'lobby'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, MAX_ROOM_ID_LEN);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function sanitizePlayerName(raw: unknown, fallback = 'Explorer'): string {
  if (typeof raw !== 'string') return fallback;
  // Strip control characters and angle brackets to guarantee plain-text names
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, MAX_PLAYER_NAME_LEN);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function sanitizeSeed(raw: unknown, fallback = 4207): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  const n = Math.floor(Math.abs(raw)) % 1_000_000;
  return n >= 1 ? n : fallback;
}

export function isFiniteCoord(v: unknown, limit = MAX_WORLD_COORD_M): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= -limit && v <= limit;
}

export function validateVoxelEdit(raw: unknown): NetVoxelEdit | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const x = r.x;
  const y = r.y;
  const z = r.z;
  const blockId = r.blockId;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof z !== 'number' ||
    typeof blockId !== 'number'
  ) {
    return null;
  }
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    !Number.isInteger(z) ||
    !Number.isInteger(blockId)
  ) {
    return null;
  }
  if (
    x < -MAX_VOXEL_COORD ||
    x > MAX_VOXEL_COORD ||
    y < -MAX_VOXEL_COORD ||
    y > MAX_VOXEL_COORD ||
    z < -MAX_VOXEL_COORD ||
    z > MAX_VOXEL_COORD ||
    blockId < 0 ||
    blockId > 255
  ) {
    return null;
  }
  return { x, y, z, blockId };
}

export function parseClientMessage(rawText: string): ClientToServerMessage | null {
  if (typeof rawText !== 'string' || rawText.length === 0 || rawText.length > 32_768) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const msg = parsed as Record<string, unknown>;
  const type = msg.type;

  if (type === 'join') {
    return {
      type: 'join',
      roomId: typeof msg.roomId === 'string' ? sanitizeRoomId(msg.roomId) : undefined,
      name: typeof msg.name === 'string' ? sanitizePlayerName(msg.name) : undefined,
      seed: typeof msg.seed === 'number' ? sanitizeSeed(msg.seed) : undefined,
    };
  }

  if (type === 'state') {
    if (
      !isFiniteCoord(msg.x) ||
      !isFiniteCoord(msg.y) ||
      !isFiniteCoord(msg.z) ||
      typeof msg.yaw !== 'number' ||
      !Number.isFinite(msg.yaw) ||
      typeof msg.pitch !== 'number' ||
      !Number.isFinite(msg.pitch)
    ) {
      return null;
    }
    const clampedPitch = Math.max(-Math.PI * 0.5, Math.min(Math.PI * 0.5, msg.pitch));
    return {
      type: 'state',
      x: msg.x,
      y: msg.y,
      z: msg.z,
      yaw: msg.yaw,
      pitch: clampedPitch,
      flying: Boolean(msg.flying),
    };
  }

  if (type === 'voxel:batch') {
    if (!Array.isArray(msg.edits) || msg.edits.length === 0) return null;
    const count = Math.min(msg.edits.length, MAX_VOXEL_BATCH_SIZE);
    const validEdits: NetVoxelEdit[] = [];
    for (let i = 0; i < count; i++) {
      const edit = validateVoxelEdit(msg.edits[i]);
      if (edit) validEdits.push(edit);
    }
    if (validEdits.length === 0) return null;
    return { type: 'voxel:batch', edits: validEdits };
  }

  if (type === 'world:seed') {
    if (typeof msg.seed !== 'number' || !Number.isFinite(msg.seed)) return null;
    return { type: 'world:seed', seed: sanitizeSeed(msg.seed) };
  }

  if (type === 'ping') {
    const t = typeof msg.t === 'number' && Number.isFinite(msg.t) ? msg.t : Date.now();
    return { type: 'ping', t };
  }

  return null;
}

export function parseServerMessage(rawText: string): ServerToClientMessage | null {
  if (typeof rawText !== 'string' || rawText.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const msg = parsed as Record<string, unknown>;
  if (typeof msg.type !== 'string') return null;
  return parsed as ServerToClientMessage;
}
