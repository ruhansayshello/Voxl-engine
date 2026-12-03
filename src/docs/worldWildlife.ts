import {
  BoxGeometry,
  Color,
  Euler,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Quaternion,
  Scene,
  Vector3,
} from '../engine';
import {
  BLOCKS,
  type BiomeId,
  type ProceduralTerrain,
  type TerrainColumnSample,
} from './proceduralTerrain';

// ============================================================================
// Living World Wildlife & Ambient Ecosystem (3 Single-Draw-Call Instanced Layers)
// ============================================================================

export type CritterKind = 'deer' | 'rabbit';
export type CritterState = 'graze' | 'wander' | 'flee';

interface BirdFlockState {
  centerX: number;
  centerZ: number;
  orbitRadius: number;
  altitudeAboveGround: number;
  angularSpeed: number;
  baseAngle: number;
  direction: 1 | -1;
  paletteIndex: number;
}

interface BirdAgent {
  flockIndex: number;
  angleOffset: number;
  radiusOffset: number;
  heightOffset: number;
  flapPhase: number;
  flapRate: number;
  scale: number;
  worldX: number;
  worldY: number;
  worldZ: number;
  bodyColor: number;
  wingColor: number;
}

export interface CritterAgent {
  kind: CritterKind;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  state: CritterState;
  stateTimer: number;
  gaitPhase: number;
  hopHeight: number;
  hasAntlers: boolean;
  scale: number;
  primaryColor: number;
  secondaryColor: number;
  accentColor: number;
}

type AmbientKind = 'butterfly' | 'firefly' | 'leaf';

interface AmbientAgent {
  kind: AmbientKind;
  x: number;
  y: number;
  z: number;
  baseY: number;
  phase: number;
  speed: number;
  driftX: number;
  driftZ: number;
  colorHex: number;
  scale: number;
  active: boolean;
}

export interface WildlifeStats {
  birds: number;
  deer: number;
  rabbits: number;
  butterflies: number;
  fireflies: number;
  fallingLeaves: number;
  fleeingCritters: number;
}

const FLOCK_COUNT = 3;
const BIRDS_PER_FLOCK = 8;
const TOTAL_BIRDS = FLOCK_COUNT * BIRDS_PER_FLOCK; // 24 birds
const PARTS_PER_BIRD = 4; // body + tail + left wing + right wing

const DEER_COUNT = 6;
const PARTS_PER_DEER = 10; // body + rump + neck + head + 2 antlers + 4 legs
const RABBIT_COUNT = 8;
const PARTS_PER_RABBIT = 7; // body + head + tail + 2 ears + 2 paws
const TOTAL_CRITTER_INSTANCES = DEER_COUNT * PARTS_PER_DEER + RABBIT_COUNT * PARTS_PER_RABBIT; // 116

const BUTTERFLY_COUNT = 28; // 2 wings each = 56 instances
const FIREFLY_COUNT = 24;   // 24 instances
const LEAF_COUNT = 28;      // 28 instances
const TOTAL_AMBIENT_INSTANCES = BUTTERFLY_COUNT * 2 + FIREFLY_COUNT + LEAF_COUNT; // 108

const BIRD_PALETTES: ReadonlyArray<{ body: number; wing: number }> = [
  { body: 0xe2e8f0, wing: 0x475569 }, // coastal gull
  { body: 0x334155, wing: 0x1e293b }, // forest swallow
  { body: 0xef4444, wing: 0xfacc15 }, // tropical jungle macaw
  { body: 0x0ea5e9, wing: 0x38bdf8 }, // sky bluebird
];

const BUTTERFLY_COLORS = [0xf97316, 0x38bdf8, 0xfacc15, 0xf472b6, 0xa855f7] as const;
const LEAF_COLORS = [0x4da04e, 0x2fa044, 0x84cc16, 0xeab308, 0x65a30d] as const;

function createSeededRng(seed: number): () => number {
  let state = (seed | 0) ^ 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wrapAngle(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

/**
 * Manages soaring bird flocks, grounded deer & rabbits with graze/wander/flee AI,
 * and biome-aware butterflies, fireflies, and drifting canopy leaves in just 3 draw calls.
 */
export class WorldWildlifeSystem {
  private readonly scene: Scene;
  private terrain: ProceduralTerrain;
  private rng: () => number;

  private readonly unitBoxGeo: BoxGeometry;
  private readonly wildlifeMat: MeshLambertMaterial;
  private readonly ambientMat: MeshBasicMaterial;

  readonly birdsMesh: InstancedMesh;
  readonly crittersMesh: InstancedMesh;
  readonly ambientMesh: InstancedMesh;

  private readonly flocks: BirdFlockState[] = [];
  private readonly birds: BirdAgent[] = [];
  readonly critters: CritterAgent[] = [];
  private readonly ambient: AmbientAgent[] = [];

  // Reusable zero-GC math scratch objects
  private readonly _mat = new Matrix4();
  private readonly _partMat = new Matrix4();
  private readonly _rootMat = new Matrix4();
  private readonly _pos = new Vector3();
  private readonly _scale = new Vector3();
  private readonly _quat = new Quaternion();
  private readonly _euler = new Euler(0, 0, 0, 'YXZ');
  private readonly _color = new Color();
  private readonly _colSample: TerrainColumnSample = {
    surfaceHeightM: 0,
    hasWater: false,
    waterHeightM: 0,
    biome: 'plains',
    surfaceBlock: BLOCKS.GRASS,
    subsurfaceBlock: BLOCKS.DIRT,
    deepBlock: BLOCKS.STONE,
    tintR: 1,
    tintG: 1,
    tintB: 1,
    clearingWeight: 0,
  };

  private _disposed = false;

  constructor(
    scene: Scene,
    terrain: ProceduralTerrain,
    anchorPos: { x: number; y: number; z: number }
  ) {
    this.scene = scene;
    this.terrain = terrain;
    this.rng = createSeededRng((terrain.seed | 0) ^ 0x51a7c3);

    this.unitBoxGeo = new BoxGeometry(1, 1, 1);
    this.wildlifeMat = new MeshLambertMaterial({ color: 0xffffff });
    this.ambientMat = new MeshBasicMaterial({ color: 0xffffff });

    this.birdsMesh = new InstancedMesh(
      this.unitBoxGeo,
      this.wildlifeMat,
      TOTAL_BIRDS * PARTS_PER_BIRD
    );
    this.birdsMesh.frustumCulled = false;

    this.crittersMesh = new InstancedMesh(
      this.unitBoxGeo,
      this.wildlifeMat,
      TOTAL_CRITTER_INSTANCES
    );
    this.crittersMesh.frustumCulled = false;

    this.ambientMesh = new InstancedMesh(
      this.unitBoxGeo,
      this.ambientMat,
      TOTAL_AMBIENT_INSTANCES
    );
    this.ambientMesh.frustumCulled = false;

    this.scene.add(this.birdsMesh);
    this.scene.add(this.crittersMesh);
    this.scene.add(this.ambientMesh);

    this.initEntities(anchorPos);
    this.update(1 / 60, anchorPos, 0, 'day', false);
  }

  /** Re-seeds and relocates all flocks, critters, and ambient life around a new terrain/spawn point. */
  reset(
    terrain: ProceduralTerrain,
    anchorPos: { x: number; y: number; z: number }
  ): void {
    this.terrain = terrain;
    this.rng = createSeededRng((terrain.seed | 0) ^ 0x51a7c3);
    this.initEntities(anchorPos);
    this.update(1 / 60, anchorPos, 0, 'day', false);
  }

  private initEntities(anchor: { x: number; y: number; z: number }): void {
    this.flocks.length = 0;
    this.birds.length = 0;
    this.critters.length = 0;
    this.ambient.length = 0;

    // 1. Initialize 3 soaring bird flocks orbiting around the anchor
    for (let f = 0; f < FLOCK_COUNT; f++) {
      const ang = (f / FLOCK_COUNT) * Math.PI * 2 + this.rng() * 0.9;
      const dist = 20 + f * 18 + this.rng() * 14;
      const cx = anchor.x + Math.cos(ang) * dist;
      const cz = anchor.z + Math.sin(ang) * dist;
      this.terrain.sampleColumn(cx, cz, this._colSample);
      const palIdx = this._colSample.biome === 'jungle' ? 2 : f % BIRD_PALETTES.length;
      this.flocks.push({
        centerX: cx,
        centerZ: cz,
        orbitRadius: 16 + this.rng() * 16,
        altitudeAboveGround: 18 + f * 8 + this.rng() * 8,
        angularSpeed: 0.20 + this.rng() * 0.14,
        baseAngle: this.rng() * Math.PI * 2,
        direction: f % 2 === 0 ? 1 : -1,
        paletteIndex: palIdx,
      });

      const pal = BIRD_PALETTES[palIdx];
      for (let b = 0; b < BIRDS_PER_FLOCK; b++) {
        this.birds.push({
          flockIndex: f,
          angleOffset: (b / BIRDS_PER_FLOCK) * 0.95 - 0.45 + (this.rng() - 0.5) * 0.18,
          radiusOffset: (this.rng() - 0.5) * 6.5,
          heightOffset: (this.rng() - 0.5) * 3.8,
          flapPhase: this.rng() * Math.PI * 2,
          flapRate: 6.2 + this.rng() * 2.4,
          scale: 0.85 + this.rng() * 0.45,
          worldX: cx,
          worldY: anchor.y + 22,
          worldZ: cz,
          bodyColor: pal.body,
          wingColor: pal.wing,
        });
      }
    }

    // 2. Initialize 6 articulated deer & 8 hopping rabbits
    for (let i = 0; i < DEER_COUNT; i++) {
      const spot = this.findValidCritterSpot(anchor.x, anchor.z, 12, 42);
      const coatTone = i % 3;
      this.critters.push({
        kind: 'deer',
        x: spot.x,
        y: spot.y,
        z: spot.z,
        yaw: this.rng() * Math.PI * 2,
        speed: 0,
        state: i % 2 === 0 ? 'graze' : 'wander',
        stateTimer: 1.5 + this.rng() * 4.5,
        gaitPhase: this.rng() * Math.PI * 2,
        hopHeight: 0,
        hasAntlers: i % 2 === 0,
        scale: 0.9 + this.rng() * 0.22,
        primaryColor: coatTone === 0 ? 0xa47148 : coatTone === 1 ? 0x8f5e3b : 0xb38056,
        secondaryColor: 0xe6d5c1,
        accentColor: 0x3b2618,
      });
    }

    for (let i = 0; i < RABBIT_COUNT; i++) {
      const spot = this.findValidCritterSpot(anchor.x, anchor.z, 8, 34);
      const furTone = i % 3;
      this.critters.push({
        kind: 'rabbit',
        x: spot.x,
        y: spot.y,
        z: spot.z,
        yaw: this.rng() * Math.PI * 2,
        speed: 0,
        state: i % 2 === 0 ? 'wander' : 'graze',
        stateTimer: 1.0 + this.rng() * 3.5,
        gaitPhase: this.rng() * Math.PI * 2,
        hopHeight: 0,
        hasAntlers: false,
        scale: 0.88 + this.rng() * 0.26,
        primaryColor: furTone === 0 ? 0xd9cbb8 : furTone === 1 ? 0x9c7b5e : 0xb8b2a8,
        secondaryColor: 0xf8fafc,
        accentColor: 0x4a3b31,
      });
    }

    // 3. Initialize butterflies, fireflies, and falling canopy leaves
    for (let i = 0; i < BUTTERFLY_COUNT; i++) {
      this.ambient.push(this.createAmbientAgent('butterfly', anchor));
    }
    for (let i = 0; i < FIREFLY_COUNT; i++) {
      this.ambient.push(this.createAmbientAgent('firefly', anchor));
    }
    for (let i = 0; i < LEAF_COUNT; i++) {
      this.ambient.push(this.createAmbientAgent('leaf', anchor));
    }
  }

  private createAmbientAgent(
    kind: AmbientKind,
    anchor: { x: number; y: number; z: number }
  ): AmbientAgent {
    const angle = this.rng() * Math.PI * 2;
    const dist = 2.0 + this.rng() * 20.0;
    const x = anchor.x + Math.cos(angle) * dist;
    const z = anchor.z + Math.sin(angle) * dist;
    this.terrain.sampleColumn(x, z, this._colSample);
    const groundY = this._colSample.hasWater
      ? this._colSample.waterHeightM
      : this._colSample.surfaceHeightM;

    if (kind === 'butterfly') {
      const baseY = groundY + 0.55 + this.rng() * 2.1;
      return {
        kind,
        x,
        y: baseY,
        z,
        baseY,
        phase: this.rng() * Math.PI * 2,
        speed: 1.2 + this.rng() * 1.1,
        driftX: (this.rng() - 0.5) * 1.4,
        driftZ: (this.rng() - 0.5) * 1.4,
        colorHex: BUTTERFLY_COLORS[Math.floor(this.rng() * BUTTERFLY_COLORS.length)],
        scale: 0.065 + this.rng() * 0.035,
        active: true,
      };
    }

    if (kind === 'firefly') {
      const baseY = groundY + 0.45 + this.rng() * 3.2;
      return {
        kind,
        x,
        y: baseY,
        z,
        baseY,
        phase: this.rng() * Math.PI * 2,
        speed: 0.65 + this.rng() * 0.85,
        driftX: (this.rng() - 0.5) * 0.7,
        driftZ: (this.rng() - 0.5) * 0.7,
        colorHex: this.rng() > 0.35 ? 0xfef08a : 0xbef264,
        scale: 0.045 + this.rng() * 0.025,
        active: true,
      };
    }

    // Drifting falling leaf
    const startH = groundY + 1.2 + this.rng() * 7.5;
    return {
      kind,
      x,
      y: startH,
      z,
      baseY: groundY,
      phase: this.rng() * Math.PI * 2,
      speed: 0.48 + this.rng() * 0.45,
      driftX: 0.25 + (this.rng() - 0.5) * 0.45,
      driftZ: (this.rng() - 0.5) * 0.45,
      colorHex: LEAF_COLORS[Math.floor(this.rng() * LEAF_COLORS.length)],
      scale: 0.07 + this.rng() * 0.04,
      active: true,
    };
  }

  private isPreferredCritterBiome(biome: BiomeId): boolean {
    return (
      biome === 'plains' ||
      biome === 'forest' ||
      biome === 'jungle' ||
      biome === 'taiga' ||
      biome === 'beach'
    );
  }

  private findValidCritterSpot(
    anchorX: number,
    anchorZ: number,
    minDist: number,
    maxDist: number
  ): { x: number; y: number; z: number } {
    this.terrain.sampleColumn(anchorX, anchorZ, this._colSample);
    let fallbackX = anchorX;
    let fallbackZ = anchorZ;
    let fallbackY = this._colSample.surfaceHeightM;
    let hasDryFallback = !this._colSample.hasWater;

    for (let attempt = 0; attempt < 48; attempt++) {
      const ang = this.rng() * Math.PI * 2;
      const spreadMax = attempt > 28 ? maxDist * 1.45 : maxDist;
      const dist = minDist + this.rng() * (spreadMax - minDist);
      const x = anchorX + Math.cos(ang) * dist;
      const z = anchorZ + Math.sin(ang) * dist;

      // Avoid spawning inside starter clearing cottage walls (x in 4.3..7.4m, z in 2.4..5.4m)
      if (this.terrain.includeStarterClearing && x > 3.8 && x < 7.8 && z > 2.0 && z < 5.8) {
        continue;
      }

      this.terrain.sampleColumn(x, z, this._colSample);
      const h = this._colSample.surfaceHeightM;
      const validWater = !this._colSample.hasWater;
      const biomeOk = this.isPreferredCritterBiome(this._colSample.biome);

      if (!validWater) continue;

      if (!hasDryFallback) {
        fallbackX = x;
        fallbackZ = z;
        fallbackY = h;
        hasDryFallback = true;
      }

      // Check local slope so critters don't spawn on sheer vertical cliffs
      const hX = this.terrain.sampleColumn(x + 0.8, z).surfaceHeightM;
      const hZ = this.terrain.sampleColumn(x, z + 0.8).surfaceHeightM;
      const slope = Math.max(Math.abs(hX - h), Math.abs(hZ - h));
      if (slope > 0.72) continue;

      if (biomeOk || attempt > 20) {
        return { x, y: h, z };
      }
    }

    return { x: fallbackX, y: fallbackY, z: fallbackZ };
  }

  /** Scares nearby deer and rabbits away from a threat (sprinting player or C4 detonation). */
  scareNear(origin: { x: number; y: number; z: number }, radiusM: number): number {
    const r2 = radiusM * radiusM;
    let scared = 0;
    for (let i = 0; i < this.critters.length; i++) {
      const c = this.critters[i];
      const dx = c.x - origin.x;
      const dz = c.z - origin.z;
      const d2 = dx * dx + dz * dz;
      if (d2 <= r2) {
        c.state = 'flee';
        c.stateTimer = 3.6 + this.rng() * 2.4;
        const fleeAngle = d2 > 1e-4 ? Math.atan2(dx, dz) : this.rng() * Math.PI * 2;
        c.yaw = fleeAngle + (this.rng() - 0.5) * 0.35;
        scared++;
      }
    }
    return scared;
  }

  /** Picks a nearby soaring bird position for 3D spatialized bird song. */
  sampleChirpPosition(
    listenerPos: { x: number; y: number; z: number },
    out: Vector3 = new Vector3()
  ): Vector3 | null {
    if (this.birds.length === 0) return null;
    const startIdx = Math.floor(this.rng() * this.birds.length);
    for (let k = 0; k < this.birds.length; k++) {
      const b = this.birds[(startIdx + k) % this.birds.length];
      const dist = Math.hypot(
        b.worldX - listenerPos.x,
        b.worldY - listenerPos.y,
        b.worldZ - listenerPos.z
      );
      if (dist <= 75) {
        return out.set(b.worldX, b.worldY, b.worldZ);
      }
    }
    return null;
  }

  getStats(): WildlifeStats {
    let butterflies = 0;
    let fireflies = 0;
    let fallingLeaves = 0;
    for (let i = 0; i < this.ambient.length; i++) {
      const a = this.ambient[i];
      if (!a.active) continue;
      if (a.kind === 'butterfly') butterflies++;
      else if (a.kind === 'firefly') fireflies++;
      else fallingLeaves++;
    }
    let fleeingCritters = 0;
    for (let i = 0; i < this.critters.length; i++) {
      if (this.critters[i].state === 'flee') fleeingCritters++;
    }
    return {
      birds: this.birds.length,
      deer: DEER_COUNT,
      rabbits: RABBIT_COUNT,
      butterflies,
      fireflies,
      fallingLeaves,
      fleeingCritters,
    };
  }

  update(
    dt: number,
    playerPos: { x: number; y: number; z: number },
    elapsed: number,
    skyPresetId: string,
    isSprinting: boolean
  ): void {
    if (this._disposed) return;
    const clampedDt = Math.min(0.05, Math.max(0.001, dt));
    this.updateBirds(clampedDt, playerPos, elapsed);
    this.updateCritters(clampedDt, playerPos, isSprinting);
    this.updateAmbientLife(clampedDt, playerPos, elapsed, skyPresetId);
  }

  private setPartMatrix(
    mesh: InstancedMesh,
    idx: number,
    rootMat: Matrix4,
    lx: number,
    ly: number,
    lz: number,
    rx: number,
    ry: number,
    rz: number,
    sx: number,
    sy: number,
    sz: number,
    colorHex: number
  ): void {
    this._pos.set(lx, ly, lz);
    this._euler.set(rx, ry, rz, 'YXZ');
    this._quat.setFromEuler(this._euler);
    this._scale.set(sx, sy, sz);
    this._partMat.compose(this._pos, this._quat, this._scale);
    this._mat.multiplyMatrices(rootMat, this._partMat);
    mesh.setMatrixAt(idx, this._mat);
    this._color.setHex(colorHex);
    mesh.setColorAt(idx, this._color);
  }

  private updateBirds(
    dt: number,
    playerPos: { x: number; y: number; z: number },
    elapsed: number
  ): void {
    // Advance flocks and seamlessly relocate any flock that drifts >115m away
    for (let f = 0; f < this.flocks.length; f++) {
      const fl = this.flocks[f];
      fl.baseAngle += fl.angularSpeed * fl.direction * dt;
      // Slow drift across sky
      fl.centerX += Math.cos(fl.baseAngle * 0.25 + f) * 1.4 * dt;
      fl.centerZ += Math.sin(fl.baseAngle * 0.25 + f) * 1.4 * dt;

      const dPlayer = Math.hypot(fl.centerX - playerPos.x, fl.centerZ - playerPos.z);
      if (dPlayer > 115) {
        const ang = this.rng() * Math.PI * 2;
        const dist = 24 + this.rng() * 34;
        fl.centerX = playerPos.x + Math.cos(ang) * dist;
        fl.centerZ = playerPos.z + Math.sin(ang) * dist;
        this.terrain.sampleColumn(fl.centerX, fl.centerZ, this._colSample);
        fl.paletteIndex =
          this._colSample.biome === 'jungle'
            ? 2
            : this._colSample.biome === 'beach'
              ? 0
              : Math.floor(this.rng() * BIRD_PALETTES.length);
        const pal = BIRD_PALETTES[fl.paletteIndex];
        for (let b = 0; b < this.birds.length; b++) {
          if (this.birds[b].flockIndex === f) {
            this.birds[b].bodyColor = pal.body;
            this.birds[b].wingColor = pal.wing;
          }
        }
      }
    }

    let inst = 0;
    for (let i = 0; i < this.birds.length; i++) {
      const bird = this.birds[i];
      const fl = this.flocks[bird.flockIndex];
      const theta = fl.baseAngle + bird.angleOffset;
      const r = Math.max(8, fl.orbitRadius + bird.radiusOffset);

      const wx = fl.centerX + Math.cos(theta) * r;
      const wz = fl.centerZ + Math.sin(theta) * r;
      this.terrain.sampleColumn(wx, wz, this._colSample);
      const groundH = this._colSample.hasWater
        ? this._colSample.waterHeightM
        : this._colSample.surfaceHeightM;
      const thermalWave = Math.sin(elapsed * 0.7 + i * 0.9) * 1.6;
      const wy = Math.max(groundH + 10, groundH + fl.altitudeAboveGround + bird.heightOffset + thermalWave);

      bird.worldX = wx;
      bird.worldY = wy;
      bird.worldZ = wz;

      // Heading tangent to orbit circle
      const tanX = -Math.sin(theta) * fl.direction;
      const tanZ = Math.cos(theta) * fl.direction;
      const headingYaw = Math.atan2(tanX, tanZ);
      const bankRoll = fl.direction * 0.28;

      // Alternate between active wing-flapping bursts and peaceful soaring glides
      const glideCycle = Math.sin(elapsed * 0.55 + i * 1.7);
      const flapAmp = glideCycle > -0.2 ? 0.62 : 0.10;
      bird.flapPhase += bird.flapRate * dt;
      const wingAngle = Math.sin(bird.flapPhase) * flapAmp;

      const s = bird.scale;
      this._pos.set(wx, wy, wz);
      this._euler.set(0, headingYaw, bankRoll, 'YXZ');
      this._quat.setFromEuler(this._euler);
      this._scale.set(s, s, s);
      this._rootMat.compose(this._pos, this._quat, this._scale);

      // Body
      this.setPartMatrix(this.birdsMesh, inst++, this._rootMat, 0, 0, 0, 0, 0, 0, 0.16, 0.12, 0.48, bird.bodyColor);
      // Tail wedge
      this.setPartMatrix(this.birdsMesh, inst++, this._rootMat, 0, 0.02, -0.32, 0.12, 0, 0, 0.24, 0.04, 0.22, bird.wingColor);
      // Left flapping wing
      this.setPartMatrix(
        this.birdsMesh,
        inst++,
        this._rootMat,
        -0.30 * Math.cos(wingAngle),
        0.04 + 0.24 * Math.sin(wingAngle),
        0.02,
        0,
        0,
        -wingAngle,
        0.58,
        0.045,
        0.22,
        bird.wingColor
      );
      // Right flapping wing
      this.setPartMatrix(
        this.birdsMesh,
        inst++,
        this._rootMat,
        0.30 * Math.cos(wingAngle),
        0.04 + 0.24 * Math.sin(wingAngle),
        0.02,
        0,
        0,
        wingAngle,
        0.58,
        0.045,
        0.22,
        bird.wingColor
      );
    }

    this.birdsMesh.instanceMatrix.needsUpdate = true;
    if (this.birdsMesh.instanceColor) this.birdsMesh.instanceColor.needsUpdate = true;
  }

  private updateCritters(
    dt: number,
    playerPos: { x: number; y: number; z: number },
    isSprinting: boolean
  ): void {
    const scareDist = isSprinting ? 9.5 : 4.8;
    const scareDist2 = scareDist * scareDist;

    let inst = 0;
    for (let i = 0; i < this.critters.length; i++) {
      const c = this.critters[i];
      const dxP = c.x - playerPos.x;
      const dzP = c.z - playerPos.z;
      const distP2 = dxP * dxP + dzP * dzP;

      // Recycle critter cleanly if player has wandered >58m away
      if (distP2 > 58 * 58) {
        const spot = this.findValidCritterSpot(playerPos.x, playerPos.z, 18, 44);
        c.x = spot.x;
        c.y = spot.y;
        c.z = spot.z;
        c.state = 'wander';
        c.stateTimer = 2.0 + this.rng() * 3.0;
        c.yaw = this.rng() * Math.PI * 2;
      }

      // React if player gets too close (especially when sprinting)
      if (distP2 < scareDist2 && c.state !== 'flee') {
        c.state = 'flee';
        c.stateTimer = 3.2 + this.rng() * 2.0;
        c.yaw = Math.atan2(dxP, dzP) + (this.rng() - 0.5) * 0.3;
      }

      c.stateTimer -= dt;
      if (c.stateTimer <= 0) {
        if (c.state === 'flee') {
          c.state = 'wander';
          c.stateTimer = 2.5 + this.rng() * 3.5;
        } else if (c.state === 'graze') {
          c.state = 'wander';
          c.stateTimer = 2.4 + this.rng() * 4.5;
          c.yaw = wrapAngle(c.yaw + (this.rng() - 0.5) * 2.2);
        } else {
          c.state = 'graze';
          c.stateTimer = 2.2 + this.rng() * 4.0;
        }
      }

      const targetSpeed =
        c.state === 'graze'
          ? 0
          : c.state === 'flee'
            ? c.kind === 'deer'
              ? 5.6
              : 4.3
            : c.kind === 'deer'
              ? 1.55
              : 1.35;

      c.speed += (targetSpeed - c.speed) * Math.min(1, 7.5 * dt);

      if (c.speed > 0.05) {
        if (c.state === 'wander') {
          c.yaw = wrapAngle(c.yaw + Math.sin(c.gaitPhase * 0.25 + i) * 0.45 * dt);
        }
        const nx = c.x + Math.sin(c.yaw) * c.speed * dt;
        const nz = c.z + Math.cos(c.yaw) * c.speed * dt;

        // Avoid walking into water, steep cliffs, or the starter cottage interior
        const inCottage =
          this.terrain.includeStarterClearing && nx > 4.1 && nx < 7.5 && nz > 2.3 && nz < 5.5;
        this.terrain.sampleColumn(nx, nz, this._colSample);
        const nextH = this._colSample.surfaceHeightM;
        const stepSlope = Math.abs(nextH - c.y);

        if (!inCottage && !this._colSample.hasWater && stepSlope < 0.75) {
          c.x = nx;
          c.z = nz;
          c.y += (nextH - c.y) * Math.min(1, 14 * dt);
        } else {
          // Turn back smoothly away from obstacle / water edge
          c.yaw = wrapAngle(c.yaw + Math.PI * 0.75 + (this.rng() - 0.5) * 0.8);
        }

        c.gaitPhase += dt * (c.kind === 'deer' ? c.speed * 4.6 : c.speed * 6.2);
        c.hopHeight = c.kind === 'rabbit' ? Math.abs(Math.sin(c.gaitPhase)) * (c.state === 'flee' ? 0.34 : 0.18) : 0;
      } else {
        this.terrain.sampleColumn(c.x, c.z, this._colSample);
        c.y += (this._colSample.surfaceHeightM - c.y) * Math.min(1, 14 * dt);
        c.hopHeight *= Math.exp(-12 * dt);
        c.gaitPhase += dt * 1.4; // subtle breathing / grazing nod
      }

      if (c.kind === 'deer') {
        inst = this.writeDeerInstances(c, inst);
      } else {
        inst = this.writeRabbitInstances(c, inst);
      }
    }

    this.crittersMesh.instanceMatrix.needsUpdate = true;
    if (this.crittersMesh.instanceColor) this.crittersMesh.instanceColor.needsUpdate = true;
  }

  private writeDeerInstances(c: CritterAgent, startIdx: number): number {
    let idx = startIdx;
    const s = c.scale;
    const moving = c.speed > 0.12;
    const legSwing = moving ? Math.sin(c.gaitPhase) * (c.state === 'flee' ? 0.62 : 0.38) : 0;
    const bounce = moving ? Math.abs(Math.cos(c.gaitPhase)) * 0.05 : 0;
    const grazePitch = c.state === 'graze' ? 0.75 + Math.sin(c.gaitPhase * 2.0) * 0.12 : 0;

    this._pos.set(c.x, c.y + bounce, c.z);
    this._euler.set(0, c.yaw, 0, 'YXZ');
    this._quat.setFromEuler(this._euler);
    this._scale.set(s, s, s);
    this._rootMat.compose(this._pos, this._quat, this._scale);

    // 1. Torso
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, 0, 0.78, 0, 0, 0, 0, 0.38, 0.36, 0.86, c.primaryColor);
    // 2. White rump tail
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, 0, 0.84, -0.45, -0.35, 0, 0, 0.16, 0.18, 0.12, c.secondaryColor);
    // 3. Neck (dips when grazing)
    const neckY = c.state === 'graze' ? 0.86 : 1.06;
    const neckZ = c.state === 'graze' ? 0.50 : 0.36;
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, 0, neckY, neckZ, grazePitch + 0.25, 0, 0, 0.17, 0.40, 0.18, c.primaryColor);
    // 4. Head + snout
    const headY = c.state === 'graze' ? 0.72 : 1.28;
    const headZ = c.state === 'graze' ? 0.68 : 0.48;
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, 0, headY, headZ, grazePitch * 0.5, 0, 0, 0.20, 0.20, 0.34, c.primaryColor);
    // 5-6. Twin Antlers (or compact ears for doe)
    const antlerH = c.hasAntlers ? 0.30 : 0.14;
    const antlerCol = c.hasAntlers ? c.secondaryColor : c.primaryColor;
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, -0.10, headY + 0.17, headZ - 0.04, 0, 0, 0.38, 0.045, antlerH, 0.045, antlerCol);
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, 0.10, headY + 0.17, headZ - 0.04, 0, 0, -0.38, 0.045, antlerH, 0.045, antlerCol);
    // 7-10. Four articulated legs
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, -0.12, 0.32, 0.28, legSwing, 0, 0, 0.09, 0.64, 0.09, c.accentColor);
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, 0.12, 0.32, 0.28, -legSwing, 0, 0, 0.09, 0.64, 0.09, c.accentColor);
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, -0.12, 0.32, -0.28, -legSwing, 0, 0, 0.09, 0.64, 0.09, c.accentColor);
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, 0.12, 0.32, -0.28, legSwing, 0, 0, 0.09, 0.64, 0.09, c.accentColor);

    return idx;
  }

  private writeRabbitInstances(c: CritterAgent, startIdx: number): number {
    let idx = startIdx;
    const s = c.scale;
    const hopTilt = c.hopHeight > 0.02 ? -0.26 : 0;
    const earTwitch = Math.sin(c.gaitPhase * 2.4) * 0.14;

    this._pos.set(c.x, c.y + c.hopHeight, c.z);
    this._euler.set(hopTilt, c.yaw, 0, 'YXZ');
    this._quat.setFromEuler(this._euler);
    this._scale.set(s, s, s);
    this._rootMat.compose(this._pos, this._quat, this._scale);

    // 1. Plump body
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, 0, 0.15, 0, 0, 0, 0, 0.20, 0.18, 0.28, c.primaryColor);
    // 2. Head
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, 0, 0.24, 0.16, 0, 0, 0, 0.15, 0.14, 0.16, c.primaryColor);
    // 3. Fluffy white cotton tail
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, 0, 0.16, -0.16, 0, 0, 0, 0.10, 0.10, 0.10, c.secondaryColor);
    // 4-5. Tall twin ears
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, -0.045, 0.38, 0.14, -0.18 + earTwitch, 0, 0.14, 0.04, 0.18, 0.04, c.primaryColor);
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, 0.045, 0.38, 0.14, -0.18 - earTwitch, 0, -0.14, 0.04, 0.18, 0.04, c.primaryColor);
    // 6-7. Hind/front paws
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, -0.07, 0.05, 0.02, 0, 0, 0, 0.06, 0.08, 0.16, c.accentColor);
    this.setPartMatrix(this.crittersMesh, idx++, this._rootMat, 0.07, 0.05, 0.02, 0, 0, 0, 0.06, 0.08, 0.16, c.accentColor);

    return idx;
  }

  private updateAmbientLife(
    dt: number,
    playerPos: { x: number; y: number; z: number },
    elapsed: number,
    skyPresetId: string
  ): void {
    const isWarmTwilight = skyPresetId === 'sunset' || skyPresetId === 'twilight';
    let inst = 0;

    for (let i = 0; i < this.ambient.length; i++) {
      const a = this.ambient[i];
      a.phase += dt * a.speed;

      // Recycle if outside 24m bubble around player
      const dx = a.x - playerPos.x;
      const dz = a.z - playerPos.z;
      if (dx * dx + dz * dz > 24 * 24) {
        const ang = this.rng() * Math.PI * 2;
        const dist = 6 + this.rng() * 17;
        a.x = playerPos.x + Math.cos(ang) * dist;
        a.z = playerPos.z + Math.sin(ang) * dist;
        this.terrain.sampleColumn(a.x, a.z, this._colSample);
        const gh = this._colSample.hasWater
          ? this._colSample.waterHeightM
          : this._colSample.surfaceHeightM;
        a.baseY = a.kind === 'leaf' ? gh : gh + 0.55 + this.rng() * 2.4;
        a.y = a.kind === 'leaf' ? gh + 3.5 + this.rng() * 5.5 : a.baseY;
      }

      this.terrain.sampleColumn(a.x, a.z, this._colSample);
      const biome = this._colSample.biome;
      const groundH = this._colSample.hasWater
        ? this._colSample.waterHeightM
        : this._colSample.surfaceHeightM;

      if (a.kind === 'butterfly') {
        const visible =
          !isWarmTwilight &&
          (biome === 'plains' || biome === 'forest' || biome === 'jungle' || biome === 'beach');
        a.active = visible;

        a.x += (a.driftX + Math.sin(a.phase * 1.3 + i) * 0.85) * dt;
        a.z += (a.driftZ + Math.cos(a.phase * 1.1 + i) * 0.85) * dt;
        a.y = groundH + 0.55 + (Math.sin(a.phase * 1.9 + i) * 0.5 + 0.5) * 1.9;

        if (!visible) {
          this.writeHiddenInstance(this.ambientMesh, inst++);
          this.writeHiddenInstance(this.ambientMesh, inst++);
          continue;
        }

        const heading = Math.atan2(a.driftX + Math.sin(a.phase * 1.3 + i) * 0.85, a.driftZ + Math.cos(a.phase * 1.1 + i) * 0.85);
        const flap = Math.sin(elapsed * 18.0 + i * 2.1) * 0.85;
        this._pos.set(a.x, a.y, a.z);
        this._euler.set(0, heading, 0, 'YXZ');
        this._quat.setFromEuler(this._euler);
        this._scale.set(1, 1, 1);
        this._rootMat.compose(this._pos, this._quat, this._scale);

        const s = a.scale;
        // Left & right fluttering butterfly wings
        this.setPartMatrix(this.ambientMesh, inst++, this._rootMat, -s * 0.55, 0, 0, 0, 0, flap, s, s * 0.18, s * 1.35, a.colorHex);
        this.setPartMatrix(this.ambientMesh, inst++, this._rootMat, s * 0.55, 0, 0, 0, 0, -flap, s, s * 0.18, s * 1.35, a.colorHex);
      } else if (a.kind === 'firefly') {
        const visible = isWarmTwilight || biome === 'jungle' || biome === 'forest';
        a.active = visible;

        a.x += (a.driftX + Math.cos(a.phase * 0.9 + i) * 0.45) * dt;
        a.z += (a.driftZ + Math.sin(a.phase * 0.8 + i) * 0.45) * dt;
        a.y = groundH + 0.5 + (Math.sin(a.phase * 1.2 + i) * 0.5 + 0.5) * 2.6;

        if (!visible) {
          this.writeHiddenInstance(this.ambientMesh, inst++);
          continue;
        }

        const pulse = 0.55 + 0.45 * Math.sin(elapsed * 3.8 + i * 1.7);
        const sz = a.scale * (isWarmTwilight ? 1.35 : 0.9) * pulse;
        this._pos.set(a.x, a.y, a.z);
        this._quat.identity();
        this._scale.set(sz, sz, sz);
        this._mat.compose(this._pos, this._quat, this._scale);
        this.ambientMesh.setMatrixAt(inst, this._mat);
        this._color.setHex(a.colorHex);
        this.ambientMesh.setColorAt(inst, this._color);
        inst++;
      } else {
        // Drifting falling canopy leaf
        const visible = biome === 'forest' || biome === 'jungle' || biome === 'taiga';
        a.active = visible;

        a.x += (a.driftX + Math.sin(a.phase * 2.2 + i) * 0.6) * dt;
        a.z += (a.driftZ + Math.cos(a.phase * 1.8 + i) * 0.6) * dt;
        a.y -= a.speed * dt;
        if (a.y < groundH + 0.08) {
          a.y = groundH + 4.2 + this.rng() * 5.0;
        }

        if (!visible) {
          this.writeHiddenInstance(this.ambientMesh, inst++);
          continue;
        }

        this._pos.set(a.x, a.y, a.z);
        this._euler.set(
          Math.sin(a.phase * 2.5) * 0.7,
          a.phase * 1.4,
          Math.cos(a.phase * 2.1) * 0.7,
          'YXZ'
        );
        this._quat.setFromEuler(this._euler);
        this._scale.set(a.scale, a.scale * 0.22, a.scale * 1.25);
        this._mat.compose(this._pos, this._quat, this._scale);
        this.ambientMesh.setMatrixAt(inst, this._mat);
        this._color.setHex(a.colorHex);
        this.ambientMesh.setColorAt(inst, this._color);
        inst++;
      }
    }

    this.ambientMesh.instanceMatrix.needsUpdate = true;
    if (this.ambientMesh.instanceColor) this.ambientMesh.instanceColor.needsUpdate = true;
  }

  private writeHiddenInstance(mesh: InstancedMesh, idx: number): void {
    this._pos.set(0, -1000, 0);
    this._quat.identity();
    this._scale.set(0.0001, 0.0001, 0.0001);
    this._mat.compose(this._pos, this._quat, this._scale);
    mesh.setMatrixAt(idx, this._mat);
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this.scene.remove(this.birdsMesh);
    this.scene.remove(this.crittersMesh);
    this.scene.remove(this.ambientMesh);
    this.unitBoxGeo.dispose();
    this.wildlifeMat.dispose();
    this.ambientMat.dispose();
  }
}
