import { VOXEL_MAT_DEFAULT, VOXEL_MAT_GLASS } from './VoxelPotatoShader.js';
import type { VoxelMesherPaletteEntry } from './VoxelMesher.js';

export type VoxelSoundGroup =
  | 'stone'
  | 'dirt'
  | 'grass'
  | 'wood'
  | 'leaves'
  | 'sand'
  | 'snow'
  | 'metal'
  | 'glass'
  | 'water';

export interface VoxelBlockDefinition {
  /** Numeric block ID in [0..255]. ID 0 is always reserved for air. */
  id: number;
  /** Unique string key (e.g. 'grass', 'stone', 'lantern'). */
  name: string;
  /** Base hex color. */
  color: number;
  /** Optional top-face hex color override. */
  topColor?: number;
  /** Optional bottom-face hex color override. */
  bottomColor?: number;
  /** VoxelPotatoShader material ID (0..6). */
  shaderMatId?: number;
  /** Mining/break hardness (0 = instant, higher = tougher). Default 1.0. */
  hardness?: number;
  /** Resistance against explosions (0..100). Default 1.0. */
  blastResistance?: number;
  /** Surface friction factor for physics/character movement (0..1). Default 0.85. */
  friction?: number;
  /** Whether entities collide solidly with this block. Default true for id > 0. */
  solid?: boolean;
  /** Whether the block is rendered as translucent / lets light pass cleanly. Default false. */
  transparent?: boolean;
  /** Whether light is blocked completely by this voxel. Default !transparent && solid. */
  opaque?: boolean;
  /** Whether the voxel behaves as a swimmable fluid (water/lava). Default false. */
  fluid?: boolean;
  /** Light level emitted by this voxel (0..15). Default 0. */
  lightEmission?: number;
  /** Optional vertex color emissive boost (>1.0 for glowing lanterns). */
  emissiveBoost?: number;
  /** Acoustic material family for spatial audio foley. Default 'stone'. */
  soundGroup?: VoxelSoundGroup;
}

/**
 * Data-driven Voxel Block & Material Registry for @voxl.
 * Stores rich block metadata alongside flat 256-entry TypedArray LUTs so hot loops
 * (physics, lighting, explosions, meshing, audio) query properties in O(1) with zero allocations.
 */
export class VoxelBlockRegistry {
  private readonly byId = new Map<number, VoxelBlockDefinition>();
  private readonly byName = new Map<string, VoxelBlockDefinition>();

  // Flat 256-entry O(1) LUTs for hot-loop queries
  readonly solidLut = new Uint8Array(256);
  readonly transparentLut = new Uint8Array(256);
  readonly opaqueLut = new Uint8Array(256);
  readonly fluidLut = new Uint8Array(256);
  readonly lightEmissionLut = new Uint8Array(256);
  readonly hardnessLut = new Float32Array(256);
  readonly blastResistanceLut = new Float32Array(256);
  readonly frictionLut = new Float32Array(256);

  constructor(initialBlocks?: readonly VoxelBlockDefinition[]) {
    this.register({
      id: 0,
      name: 'air',
      color: 0x000000,
      solid: false,
      transparent: true,
      opaque: false,
      fluid: false,
      hardness: 0,
      blastResistance: 0,
      friction: 0,
      lightEmission: 0,
      soundGroup: 'grass',
    });
    if (initialBlocks) {
      this.registerAll(initialBlocks);
    }
  }

  register(def: VoxelBlockDefinition): this {
    const id = def.id & 0xff;
    const solid = def.solid ?? id !== 0;
    const transparent = def.transparent ?? false;
    const fluid = def.fluid ?? false;
    const opaque = def.opaque ?? (!transparent && !fluid && id !== 0);
    const lightEmission = Math.max(0, Math.min(15, Math.floor(def.lightEmission ?? 0)));
    const hardness = Math.max(0, def.hardness ?? (id === 0 ? 0 : 1.0));
    const blastResistance = Math.max(0, def.blastResistance ?? hardness);
    const friction = Math.max(0, Math.min(1, def.friction ?? 0.85));

    const normalized: VoxelBlockDefinition = {
      ...def,
      id,
      solid,
      transparent,
      opaque,
      fluid,
      lightEmission,
      hardness,
      blastResistance,
      friction,
      soundGroup: def.soundGroup ?? (fluid ? 'water' : 'stone'),
      shaderMatId: def.shaderMatId ?? (transparent || fluid ? VOXEL_MAT_GLASS : VOXEL_MAT_DEFAULT),
    };

    this.byId.set(id, normalized);
    this.byName.set(def.name, normalized);

    this.solidLut[id] = solid ? 1 : 0;
    this.transparentLut[id] = transparent ? 1 : 0;
    this.opaqueLut[id] = opaque ? 1 : 0;
    this.fluidLut[id] = fluid ? 1 : 0;
    this.lightEmissionLut[id] = lightEmission;
    this.hardnessLut[id] = hardness;
    this.blastResistanceLut[id] = blastResistance;
    this.frictionLut[id] = friction;
    return this;
  }

  registerAll(defs: readonly VoxelBlockDefinition[]): this {
    for (let i = 0; i < defs.length; i++) {
      this.register(defs[i]);
    }
    return this;
  }

  get(id: number): VoxelBlockDefinition | undefined {
    return this.byId.get(id & 0xff);
  }

  getByName(name: string): VoxelBlockDefinition | undefined {
    return this.byName.get(name);
  }

  getIdByName(name: string): number {
    return this.byName.get(name)?.id ?? 0;
  }

  isSolid(id: number): boolean {
    return this.solidLut[id & 0xff] === 1;
  }

  isOpaque(id: number): boolean {
    return this.opaqueLut[id & 0xff] === 1;
  }

  isTransparent(id: number): boolean {
    return this.transparentLut[id & 0xff] === 1;
  }

  isFluid(id: number): boolean {
    return this.fluidLut[id & 0xff] === 1;
  }

  getLightEmission(id: number): number {
    return this.lightEmissionLut[id & 0xff];
  }

  getSoundGroup(id: number): VoxelSoundGroup {
    return this.byId.get(id & 0xff)?.soundGroup ?? 'stone';
  }

  listBlocks(): VoxelBlockDefinition[] {
    return Array.from(this.byId.values());
  }

  /** Exports a palette map ready for `buildVoxelChunkGeometry` / `VoxelMesher`. */
  toMesherPalette(): Record<number, VoxelMesherPaletteEntry> {
    const palette: Record<number, VoxelMesherPaletteEntry> = {};
    for (const [id, def] of this.byId) {
      if (id === 0) continue;
      palette[id] = {
        color: def.color,
        topColor: def.topColor,
        bottomColor: def.bottomColor,
        shaderMatId: def.shaderMatId,
        transparent: def.transparent,
        emissiveBoost: def.emissiveBoost,
      };
    }
    return palette;
  }
}
