import type { VoxelSoundGroup } from '../voxel/VoxelBlockRegistry.js';

export interface AudioVec3Like {
  x: number;
  y: number;
  z: number;
}

export interface SpatialAudioEngineOptions {
  masterVolume?: number;
  maxVoices?: number;
  muted?: boolean;
}

/**
 * Zero-Asset Procedural 3D Spatial Audio Engine (Web Audio API) for @voxl.
 * Synthesizes crisp material-aware voxel foley (footsteps, block break/place, C4 beep,
 * and low-pass shockwave explosions) with 3D `PannerNode` attenuation, voice pooling,
 * and completely safe no-op fallback in headless/Node environments.
 */
export class SpatialAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private _masterVolume: number;
  private _muted: boolean;
  private readonly _maxVoices: number;
  private _activeVoices = 0;

  constructor(options: SpatialAudioEngineOptions = {}) {
    this._masterVolume = Math.max(0, Math.min(1, options.masterVolume ?? 0.45));
    this._muted = Boolean(options.muted);
    this._maxVoices = Math.max(4, Math.floor(options.maxVoices ?? 20));
  }

  get muted(): boolean {
    return this._muted;
  }

  set muted(value: boolean) {
    this._muted = Boolean(value);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this._muted ? 0 : this._masterVolume,
        this.ctx.currentTime,
        0.02,
      );
    }
  }

  get masterVolume(): number {
    return this._masterVolume;
  }

  set masterVolume(value: number) {
    this._masterVolume = Math.max(0, Math.min(1, value));
    if (this.masterGain && this.ctx && !this._muted) {
      this.masterGain.gain.setTargetAtTime(this._masterVolume, this.ctx.currentTime, 0.02);
    }
  }

  /** Lazily initializes or resumes the AudioContext on first user gesture. */
  unlock(): boolean {
    if (typeof window === 'undefined') return false;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return false;

    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this._muted ? 0 : this._masterVolume;
        this.masterGain.connect(this.ctx.destination);
        this.noiseBuffer = this._createNoiseBuffer(this.ctx);
      } catch {
        return false;
      }
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return true;
  }

  /** Updates the 3D Web Audio listener transform to match the camera position & orientation. */
  updateListener(pos: AudioVec3Like, forward: AudioVec3Like, up: AudioVec3Like = { x: 0, y: 1, z: 0 }): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const listener = ctx.listener;
    const t = ctx.currentTime;
    if (listener.positionX) {
      listener.positionX.setValueAtTime(pos.x, t);
      listener.positionY.setValueAtTime(pos.y, t);
      listener.positionZ.setValueAtTime(pos.z, t);
      listener.forwardX.setValueAtTime(forward.x, t);
      listener.forwardY.setValueAtTime(forward.y, t);
      listener.forwardZ.setValueAtTime(forward.z, t);
      listener.upX.setValueAtTime(up.x, t);
      listener.upY.setValueAtTime(up.y, t);
      listener.upZ.setValueAtTime(up.z, t);
    } else if (typeof listener.setPosition === 'function') {
      listener.setPosition(pos.x, pos.y, pos.z);
      listener.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
    }
  }

  playBlockBreak(material: VoxelSoundGroup, pos: AudioVec3Like): void {
    const ctx = this._prepareVoice();
    if (!ctx) return;

    const now = ctx.currentTime;
    const dest = this._createSpatialNode(ctx, pos, 28);
    const profile = MATERIAL_PROFILES[material] ?? MATERIAL_PROFILES.stone;

    // Crunchy filtered noise burst + low resonant body thud
    this._triggerNoise(ctx, dest, now, profile.breakFreq, 1.8, 0.14, 0.32);
    this._triggerTone(
      ctx,
      dest,
      now,
      profile.pitch * (0.9 + Math.random() * 0.2),
      profile.pitch * 0.52,
      'triangle',
      0.11,
      0.24,
    );
  }

  playBlockPlace(material: VoxelSoundGroup, pos: AudioVec3Like): void {
    const ctx = this._prepareVoice();
    if (!ctx) return;

    const now = ctx.currentTime;
    const dest = this._createSpatialNode(ctx, pos, 24);
    const profile = MATERIAL_PROFILES[material] ?? MATERIAL_PROFILES.stone;

    this._triggerTone(
      ctx,
      dest,
      now,
      profile.pitch * 0.85,
      profile.pitch * 1.18,
      'sine',
      0.08,
      0.22,
    );
    this._triggerNoise(ctx, dest, now, profile.breakFreq * 1.25, 2.4, 0.055, 0.14);
  }

  playFootstep(material: VoxelSoundGroup, pos: AudioVec3Like, sprinting = false): void {
    const ctx = this._prepareVoice();
    if (!ctx) return;

    const now = ctx.currentTime;
    const dest = this._createSpatialNode(ctx, pos, 18);
    const profile = MATERIAL_PROFILES[material] ?? MATERIAL_PROFILES.grass;
    const vol = sprinting ? 0.16 : 0.1;

    this._triggerNoise(
      ctx,
      dest,
      now,
      profile.stepFreq * (0.9 + Math.random() * 0.2),
      1.6,
      0.065,
      vol,
    );
  }

  playC4Beep(pos: AudioVec3Like): void {
    const ctx = this._prepareVoice();
    if (!ctx) return;

    const now = ctx.currentTime;
    const dest = this._createSpatialNode(ctx, pos, 32);
    this._triggerTone(ctx, dest, now, 1860, 1860, 'square', 0.06, 0.14);
    this._triggerTone(ctx, dest, now + 0.08, 2240, 2240, 'square', 0.07, 0.12);
  }

  playExplosion(pos: AudioVec3Like, intensity = 1.0): void {
    const ctx = this._prepareVoice();
    if (!ctx) return;

    const now = ctx.currentTime;
    const dest = this._createSpatialNode(ctx, pos, 110);
    const gainScale = Math.max(0.3, Math.min(1.4, intensity));

    // 1. Sub-bass shockwave punch (130Hz -> 28Hz)
    this._triggerTone(ctx, dest, now, 130, 28, 'sine', 0.55, 0.65 * gainScale);
    // 2. Concussive broadband roar sweeping down through low-pass filter
    if (this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1600, now);
      filter.frequency.exponentialRampToValueAtTime(140, now + 0.95);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.62 * gainScale, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 1.05);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(dest);
      src.start(now);
      src.stop(now + 1.08);
    }
  }

  playBirdChirp(pos: AudioVec3Like): void {
    const ctx = this._prepareVoice();
    if (!ctx) return;

    const now = ctx.currentTime;
    const dest = this._createSpatialNode(ctx, pos, 78);
    const baseFreq = 2100 + Math.random() * 950;
    // Two-note melodic woodland/tropical bird whistle
    this._triggerTone(ctx, dest, now, baseFreq, baseFreq * 1.28, 'sine', 0.085, 0.065);
    this._triggerTone(ctx, dest, now + 0.11, baseFreq * 1.18, baseFreq * 0.92, 'sine', 0.11, 0.055);
  }

  dispose(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this.masterGain = null;
      this.noiseBuffer = null;
    }
  }

  private _prepareVoice(): AudioContext | null {
    if (this._muted) return null;
    if (!this.ctx && !this.unlock()) return null;
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return null;
    if (this._activeVoices >= this._maxVoices) return null;
    this._activeVoices++;
    setTimeout(() => {
      this._activeVoices = Math.max(0, this._activeVoices - 1);
    }, 320);
    return this.ctx;
  }

  private _createSpatialNode(ctx: AudioContext, pos: AudioVec3Like, maxDist: number): AudioNode {
    if (typeof ctx.createPanner === 'function') {
      const panner = ctx.createPanner();
      panner.panningModel = 'equalpower';
      panner.distanceModel = 'inverse';
      panner.refDistance = 1.6;
      panner.maxDistance = maxDist;
      panner.rolloffFactor = 1.25;
      const t = ctx.currentTime;
      if (panner.positionX) {
        panner.positionX.setValueAtTime(pos.x, t);
        panner.positionY.setValueAtTime(pos.y, t);
        panner.positionZ.setValueAtTime(pos.z, t);
      } else if (typeof panner.setPosition === 'function') {
        panner.setPosition(pos.x, pos.y, pos.z);
      }
      panner.connect(this.masterGain!);
      return panner;
    }
    return this.masterGain!;
  }

  private _createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * 1.2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  private _triggerTone(
    ctx: AudioContext,
    dest: AudioNode,
    startTime: number,
    startFreq: number,
    endFreq: number,
    type: OscillatorType,
    duration: number,
    peakGain: number,
  ): void {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), startTime);
    if (endFreq !== startFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + duration);
    }
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.01);
  }

  private _triggerNoise(
    ctx: AudioContext,
    dest: AudioNode,
    startTime: number,
    centerFreq: number,
    q: number,
    duration: number,
    peakGain: number,
  ): void {
    if (!this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(centerFreq, startTime);
    filter.Q.setValueAtTime(q, startTime);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.start(startTime);
    src.stop(startTime + duration + 0.01);
  }
}

const MATERIAL_PROFILES: Record<
  VoxelSoundGroup,
  { pitch: number; breakFreq: number; stepFreq: number }
> = {
  stone: { pitch: 185, breakFreq: 1100, stepFreq: 900 },
  dirt: { pitch: 120, breakFreq: 560, stepFreq: 420 },
  grass: { pitch: 140, breakFreq: 780, stepFreq: 680 },
  wood: { pitch: 230, breakFreq: 860, stepFreq: 540 },
  leaves: { pitch: 310, breakFreq: 1750, stepFreq: 1400 },
  sand: { pitch: 165, breakFreq: 1450, stepFreq: 1200 },
  snow: { pitch: 195, breakFreq: 1600, stepFreq: 1350 },
  metal: { pitch: 420, breakFreq: 2100, stepFreq: 1500 },
  glass: { pitch: 760, breakFreq: 3200, stepFreq: 2400 },
  water: { pitch: 260, breakFreq: 950, stepFreq: 750 },
};
