/**
 * Generic 32-slot zero-allocation volumetric wake & shockwave field for @voxl.
 *
 * Drives both:
 * - Mode 0 (`WAKE_MODE_TUNNEL`): Fly-through trails that displace & carve soft holes in clouds,
 *   gradually healing closed over `healDuration`.
 * - Mode 1 (`WAKE_MODE_SHOCKWAVE`): Expanding blast domes that push away valley fog
 *   (via ray-sphere intersection in VoxelPotatoShader) and part nearby clouds.
 *
 * All backing TypedArrays are pre-allocated once in the constructor so runtime updates,
 * circular slot wrapping, and entry expiration perform ZERO heap allocations.
 */

export const VOLUME_WAKE_MAX_SLOTS = 32;
export const WAKE_MODE_TUNNEL = 0;
export const WAKE_MODE_SHOCKWAVE = 1;

export interface WakePositionLike {
  x: number;
  y: number;
  z: number;
}

export interface AddWakePointOptions {
  /** Radius of the carved cloud tunnel in world meters (default 8.0). */
  radius?: number;
  /** Optional initial radius before settling (default equals `radius`). */
  startRadius?: number;
  /** Time in seconds for the carved tunnel to heal closed (default 6.0). */
  healDuration?: number;
  /** Explicit birth timestamp in seconds (defaults to current field time). */
  time?: number;
}

export interface EmitShockwaveOptions {
  /** Initial dome radius at detonation in world meters (default 1.0). */
  startRadius?: number;
  /** Peak dome radius at full expansion in world meters (default 45.0). */
  maxRadius?: number;
  /** Total expansion & fade duration in seconds (default 2.4). */
  duration?: number;
  /** Explicit birth timestamp in seconds (defaults to current field time). */
  time?: number;
}

export interface WakeUniformTarget {
  uWakePos?: { value: unknown };
  uWakeParams?: { value: unknown };
  uActiveWakeCount?: { value: unknown };
  uWakeTime?: { value: unknown };
  [key: string]: { value: unknown } | undefined;
}

export class VolumeWakeField {
  static readonly MAX_SLOTS = VOLUME_WAKE_MAX_SLOTS;

  /**
   * Compact active GPU upload buffer: `vec4(worldX, worldY, worldZ, birthTime)` for slots `[0..activeWakeCount-1]`.
   * Pass directly to `uniform vec4 uWakePos[32];` via `gl.uniform4fv`.
   */
  public readonly wakePos = new Float32Array(VOLUME_WAKE_MAX_SLOTS * 4);

  /**
   * Compact active GPU upload buffer: `vec4(startRadius, maxRadius, duration, mode)` for slots `[0..activeWakeCount-1]`.
   * Pass directly to `uniform vec4 uWakeParams[32];` via `gl.uniform4fv`.
   */
  public readonly wakeParams = new Float32Array(VOLUME_WAKE_MAX_SLOTS * 4);

  // Pre-allocated 32-slot circular ring backing storage (zero per-frame allocations)
  private readonly _ringPos = new Float32Array(VOLUME_WAKE_MAX_SLOTS * 4);
  private readonly _ringParams = new Float32Array(VOLUME_WAKE_MAX_SLOTS * 4);
  private readonly _ringOccupied = new Uint8Array(VOLUME_WAKE_MAX_SLOTS);

  private _writeCursor = 0;
  private _activeWakeCount = 0;
  private _currentTime = 0;
  private _totalWrites = 0;

  get capacity(): number {
    return VOLUME_WAKE_MAX_SLOTS;
  }

  get activeWakeCount(): number {
    return this._activeWakeCount;
  }

  get time(): number {
    return this._currentTime;
  }

  /** Current circular buffer write cursor in `[0..31]`. */
  get writeCursor(): number {
    return this._writeCursor;
  }

  /** Total wake/shockwave insertions since construction or `clear()`. */
  get totalWrites(): number {
    return this._totalWrites;
  }

  /**
   * Mode 0: Carves a fly-through tunnel in nearby clouds that gradually heals closed.
   * Returns the circular ring slot index `[0..31]` written.
   */
  addWakePoint(pos: WakePositionLike, options: AddWakePointOptions = {}): number {
    const maxRadius = Math.max(0.05, options.radius ?? 8.0);
    const startRadius = Math.max(0.05, options.startRadius ?? maxRadius);
    const duration = Math.max(0.05, options.healDuration ?? 6.0);
    const birthTime = options.time ?? this._currentTime;
    return this._writeSlot(
      pos.x,
      pos.y,
      pos.z,
      birthTime,
      startRadius,
      maxRadius,
      duration,
      WAKE_MODE_TUNNEL,
    );
  }

  /**
   * Mode 1: Emits an expanding spherical shockwave dome that pushes away valley fog and parts nearby clouds.
   * Returns the circular ring slot index `[0..31]` written.
   */
  emitShockwave(pos: WakePositionLike, options: EmitShockwaveOptions = {}): number {
    const startRadius = Math.max(0.05, options.startRadius ?? 1.0);
    const maxRadius = Math.max(startRadius + 0.1, options.maxRadius ?? 45.0);
    const duration = Math.max(0.05, options.duration ?? 2.4);
    const birthTime = options.time ?? this._currentTime;
    return this._writeSlot(
      pos.x,
      pos.y,
      pos.z,
      birthTime,
      startRadius,
      maxRadius,
      duration,
      WAKE_MODE_SHOCKWAVE,
    );
  }

  /**
   * Advances the field clock, expires entries whose lifetime has elapsed, and packs
   * surviving entries contiguously into `[0..activeWakeCount-1]` with zero allocations.
   */
  update(currentTime: number): number {
    this._currentTime = currentTime;
    return this._packActiveEntries(currentTime);
  }

  /**
   * Resets all 32 slots and counters without reallocating backing buffers.
   */
  clear(): void {
    this._ringOccupied.fill(0);
    this._ringPos.fill(0);
    this._ringParams.fill(0);
    this.wakePos.fill(0);
    this.wakeParams.fill(0);
    this._writeCursor = 0;
    this._activeWakeCount = 0;
    this._totalWrites = 0;
  }

  /**
   * Creates or attaches shared `uWakePos`, `uWakeParams`, `uActiveWakeCount`, and `uWakeTime`
   * uniform entries directly referencing this field's pre-allocated `Float32Array` buffers.
   */
  bindToUniforms(uniforms: WakeUniformTarget): void {
    if (uniforms.uWakePos) {
      uniforms.uWakePos.value = this.wakePos;
    } else {
      uniforms.uWakePos = { value: this.wakePos };
    }

    if (uniforms.uWakeParams) {
      uniforms.uWakeParams.value = this.wakeParams;
    } else {
      uniforms.uWakeParams = { value: this.wakeParams };
    }

    if (uniforms.uActiveWakeCount) {
      uniforms.uActiveWakeCount.value = this._activeWakeCount;
    } else {
      uniforms.uActiveWakeCount = { value: this._activeWakeCount };
    }

    if (uniforms.uWakeTime) {
      uniforms.uWakeTime.value = this._currentTime;
    } else {
      uniforms.uWakeTime = { value: this._currentTime };
    }
  }

  /**
   * Updates scalar uniform values (`uActiveWakeCount` & `uWakeTime`) on a bound material.
   * Since `uWakePos` and `uWakeParams` point directly to our pre-allocated `Float32Array`s,
   * no array copy or allocation occurs here.
   */
  syncUniforms(uniforms: WakeUniformTarget): void {
    if (uniforms.uWakePos && uniforms.uWakePos.value !== this.wakePos) {
      uniforms.uWakePos.value = this.wakePos;
    }
    if (uniforms.uWakeParams && uniforms.uWakeParams.value !== this.wakeParams) {
      uniforms.uWakeParams.value = this.wakeParams;
    }
    if (uniforms.uActiveWakeCount) {
      uniforms.uActiveWakeCount.value = this._activeWakeCount;
    }
    if (uniforms.uWakeTime) {
      uniforms.uWakeTime.value = this._currentTime;
    }
  }

  private _writeSlot(
    x: number,
    y: number,
    z: number,
    birthTime: number,
    startRadius: number,
    maxRadius: number,
    duration: number,
    mode: number,
  ): number {
    const slot = this._writeCursor;
    const o = slot * 4;
    this._ringPos[o] = x;
    this._ringPos[o + 1] = y;
    this._ringPos[o + 2] = z;
    this._ringPos[o + 3] = birthTime;

    this._ringParams[o] = startRadius;
    this._ringParams[o + 1] = maxRadius;
    this._ringParams[o + 2] = duration;
    this._ringParams[o + 3] = mode;

    this._ringOccupied[slot] = 1;
    this._writeCursor = (slot + 1) % VOLUME_WAKE_MAX_SLOTS;
    this._totalWrites++;

    if (birthTime > this._currentTime) {
      this._currentTime = birthTime;
    }
    this._packActiveEntries(this._currentTime);
    return slot;
  }

  private _packActiveEntries(now: number): number {
    let outIdx = 0;
    const ringOcc = this._ringOccupied;
    const ringPos = this._ringPos;
    const ringParams = this._ringParams;
    const dstPos = this.wakePos;
    const dstParams = this.wakeParams;

    for (let i = 0; i < VOLUME_WAKE_MAX_SLOTS; i++) {
      if (ringOcc[i] === 0) continue;
      const src = i * 4;
      const birthTime = ringPos[src + 3];
      const duration = ringParams[src + 2];
      const age = now - birthTime;
      if (age >= duration || duration <= 0) {
        ringOcc[i] = 0;
        continue;
      }

      const dst = outIdx * 4;
      dstPos[dst] = ringPos[src];
      dstPos[dst + 1] = ringPos[src + 1];
      dstPos[dst + 2] = ringPos[src + 2];
      dstPos[dst + 3] = birthTime;

      dstParams[dst] = ringParams[src];
      dstParams[dst + 1] = ringParams[src + 1];
      dstParams[dst + 2] = duration;
      dstParams[dst + 3] = ringParams[src + 3];
      outIdx++;
    }

    // Zero tail slots that were previously active so WebGL uniform cache stays deterministic
    for (let i = outIdx; i < this._activeWakeCount; i++) {
      const dst = i * 4;
      dstPos[dst] = 0;
      dstPos[dst + 1] = 0;
      dstPos[dst + 2] = 0;
      dstPos[dst + 3] = 0;
      dstParams[dst] = 0;
      dstParams[dst + 1] = 0;
      dstParams[dst + 2] = 0;
      dstParams[dst + 3] = 0;
    }

    this._activeWakeCount = outIdx;
    return outIdx;
  }
}
