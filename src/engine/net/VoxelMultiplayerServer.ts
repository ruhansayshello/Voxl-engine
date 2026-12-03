import {
  MAX_ROOMS,
  MAX_ROOM_PLAYERS,
  MAX_ROOM_VOXEL_EDITS,
  NET_PROTOCOL_VERSION,
  PLAYER_AVATAR_PALETTE,
  parseClientMessage,
  sanitizePlayerName,
  sanitizeRoomId,
  sanitizeSeed,
  type NetPlayerState,
  type NetRoomSummary,
  type NetVoxelEdit,
  type ServerToClientMessage,
} from './protocol.ts';

/**
 * Minimal socket interface compatible with both `ws.WebSocket` and unit-test mocks.
 */
export interface NetSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export const NET_SOCKET_OPEN = 1;

interface ConnectedClient {
  id: string;
  socket: NetSocketLike;
  roomId: string | null;
  name: string;
  colorHex: number;
  editTokens: number;
  lastTokenRefillMs: number;
}

interface RoomState {
  id: string;
  seed: number;
  seq: number;
  players: Map<string, NetPlayerState>;
  clients: Map<string, ConnectedClient>;
  /** Last-write-wins voxel edit table keyed by "x,y,z" -> blockId. */
  voxelEdits: Map<string, NetVoxelEdit>;
  colorCursor: number;
}

export interface VoxelMultiplayerServerOptions {
  defaultSeed?: number;
  maxRooms?: number;
  maxPlayersPerRoom?: number;
  maxEditsPerRoom?: number;
  maxEditsPerSecond?: number;
  /** Optional spatial interest radius in meters for player state & voxel batch broadcasts (Infinity = global room). */
  interestRadiusM?: number;
  /** World voxel scale in meters used when converting voxel edit coords to meters for interest culling (default 0.05). */
  voxelSizeM?: number;
}

/**
 * Authoritative room-based multiplayer server for @voxl worlds.
 *
 * - Server is the single source of truth for player IDs, room seed, and voxel edits.
 * - Strict validation, edit-batch compaction, & per-client rate limiting on all untrusted WebSocket messages.
 * - Room-isolated broadcasts with optional spatial interest management and automatic empty-room cleanup.
 */
export class VoxelMultiplayerServer {
  private readonly defaultSeed: number;
  private readonly maxRooms: number;
  private readonly maxPlayersPerRoom: number;
  private readonly maxEditsPerRoom: number;
  private readonly maxEditsPerSecond: number;
  private readonly interestRadiusM: number;
  private readonly voxelSizeM: number;

  private readonly rooms = new Map<string, RoomState>();
  private readonly clientsBySocket = new Map<NetSocketLike, ConnectedClient>();
  private nextPlayerSeq = 1;

  constructor(options: VoxelMultiplayerServerOptions = {}) {
    this.defaultSeed = options.defaultSeed ?? 4207;
    this.maxRooms = options.maxRooms ?? MAX_ROOMS;
    this.maxPlayersPerRoom = options.maxPlayersPerRoom ?? MAX_ROOM_PLAYERS;
    this.maxEditsPerRoom = options.maxEditsPerRoom ?? MAX_ROOM_VOXEL_EDITS;
    this.maxEditsPerSecond = options.maxEditsPerSecond ?? 320;
    this.interestRadiusM = options.interestRadiusM ?? Infinity;
    this.voxelSizeM = Math.max(0.01, options.voxelSizeM ?? 0.05);
  }

  /**
   * Registers a new WebSocket connection and optionally joins an initial room from URL query params.
   */
  handleConnection(
    socket: NetSocketLike,
    initialJoin?: { roomId?: string; name?: string; seed?: number },
  ): string {
    const id = `p${this.nextPlayerSeq++}_${Math.random().toString(36).slice(2, 6)}`;
    const client: ConnectedClient = {
      id,
      socket,
      roomId: null,
      name: sanitizePlayerName(initialJoin?.name, `Player ${this.nextPlayerSeq - 1}`),
      colorHex: PLAYER_AVATAR_PALETTE[(this.nextPlayerSeq - 2) % PLAYER_AVATAR_PALETTE.length],
      editTokens: this.maxEditsPerSecond,
      lastTokenRefillMs: Date.now(),
    };
    this.clientsBySocket.set(socket, client);

    if (initialJoin?.roomId) {
      this.joinRoom(client, sanitizeRoomId(initialJoin.roomId), client.name, initialJoin.seed);
    }
    return id;
  }

  /**
   * Processes a raw JSON text frame from a connected client socket.
   */
  handleMessage(socket: NetSocketLike, rawData: string): void {
    const client = this.clientsBySocket.get(socket);
    if (!client) return;

    const msg = parseClientMessage(rawData);
    if (!msg) {
      this.sendTo(socket, {
        type: 'error',
        code: 'INVALID_PAYLOAD',
        message: 'Malformed or out-of-range multiplayer message.',
      });
      return;
    }

    switch (msg.type) {
      case 'join': {
        const roomId = sanitizeRoomId(msg.roomId, 'lobby');
        const nextName = msg.name ? sanitizePlayerName(msg.name, client.name) : client.name;
        this.joinRoom(client, roomId, nextName, msg.seed);
        return;
      }

      case 'ping': {
        this.sendTo(socket, { type: 'pong', t: msg.t, serverTime: Date.now() });
        return;
      }

      case 'state': {
        if (!client.roomId) return;
        const room = this.rooms.get(client.roomId);
        if (!room) return;
        const player = room.players.get(client.id);
        if (!player) return;

        const now = Date.now();
        player.x = msg.x;
        player.y = msg.y;
        player.z = msg.z;
        player.yaw = msg.yaw;
        player.pitch = msg.pitch;
        player.flying = msg.flying;
        player.updatedAt = now;

        this.broadcastToRoom(
          room,
          {
            type: 'player:state',
            playerId: client.id,
            x: msg.x,
            y: msg.y,
            z: msg.z,
            yaw: msg.yaw,
            pitch: msg.pitch,
            flying: msg.flying,
            serverTime: now,
          },
          client.id,
          { x: msg.x, z: msg.z },
        );
        return;
      }

      case 'voxel:batch': {
        if (!client.roomId) return;
        const room = this.rooms.get(client.roomId);
        if (!room) return;

        if (!this.consumeEditTokens(client, msg.edits.length)) {
          this.sendTo(socket, {
            type: 'error',
            code: 'RATE_LIMITED',
            message: 'Voxel edit rate limit exceeded.',
          });
          return;
        }

        // Last-write-wins delta compaction within the batch eliminates redundant overwrites on the wire
        const compactedMap = new Map<string, NetVoxelEdit>();
        let sumX = 0;
        let sumZ = 0;
        for (let i = 0; i < msg.edits.length; i++) {
          const edit = msg.edits[i];
          const key = `${edit.x},${edit.y},${edit.z}`;
          compactedMap.set(key, edit);
        }

        const accepted: NetVoxelEdit[] = [];
        for (const [key, edit] of compactedMap) {
          // FIFO eviction when hitting room edit memory ceiling
          if (!room.voxelEdits.has(key) && room.voxelEdits.size >= this.maxEditsPerRoom) {
            const oldestKey = room.voxelEdits.keys().next().value;
            if (oldestKey !== undefined) room.voxelEdits.delete(oldestKey);
          }
          room.voxelEdits.set(key, edit);
          accepted.push(edit);
          sumX += edit.x * this.voxelSizeM;
          sumZ += edit.z * this.voxelSizeM;
        }

        const origin =
          accepted.length > 0
            ? { x: sumX / accepted.length, z: sumZ / accepted.length }
            : undefined;

        room.seq++;
        // Broadcast authoritative compacted delta to peers in interest radius
        this.broadcastToRoom(
          room,
          {
            type: 'voxel:batch',
            playerId: client.id,
            seq: room.seq,
            edits: accepted,
          },
          client.id,
          origin,
        );
        return;
      }

      case 'world:seed': {
        if (!client.roomId) return;
        const room = this.rooms.get(client.roomId);
        if (!room) return;

        const nextSeed = sanitizeSeed(msg.seed, this.defaultSeed);
        room.seed = nextSeed;
        room.voxelEdits.clear();
        room.seq++;

        this.broadcastToRoom(room, {
          type: 'world:seed',
          playerId: client.id,
          seed: nextSeed,
          seq: room.seq,
        });
        return;
      }
    }
  }

  /**
   * Cleans up client membership and notifies peers on disconnect.
   */
  handleDisconnect(socket: NetSocketLike): void {
    const client = this.clientsBySocket.get(socket);
    if (!client) return;
    this.clientsBySocket.delete(socket);
    this.leaveCurrentRoom(client);
  }

  /**
   * Returns a read-only snapshot of currently active rooms for `/api/rooms`.
   */
  getRoomSummaries(): NetRoomSummary[] {
    const list: NetRoomSummary[] = [];
    for (const room of this.rooms.values()) {
      list.push({
        roomId: room.id,
        playerCount: room.players.size,
        editCount: room.voxelEdits.size,
        seed: room.seed,
      });
    }
    return list;
  }

  getTotalPlayerCount(): number {
    return this.clientsBySocket.size;
  }

  private joinRoom(
    client: ConnectedClient,
    roomId: string,
    name: string,
    requestedSeed?: number,
  ): void {
    // Idempotent: if already in this room, just refresh snapshot & name
    if (client.roomId === roomId) {
      const existingRoom = this.rooms.get(roomId);
      if (existingRoom) {
        const existingPlayer = existingRoom.players.get(client.id);
        if (existingPlayer) existingPlayer.name = name;
        client.name = name;
        this.sendWelcome(client, existingRoom);
        return;
      }
    }

    this.leaveCurrentRoom(client);

    let room = this.rooms.get(roomId);
    if (!room) {
      if (this.rooms.size >= this.maxRooms) {
        this.sendTo(client.socket, {
          type: 'error',
          code: 'SERVER_FULL',
          message: 'Maximum active rooms reached.',
        });
        return;
      }
      room = {
        id: roomId,
        seed: sanitizeSeed(requestedSeed, this.defaultSeed),
        seq: 0,
        players: new Map(),
        clients: new Map(),
        voxelEdits: new Map(),
        colorCursor: 0,
      };
      this.rooms.set(roomId, room);
    }

    if (room.players.size >= this.maxPlayersPerRoom) {
      this.sendTo(client.socket, {
        type: 'error',
        code: 'ROOM_FULL',
        message: `Room "${roomId}" is full.`,
      });
      return;
    }

    client.name = name;
    client.roomId = roomId;
    client.colorHex = PLAYER_AVATAR_PALETTE[room.colorCursor % PLAYER_AVATAR_PALETTE.length];
    room.colorCursor++;

    const playerState: NetPlayerState = {
      id: client.id,
      name: client.name,
      colorHex: client.colorHex,
      x: 2.7,
      y: 2.8,
      z: 6.6,
      yaw: -0.78,
      pitch: -0.05,
      flying: false,
      updatedAt: Date.now(),
    };

    room.players.set(client.id, playerState);
    room.clients.set(client.id, client);

    // 1. Send authoritative full snapshot to the joining player
    this.sendWelcome(client, room);

    // 2. Notify existing peers in the room
    this.broadcastToRoom(
      room,
      {
        type: 'player:joined',
        player: playerState,
      },
      client.id,
    );
  }

  private leaveCurrentRoom(client: ConnectedClient): void {
    if (!client.roomId) return;
    const room = this.rooms.get(client.roomId);
    client.roomId = null;
    if (!room) return;

    room.players.delete(client.id);
    room.clients.delete(client.id);

    this.broadcastToRoom(room, {
      type: 'player:left',
      playerId: client.id,
    });

    if (room.clients.size === 0) {
      this.rooms.delete(room.id);
    }
  }

  private sendWelcome(client: ConnectedClient, room: RoomState): void {
    this.sendTo(client.socket, {
      type: 'welcome',
      protocol: NET_PROTOCOL_VERSION,
      playerId: client.id,
      roomId: room.id,
      seed: room.seed,
      seq: room.seq,
      players: Array.from(room.players.values()),
      edits: Array.from(room.voxelEdits.values()),
    });
  }

  private consumeEditTokens(client: ConnectedClient, cost: number): boolean {
    const now = Date.now();
    const elapsedSec = Math.max(0, (now - client.lastTokenRefillMs) / 1000);
    if (elapsedSec > 0) {
      client.editTokens = Math.min(
        this.maxEditsPerSecond,
        client.editTokens + elapsedSec * this.maxEditsPerSecond,
      );
      client.lastTokenRefillMs = now;
    }
    if (client.editTokens < cost) return false;
    client.editTokens -= cost;
    return true;
  }

  private sendTo(socket: NetSocketLike, message: ServerToClientMessage): void {
    if (socket.readyState !== NET_SOCKET_OPEN) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // Socket closed mid-write; cleanup happens on close event
    }
  }

  private broadcastToRoom(
    room: RoomState,
    message: ServerToClientMessage,
    excludePlayerId?: string,
    spatialOrigin?: { x: number; z: number },
  ): void {
    const payload = JSON.stringify(message);
    const radiusSq = Number.isFinite(this.interestRadiusM)
      ? this.interestRadiusM * this.interestRadiusM
      : Infinity;

    for (const [id, peer] of room.clients) {
      if (id === excludePlayerId) continue;
      if (peer.socket.readyState !== NET_SOCKET_OPEN) continue;
      if (spatialOrigin && radiusSq < Infinity) {
        const pState = room.players.get(id);
        if (pState) {
          const dx = pState.x - spatialOrigin.x;
          const dz = pState.z - spatialOrigin.z;
          if (dx * dx + dz * dz > radiusSq) continue;
        }
      }
      try {
        peer.socket.send(payload);
      } catch {
        // Ignore broken pipe; close listener cleans up peer
      }
    }
  }
}
