import { Vector3 } from '../math/index.js';

export interface CharacterInputState {
  forward: number; // -1..1
  right: number; // -1..1
  jump: boolean;
  sprint: boolean;
  descend?: boolean;
}

export interface CharacterWorldBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface VoxelCharacterControllerOptions {
  voxelSize?: number;
  radius?: number;
  height?: number;
  eyeHeight?: number;
  maxStepHeight?: number;
  walkSpeed?: number;
  sprintSpeed?: number;
  swimSpeed?: number;
  flySpeed?: number;
  flySprintSpeed?: number;
  jumpSpeed?: number;
  gravity?: number;
  coyoteTimeSec?: number;
  minWorldY?: number;
  maxFlyY?: number;
  isSolid?: (blockId: number) => boolean;
  isFluid?: (blockId: number) => boolean;
}

/**
 * Generic swept-step AABB Voxel Character Controller for @voxl.
 * Supports grounded walking, sprinting, coyote-time jumping, smooth micro-voxel stair auto-step,
 * water swimming/buoyancy, and optional Explorer flight mode at any voxel scale (5cm, 25cm, 1m).
 */
export class VoxelCharacterController {
  readonly position = new Vector3();
  readonly velocity = new Vector3();
  yaw = 0;
  pitch = 0;
  grounded = false;
  inFluid = false;
  flying = false;
  walkBobPhase = 0;
  visualStepOffset = 0;
  worldBounds: CharacterWorldBounds | null = null;

  readonly voxelSize: number;
  readonly radius: number;
  readonly height: number;
  readonly eyeHeight: number;
  readonly maxStepHeight: number;
  readonly walkSpeed: number;
  readonly sprintSpeed: number;
  readonly swimSpeed: number;
  readonly flySpeed: number;
  readonly flySprintSpeed: number;
  readonly jumpSpeed: number;
  readonly gravity: number;
  readonly coyoteTimeSec: number;
  readonly minWorldY: number;
  readonly maxFlyY: number;

  private readonly _isSolid: (blockId: number) => boolean;
  private readonly _isFluid: (blockId: number) => boolean;
  private _coyoteTimer = 0;

  constructor(options: VoxelCharacterControllerOptions = {}) {
    this.voxelSize = Math.max(0.01, options.voxelSize ?? 1.0);
    this.radius = options.radius ?? 0.3;
    this.height = options.height ?? 1.75;
    this.eyeHeight = options.eyeHeight ?? 1.58;
    this.maxStepHeight = options.maxStepHeight ?? Math.min(0.55, this.voxelSize * 6);
    this.walkSpeed = options.walkSpeed ?? 4.2;
    this.sprintSpeed = options.sprintSpeed ?? 6.8;
    this.swimSpeed = options.swimSpeed ?? 2.6;
    this.flySpeed = options.flySpeed ?? 18.0;
    this.flySprintSpeed = options.flySprintSpeed ?? 48.0;
    this.jumpSpeed = options.jumpSpeed ?? 7.2;
    this.gravity = options.gravity ?? -20.0;
    this.coyoteTimeSec = Math.max(0, options.coyoteTimeSec ?? 0.1);
    this.minWorldY = options.minWorldY ?? -32;
    this.maxFlyY = options.maxFlyY ?? 256;

    this._isSolid = options.isSolid ?? ((id) => id !== 0);
    this._isFluid = options.isFluid ?? (() => false);
  }

  reset(x: number, y: number, z: number, yaw = 0, pitch = 0): void {
    this.position.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = pitch;
    this.grounded = false;
    this.inFluid = false;
    this.walkBobPhase = 0;
    this.visualStepOffset = 0;
    this._coyoteTimer = 0;
  }

  getEyePosition(out = new Vector3()): Vector3 {
    const bob =
      this.grounded && !this.flying ? Math.sin(this.walkBobPhase) * 0.025 : 0;
    return out.set(
      this.position.x,
      this.position.y + this.eyeHeight + this.visualStepOffset + bob,
      this.position.z,
    );
  }

  collidesAt(
    x: number,
    y: number,
    z: number,
    getVoxel: (wx: number, wy: number, wz: number) => number,
  ): boolean {
    const vs = this.voxelSize;
    const eps = Math.min(0.002, vs * 0.05);
    const minVx = Math.floor((x - this.radius + eps) / vs);
    const maxVx = Math.floor((x + this.radius - eps) / vs);
    const minVy = Math.floor((y + eps) / vs);
    const maxVy = Math.floor((y + this.height - eps) / vs);
    const minVz = Math.floor((z - this.radius + eps) / vs);
    const maxVz = Math.floor((z + this.radius - eps) / vs);

    for (let vy = minVy; vy <= maxVy; vy++) {
      for (let vz = minVz; vz <= maxVz; vz++) {
        for (let vx = minVx; vx <= maxVx; vx++) {
          if (this._isSolid(getVoxel(vx, vy, vz))) return true;
        }
      }
    }
    return false;
  }

  overlapsVoxel(vx: number, vy: number, vz: number): boolean {
    const vs = this.voxelSize;
    const boxMinX = vx * vs;
    const boxMaxX = boxMinX + vs;
    const boxMinY = vy * vs;
    const boxMaxY = boxMinY + vs;
    const boxMinZ = vz * vs;
    const boxMaxZ = boxMinZ + vs;

    return (
      this.position.x - this.radius < boxMaxX &&
      this.position.x + this.radius > boxMinX &&
      this.position.y < boxMaxY &&
      this.position.y + this.height > boxMinY &&
      this.position.z - this.radius < boxMaxZ &&
      this.position.z + this.radius > boxMinZ
    );
  }

  step(
    dt: number,
    input: CharacterInputState,
    getVoxel: (wx: number, wy: number, wz: number) => number,
  ): void {
    const clampedDt = Math.min(0.05, Math.max(0, dt));
    if (clampedDt === 0) return;

    const fwdX = -Math.sin(this.yaw);
    const fwdZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);

    if (this.flying) {
      const speed = input.sprint ? this.flySprintSpeed : this.flySpeed;
      let mx = fwdX * input.forward + rightX * input.right;
      let mz = fwdZ * input.forward + rightZ * input.right;
      const len = Math.hypot(mx, mz);
      if (len > 1e-4) {
        mx = (mx / len) * speed;
        mz = (mz / len) * speed;
      } else {
        mx = 0;
        mz = 0;
      }
      const my = ((input.jump ? 1 : 0) - (input.descend ? 1 : 0)) * (speed * 0.65);
      const blend = Math.min(1, 10 * clampedDt);
      this.velocity.x += (mx - this.velocity.x) * blend;
      this.velocity.y += (my - this.velocity.y) * blend;
      this.velocity.z += (mz - this.velocity.z) * blend;

      this.position.x += this.velocity.x * clampedDt;
      this.position.y = Math.max(
        this.minWorldY,
        Math.min(this.maxFlyY, this.position.y + this.velocity.y * clampedDt),
      );
      this.position.z += this.velocity.z * clampedDt;
      this.grounded = false;
      this.inFluid = false;
      this.visualStepOffset *= Math.exp(-18 * clampedDt);
      return;
    }

    // Check fluid immersion at waist level
    const waistVx = Math.floor(this.position.x / this.voxelSize);
    const waistVy = Math.floor((this.position.y + this.height * 0.45) / this.voxelSize);
    const waistVz = Math.floor(this.position.z / this.voxelSize);
    this.inFluid = this._isFluid(getVoxel(waistVx, waistVy, waistVz));

    let moveX = fwdX * input.forward + rightX * input.right;
    let moveZ = fwdZ * input.forward + rightZ * input.right;
    const moveLen = Math.hypot(moveX, moveZ);
    const targetSpeed = this.inFluid
      ? this.swimSpeed
      : input.sprint
        ? this.sprintSpeed
        : this.walkSpeed;
    if (moveLen > 1e-4) {
      moveX = (moveX / moveLen) * targetSpeed;
      moveZ = (moveZ / moveLen) * targetSpeed;
    } else {
      moveX = 0;
      moveZ = 0;
    }

    const accel = this.inFluid ? 8 : this.grounded ? 18 : 6;
    const blend = Math.min(1, accel * clampedDt);
    this.velocity.x += (moveX - this.velocity.x) * blend;
    this.velocity.z += (moveZ - this.velocity.z) * blend;

    if (this.grounded) {
      this._coyoteTimer = this.coyoteTimeSec;
    } else {
      this._coyoteTimer = Math.max(0, this._coyoteTimer - clampedDt);
    }

    if (this.inFluid) {
      // Gentle buoyancy & swim-up/dive
      const swimY = (input.jump ? 3.4 : 0) - (input.descend ? 3.0 : 0) - 1.2;
      this.velocity.y += (swimY - this.velocity.y) * Math.min(1, 7 * clampedDt);
    } else {
      if (input.jump && this._coyoteTimer > 0) {
        this.velocity.y = this.jumpSpeed;
        this.grounded = false;
        this._coyoteTimer = 0;
      }
      this.velocity.y += this.gravity * clampedDt;
      if (this.velocity.y < -32) this.velocity.y = -32;
    }

    const bounds = this.worldBounds;
    const tryMoveAxis = (axis: 'x' | 'z', delta: number) => {
      if (Math.abs(delta) < 1e-7) return;
      let nextX = axis === 'x' ? this.position.x + delta : this.position.x;
      let nextZ = axis === 'z' ? this.position.z + delta : this.position.z;
      if (bounds) {
        nextX = Math.max(bounds.minX, Math.min(bounds.maxX, nextX));
        nextZ = Math.max(bounds.minZ, Math.min(bounds.maxZ, nextZ));
      }

      if (!this.collidesAt(nextX, this.position.y, nextZ, getVoxel)) {
        this.position.x = nextX;
        this.position.z = nextZ;
        return;
      }

      if (this.grounded) {
        const maxSteps = Math.max(1, Math.round(this.maxStepHeight / this.voxelSize));
        for (let s = 1; s <= maxSteps; s++) {
          const stepUpY = this.position.y + s * this.voxelSize;
          if (!this.collidesAt(nextX, stepUpY, nextZ, getVoxel)) {
            const lift = stepUpY - this.position.y;
            this.position.x = nextX;
            this.position.z = nextZ;
            this.position.y = stepUpY;
            this.visualStepOffset -= lift;
            return;
          }
        }
      }

      if (axis === 'x') this.velocity.x = 0;
      else this.velocity.z = 0;
    };

    tryMoveAxis('x', this.velocity.x * clampedDt);
    tryMoveAxis('z', this.velocity.z * clampedDt);

    const dyTotal = this.velocity.y * clampedDt;
    const subSteps = Math.max(1, Math.ceil(Math.abs(dyTotal) / (this.voxelSize * 0.75)));
    const dy = dyTotal / subSteps;
    this.grounded = false;

    for (let i = 0; i < subSteps; i++) {
      const nextY = this.position.y + dy;
      if (!this.collidesAt(this.position.x, nextY, this.position.z, getVoxel)) {
        this.position.y = nextY;
      } else {
        if (dy < 0) {
          const eps = Math.min(0.002, this.voxelSize * 0.05);
          const footVoxelY = Math.floor((nextY + eps) / this.voxelSize);
          this.position.y = (footVoxelY + 1) * this.voxelSize;
          this.grounded = true;
        }
        this.velocity.y = 0;
        break;
      }
    }

    if (this.position.y < this.minWorldY) {
      this.position.y = this.minWorldY;
      this.velocity.y = 0;
      this.grounded = true;
    }

    this.visualStepOffset *= Math.exp(-18 * clampedDt);
    if (Math.abs(this.visualStepOffset) < 0.0005) this.visualStepOffset = 0;

    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (this.grounded && horizSpeed > 0.25) {
      this.walkBobPhase += clampedDt * horizSpeed * 3.4;
    }
  }
}
