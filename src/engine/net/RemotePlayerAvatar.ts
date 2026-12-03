import { Group } from '../core/Group.js';
import { Mesh } from '../core/Mesh.js';
import { BoxGeometry } from '../geometries/Geometries.js';
import { MeshLambertMaterial } from '../materials/MeshLambertMaterial.js';
import type { Scene } from '../scenes/Scene.js';
import type { InterpolatedRemotePlayer } from './VoxelNetClient.js';

/**
 * Lightweight procedural voxel-style 3D avatar (1.68m human scale matching MicroVoxelPlayer).
 * Shares unit geometries across all remote players to stay iGPU-friendly.
 */
export class RemotePlayerAvatar {
  readonly id: string;
  readonly root = new Group();
  readonly headPivot = new Group();
  readonly leftArmPivot = new Group();
  readonly rightArmPivot = new Group();
  readonly leftLegPivot = new Group();
  readonly rightLegPivot = new Group();

  private readonly bodyMat: MeshLambertMaterial;
  private readonly accentMat: MeshLambertMaterial;
  private readonly headMat: MeshLambertMaterial;
  private readonly visorMat: MeshLambertMaterial;
  private walkPhase = 0;

  constructor(id: string, colorHex: number, sharedGeos: AvatarSharedGeometries) {
    this.id = id;
    this.bodyMat = new MeshLambertMaterial({ color: colorHex });
    this.accentMat = new MeshLambertMaterial({ color: 0x1e293b });
    this.headMat = new MeshLambertMaterial({ color: 0xf1cfa0 });
    this.visorMat = new MeshLambertMaterial({ color: 0x0f172a });

    // Legs (0.0m -> 0.62m)
    this.leftLegPivot.position.set(-0.11, 0.62, 0);
    const leftLeg = new Mesh(sharedGeos.leg, this.accentMat);
    leftLeg.position.set(0, -0.31, 0);
    this.leftLegPivot.add(leftLeg);

    this.rightLegPivot.position.set(0.11, 0.62, 0);
    const rightLeg = new Mesh(sharedGeos.leg, this.accentMat);
    rightLeg.position.set(0, -0.31, 0);
    this.rightLegPivot.add(rightLeg);

    // Torso (0.62m -> 1.24m)
    const torso = new Mesh(sharedGeos.torso, this.bodyMat);
    torso.position.set(0, 0.93, 0);

    // Arms (attached at shoulder y = 1.20m)
    this.leftArmPivot.position.set(-0.27, 1.20, 0);
    const leftArm = new Mesh(sharedGeos.arm, this.bodyMat);
    leftArm.position.set(0, -0.26, 0);
    this.leftArmPivot.add(leftArm);

    this.rightArmPivot.position.set(0.27, 1.20, 0);
    const rightArm = new Mesh(sharedGeos.arm, this.bodyMat);
    rightArm.position.set(0, -0.26, 0);
    this.rightArmPivot.add(rightArm);

    // Head + forward-facing visor (-Z is forward in @voxl first-person camera)
    this.headPivot.position.set(0, 1.26, 0);
    const head = new Mesh(sharedGeos.head, this.headMat);
    head.position.set(0, 0.19, 0);
    const visor = new Mesh(sharedGeos.visor, this.visorMat);
    visor.position.set(0, 0.21, -0.185);
    const helmetBand = new Mesh(sharedGeos.helmetBand, this.bodyMat);
    helmetBand.position.set(0, 0.34, 0);
    this.headPivot.add(head);
    this.headPivot.add(visor);
    this.headPivot.add(helmetBand);

    this.root.add(this.leftLegPivot);
    this.root.add(this.rightLegPivot);
    this.root.add(torso);
    this.root.add(this.leftArmPivot);
    this.root.add(this.rightArmPivot);
    this.root.add(this.headPivot);
  }

  update(state: InterpolatedRemotePlayer, dt: number, elapsed: number): void {
    const hoverOffset = state.flying ? Math.sin(elapsed * 4.0) * 0.08 : 0;
    this.root.position.set(state.x, state.y + hoverOffset, state.z);
    this.root.rotation.y = state.yaw;
    this.headPivot.rotation.x = Math.max(-0.9, Math.min(0.9, state.pitch));

    if (state.flying) {
      this.leftLegPivot.rotation.x = 0.22;
      this.rightLegPivot.rotation.x = -0.12;
      this.leftArmPivot.rotation.x = -0.35;
      this.rightArmPivot.rotation.x = -0.35;
    } else if (state.speed > 0.12) {
      this.walkPhase += dt * Math.min(12, 4 + state.speed * 2.2);
      const swing = Math.sin(this.walkPhase) * Math.min(0.75, state.speed * 0.22);
      this.leftLegPivot.rotation.x = swing;
      this.rightLegPivot.rotation.x = -swing;
      this.leftArmPivot.rotation.x = -swing * 0.8;
      this.rightArmPivot.rotation.x = swing * 0.8;
    } else {
      // Gently relax limbs to neutral stance
      const decay = Math.max(0, 1 - dt * 10);
      this.leftLegPivot.rotation.x *= decay;
      this.rightLegPivot.rotation.x *= decay;
      this.leftArmPivot.rotation.x *= decay;
      this.rightArmPivot.rotation.x *= decay;
    }
  }

  dispose(): void {
    this.bodyMat.dispose();
    this.accentMat.dispose();
    this.headMat.dispose();
    this.visorMat.dispose();
  }
}

interface AvatarSharedGeometries {
  leg: BoxGeometry;
  torso: BoxGeometry;
  arm: BoxGeometry;
  head: BoxGeometry;
  visor: BoxGeometry;
  helmetBand: BoxGeometry;
}

/**
 * Manages a dynamic set of RemotePlayerAvatar meshes synced to a @voxl Scene.
 */
export class RemoteAvatarManager {
  private readonly scene: Scene;
  private readonly avatars = new Map<string, RemotePlayerAvatar>();
  private readonly sharedGeos: AvatarSharedGeometries;

  constructor(scene: Scene) {
    this.scene = scene;
    this.sharedGeos = {
      leg: new BoxGeometry(0.16, 0.62, 0.16),
      torso: new BoxGeometry(0.40, 0.62, 0.22),
      arm: new BoxGeometry(0.13, 0.56, 0.14),
      head: new BoxGeometry(0.36, 0.36, 0.36),
      visor: new BoxGeometry(0.28, 0.10, 0.03),
      helmetBand: new BoxGeometry(0.38, 0.10, 0.38),
    };
  }

  sync(players: readonly InterpolatedRemotePlayer[], dt: number, elapsed: number): void {
    const activeIds = new Set<string>();
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      activeIds.add(p.id);
      let avatar = this.avatars.get(p.id);
      if (!avatar) {
        avatar = new RemotePlayerAvatar(p.id, p.colorHex, this.sharedGeos);
        this.avatars.set(p.id, avatar);
        this.scene.add(avatar.root);
      }
      avatar.update(p, dt, elapsed);
    }

    for (const [id, avatar] of this.avatars) {
      if (!activeIds.has(id)) {
        this.scene.remove(avatar.root);
        avatar.dispose();
        this.avatars.delete(id);
      }
    }
  }

  get count(): number {
    return this.avatars.size;
  }

  dispose(): void {
    for (const avatar of this.avatars.values()) {
      this.scene.remove(avatar.root);
      avatar.dispose();
    }
    this.avatars.clear();
    this.sharedGeos.leg.dispose();
    this.sharedGeos.torso.dispose();
    this.sharedGeos.arm.dispose();
    this.sharedGeos.head.dispose();
    this.sharedGeos.visor.dispose();
    this.sharedGeos.helmetBand.dispose();
  }
}
