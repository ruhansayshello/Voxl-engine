import { BoxGeometry } from '../geometries/Geometries.js';
import { MeshBasicMaterial } from '../materials/MeshBasicMaterial.js';
import { Color, Matrix4, Quaternion, Vector3, type ColorRepresentation } from '../math/index.js';
import { InstancedMesh } from './InstancedMesh.js';

export interface VoxelParticleSystemOptions {
  maxParticles?: number;
  baseSize?: number;
}

export interface ParticleEmitOptions {
  position: { x: number; y: number; z: number };
  count: number;
  color: ColorRepresentation;
  /** Optional secondary color to fade toward over particle lifetime (e.g. fire -> dark smoke). */
  endColor?: ColorRepresentation;
  speedMin?: number;
  speedMax?: number;
  spread?: number;
  upwardBias?: number;
  sizeMin?: number;
  sizeMax?: number;
  endScale?: number;
  lifeMin?: number;
  lifeMax?: number;
  gravity?: number;
  drag?: number;
  bounce?: number;
}

/**
 * Single-Draw-Call GPU-Instanced Voxel Particle System for @voxl.
 * Backed by pre-allocated SoA TypedArrays and a single `InstancedMesh` so dust, fireballs,
 * smoke plumes, sparks, and splashes render in ONE draw call with zero per-frame heap allocations.
 */
export class VoxelParticleSystem {
  readonly maxParticles: number;
  readonly mesh: InstancedMesh;

  private readonly _geometry: BoxGeometry;
  private readonly _material: MeshBasicMaterial;

  // Pre-allocated SoA particle pool
  private readonly _active: Uint8Array;
  private readonly _pos: Float32Array;
  private readonly _vel: Float32Array;
  private readonly _age: Float32Array;
  private readonly _maxAge: Float32Array;
  private readonly _size: Float32Array;
  private readonly _endScale: Float32Array;
  private readonly _gravity: Float32Array;
  private readonly _drag: Float32Array;
  private readonly _bounce: Float32Array;
  private readonly _startCol: Float32Array;
  private readonly _endCol: Float32Array;

  private _writeCursor = 0;
  private _activeCount = 0;

  // Scratch math objects (zero per-frame GC)
  private readonly _tmpPos = new Vector3();
  private readonly _tmpQuat = new Quaternion();
  private readonly _tmpScale = new Vector3();
  private readonly _tmpMat = new Matrix4();
  private readonly _tmpCol = new Color();
  private readonly _tmpColA = new Color();
  private readonly _tmpColB = new Color();

  constructor(options: VoxelParticleSystemOptions = {}) {
    this.maxParticles = Math.max(16, Math.floor(options.maxParticles ?? 400));
    const baseSize = options.baseSize ?? 0.08;

    this._geometry = new BoxGeometry(baseSize, baseSize, baseSize);
    this._material = new MeshBasicMaterial({ color: 0xffffff });
    this.mesh = new InstancedMesh(this._geometry, this._material, this.maxParticles);
    this.mesh.name = 'VoxelParticleSystem';
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;

    const n = this.maxParticles;
    this._active = new Uint8Array(n);
    this._pos = new Float32Array(n * 3);
    this._vel = new Float32Array(n * 3);
    this._age = new Float32Array(n);
    this._maxAge = new Float32Array(n);
    this._size = new Float32Array(n);
    this._endScale = new Float32Array(n);
    this._gravity = new Float32Array(n);
    this._drag = new Float32Array(n);
    this._bounce = new Float32Array(n);
    this._startCol = new Float32Array(n * 3);
    this._endCol = new Float32Array(n * 3);
  }

  get activeCount(): number {
    return this._activeCount;
  }

  /** Emits a burst of cubic voxel particles with ring-buffer recycling when full. */
  emitBurst(opts: ParticleEmitOptions): void {
    const count = Math.max(0, Math.floor(opts.count));
    if (count === 0) return;

    this._tmpColA.set(opts.color);
    this._tmpColB.set(opts.endColor ?? opts.color);

    const speedMin = opts.speedMin ?? 1.2;
    const speedMax = opts.speedMax ?? 4.0;
    const spread = opts.spread ?? 0.15;
    const upwardBias = opts.upwardBias ?? 1.2;
    const sizeMin = opts.sizeMin ?? 0.6;
    const sizeMax = opts.sizeMax ?? 1.4;
    const endScale = opts.endScale ?? 0.1;
    const lifeMin = opts.lifeMin ?? 0.35;
    const lifeMax = opts.lifeMax ?? 0.95;
    const gravity = opts.gravity ?? -12.0;
    const drag = opts.drag ?? 1.4;
    const bounce = opts.bounce ?? 0.25;

    for (let i = 0; i < count; i++) {
      const slot = this._writeCursor;
      this._writeCursor = (this._writeCursor + 1) % this.maxParticles;

      const o3 = slot * 3;
      this._active[slot] = 1;
      this._pos[o3] = opts.position.x + (Math.random() - 0.5) * spread;
      this._pos[o3 + 1] = opts.position.y + (Math.random() - 0.5) * spread;
      this._pos[o3 + 2] = opts.position.z + (Math.random() - 0.5) * spread;

      // Uniform random direction on sphere
      const theta = Math.random() * Math.PI * 2;
      const u = Math.random() * 2 - 1;
      const s = Math.sqrt(Math.max(0, 1 - u * u));
      const spd = speedMin + Math.random() * (speedMax - speedMin);
      this._vel[o3] = s * Math.cos(theta) * spd;
      this._vel[o3 + 1] = u * spd + upwardBias;
      this._vel[o3 + 2] = s * Math.sin(theta) * spd;

      this._age[slot] = 0;
      this._maxAge[slot] = Math.max(0.05, lifeMin + Math.random() * (lifeMax - lifeMin));
      this._size[slot] = sizeMin + Math.random() * (sizeMax - sizeMin);
      this._endScale[slot] = endScale;
      this._gravity[slot] = gravity;
      this._drag[slot] = drag;
      this._bounce[slot] = bounce;

      this._startCol[o3] = this._tmpColA.r;
      this._startCol[o3 + 1] = this._tmpColA.g;
      this._startCol[o3 + 2] = this._tmpColA.b;
      this._endCol[o3] = this._tmpColB.r;
      this._endCol[o3 + 1] = this._tmpColB.g;
      this._endCol[o3 + 2] = this._tmpColB.b;
    }
  }

  /** Convenience preset for block-break dust puffs. */
  emitBlockDust(pos: { x: number; y: number; z: number }, colorHex: number, count = 10): void {
    this.emitBurst({
      position: pos,
      count,
      color: colorHex,
      endColor: 0xd8dee6,
      speedMin: 0.6,
      speedMax: 2.1,
      spread: 0.08,
      upwardBias: 0.9,
      sizeMin: 0.35,
      sizeMax: 0.72,
      endScale: 0.05,
      lifeMin: 0.25,
      lifeMax: 0.55,
      gravity: -7.5,
      drag: 2.6,
      bounce: 0.15,
    });
  }

  /** Convenience preset for C4 / TNT explosions: flash fireball + rising smoke plume + bright sparks. */
  emitExplosionPlume(pos: { x: number; y: number; z: number }, scale = 1.0): void {
    // 1. Core fireball flash (orange -> yellow -> dark gray smoke)
    this.emitBurst({
      position: pos,
      count: Math.round(32 * scale),
      color: 0xffb703,
      endColor: 0x3b3f46,
      speedMin: 2.2 * scale,
      speedMax: 6.5 * scale,
      spread: 0.45 * scale,
      upwardBias: 2.4 * scale,
      sizeMin: 1.4 * scale,
      sizeMax: 2.8 * scale,
      endScale: 0.2,
      lifeMin: 0.35,
      lifeMax: 0.85,
      gravity: 2.2, // Hot fireball rises!
      drag: 3.0,
      bounce: 0.0,
    });

    // 2. Buoyant dark billowing smoke plume
    this.emitBurst({
      position: { x: pos.x, y: pos.y + 0.25 * scale, z: pos.z },
      count: Math.round(38 * scale),
      color: 0x525864,
      endColor: 0x9aa3b2,
      speedMin: 1.0 * scale,
      speedMax: 3.4 * scale,
      spread: 0.75 * scale,
      upwardBias: 3.2 * scale,
      sizeMin: 1.8 * scale,
      sizeMax: 3.6 * scale,
      endScale: 0.05,
      lifeMin: 0.9,
      lifeMax: 2.1,
      gravity: 1.5,
      drag: 1.8,
      bounce: 0.0,
    });

    // 3. Fast glowing sparks
    this.emitBurst({
      position: pos,
      count: Math.round(28 * scale),
      color: 0xfff3b0,
      endColor: 0xf97316,
      speedMin: 6.0 * scale,
      speedMax: 13.5 * scale,
      spread: 0.25 * scale,
      upwardBias: 3.5 * scale,
      sizeMin: 0.35,
      sizeMax: 0.7,
      endScale: 0.05,
      lifeMin: 0.4,
      lifeMax: 1.15,
      gravity: -16.0,
      drag: 0.9,
      bounce: 0.45,
    });
  }

  /** Steps all active particles and uploads compact instance matrices + colors in one pass. */
  update(dt: number, floorY = -1e6): number {
    const clampedDt = Math.min(0.05, Math.max(0, dt));
    const n = this.maxParticles;
    let instanceIdx = 0;

    for (let i = 0; i < n; i++) {
      if (this._active[i] === 0) continue;

      const nextAge = this._age[i] + clampedDt;
      const maxAge = this._maxAge[i];
      if (nextAge >= maxAge) {
        this._active[i] = 0;
        continue;
      }
      this._age[i] = nextAge;
      const t = nextAge / maxAge;

      const o3 = i * 3;
      const damp = Math.exp(-this._drag[i] * clampedDt);
      this._vel[o3] *= damp;
      this._vel[o3 + 1] = (this._vel[o3 + 1] + this._gravity[i] * clampedDt) * damp;
      this._vel[o3 + 2] *= damp;

      this._pos[o3] += this._vel[o3] * clampedDt;
      this._pos[o3 + 1] += this._vel[o3 + 1] * clampedDt;
      this._pos[o3 + 2] += this._vel[o3 + 2] * clampedDt;

      if (this._pos[o3 + 1] < floorY && this._gravity[i] < 0) {
        this._pos[o3 + 1] = floorY;
        this._vel[o3 + 1] = Math.abs(this._vel[o3 + 1]) * this._bounce[i];
        this._vel[o3] *= 0.72;
        this._vel[o3 + 2] *= 0.72;
      }

      const baseSize = this._size[i];
      const sc = baseSize * (1 - t + this._endScale[i] * t);
      this._tmpPos.set(this._pos[o3], this._pos[o3 + 1], this._pos[o3 + 2]);
      this._tmpScale.set(sc, sc, sc);
      this._tmpQuat.identity();
      this._tmpMat.compose(this._tmpPos, this._tmpQuat, this._tmpScale);
      this.mesh.setMatrixAt(instanceIdx, this._tmpMat);

      this._tmpCol.setRGB(
        this._startCol[o3] + (this._endCol[o3] - this._startCol[o3]) * t,
        this._startCol[o3 + 1] + (this._endCol[o3 + 1] - this._startCol[o3 + 1]) * t,
        this._startCol[o3 + 2] + (this._endCol[o3 + 2] - this._startCol[o3 + 2]) * t,
      );
      this.mesh.setColorAt(instanceIdx, this._tmpCol);
      instanceIdx++;
    }

    this._activeCount = instanceIdx;
    this.mesh.count = instanceIdx;
    if (instanceIdx > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    }
    return instanceIdx;
  }

  clear(): void {
    this._active.fill(0);
    this._activeCount = 0;
    this.mesh.count = 0;
  }

  dispose(): void {
    this._geometry.dispose();
    this._material.dispose();
    this.mesh.dispose();
  }
}
