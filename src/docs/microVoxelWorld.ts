import {
  BackSide,
  BufferGeometry,
  Color,
  Mesh,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  VoxelWorld,
  buildVoxelChunkGeometry,
  encodeChunkId,
} from '../engine';
import {
  BLOCKS,
  CLEARING_BASE_HEIGHT_M,
  MICRO_VOXEL_BLOCK_REGISTRY,
  MICRO_VOXEL_PALETTE,
  ProceduralTerrain,
  sampleLandmarkVoxel,
  samplePropVoxel,
  sampleTreeVoxel,
  type TerrainColumnSample,
  type WorldLandmarkDescriptor,
  type WorldPropDescriptor,
  type WorldTreeDescriptor,
} from './proceduralTerrain';

export { BLOCKS, MICRO_VOXEL_PALETTE };

// ============================================================================
// 5cm Micro-Voxel World Constants (20 voxels = 1.0 meter)
// ============================================================================

export const VOXEL_SIZE = 0.05;
export const CHUNK_X = 32;
export const CHUNK_Y = 88;
export const CHUNK_Z = 32;
export const GRID_CHUNKS = 5;
export const WORLD_X = CHUNK_X * GRID_CHUNKS; // 160 voxels = 8.0m
export const WORLD_Y = CHUNK_Y;               // 88 voxels  = 4.4m
export const WORLD_Z = CHUNK_Z * GRID_CHUNKS; // 160 voxels = 8.0m

export interface HotbarSlotSpec {
  key: string;
  blockId: number;
  label: string;
  swatch: string;
}

export const HOTBAR_SLOTS: readonly HotbarSlotSpec[] = [
  { key: '1', blockId: BLOCKS.GRASS, label: 'Grass', swatch: '#5ca647' },
  { key: '2', blockId: BLOCKS.DIRT, label: 'Dirt', swatch: '#855e40' },
  { key: '3', blockId: BLOCKS.STONE, label: 'Stone', swatch: '#7d8895' },
  { key: '4', blockId: BLOCKS.WOOD, label: 'Wood', swatch: '#9b6b42' },
  { key: '5', blockId: BLOCKS.LEAVES, label: 'Leaves', swatch: '#3d8b40' },
  { key: '6', blockId: BLOCKS.BRICK, label: 'Brick', swatch: '#b85d43' },
  { key: '7', blockId: BLOCKS.LANTERN, label: 'Lantern', swatch: '#fbbf24' },
  { key: '8', blockId: BLOCKS.SNOW, label: 'Snow', swatch: '#edf4fc' },
];

export function isVoxelSolidForPhysics(blockId: number): boolean {
  return MICRO_VOXEL_BLOCK_REGISTRY.isSolid(blockId);
}

// ============================================================================
// Deterministic Terrain Height + Human-Scale 5cm Clearing Generator
// ============================================================================

export function getBaseGroundY(x: number, z: number): number {
  // Flat playable courtyard center with gentle 5cm micro-terraces around the edges
  const dx = (x - WORLD_X * 0.5) / (WORLD_X * 0.5);
  const dz = (z - WORLD_Z * 0.5) / (WORLD_Z * 0.5);
  const dist = Math.sqrt(dx * dx + dz * dz);
  const rimLift = Math.max(0, dist - 0.55) * 10;
  const ripple = Math.sin(x * 0.075) * 1.4 + Math.cos(z * 0.085) * 1.4;
  return Math.max(4, Math.min(20, Math.round(10 + ripple + rimLift)));
}

function hash2D(x: number, z: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(z, 668265263);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function hash3D(x: number, y: number, z: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 2147483647);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

export interface MicroVoxelWorldMeta {
  spawnX: number;
  spawnY: number;
  spawnZ: number;
  spawnYaw: number;
  spawnPitch: number;
  chunkKeys: string[];
}

/**
 * Seeds a human-scale 5cm micro-voxel clearing with:
 * - Rolling 5cm-stepped grass/dirt terrain + winding sandy footpath
 * - Shallow courtyard pond with timber footbridge & stone lantern post
 * - Walk-in stone & brick pavilion (2.05m arched doorway, framed windows, 15cm stone stairs, wooden crates)
 * - 5 tall multi-voxel oak & pine trees (3.1m - 4.1m tall) with flared roots, branches & dappled leaf canopies
 */
export function populateMicroVoxelWorld(world: VoxelWorld): MicroVoxelWorldMeta {
  const chunkKeys: string[] = [];
  for (let cx = 0; cx < GRID_CHUNKS; cx++) {
    for (let cz = 0; cz < GRID_CHUNKS; cz++) {
      world.acquireChunkSlot(encodeChunkId(cx, cz), cx * CHUNK_X, 0, cz * CHUNK_Z);
      chunkKeys.push(`${cx},${cz}`);
    }
  }

  const setSafe = (x: number, y: number, z: number, id: number): void => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iz = Math.floor(z);
    if (ix < 0 || ix >= WORLD_X || iy < 0 || iy >= WORLD_Y || iz < 0 || iz >= WORLD_Z) return;
    world.setVoxel(ix, iy, iz, id);
  };

  const fillBox = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    id: number
  ): void => {
    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          setSafe(x, y, z, id);
        }
      }
    }
  };

  // Pond center & cottage footprint (in voxel coords)
  const pondCx = 46;
  const pondCz = 78;
  const pondRx = 20;
  const pondRz = 16;
  const waterY = 9;

  // Cottage footprint: x in [92..144] (2.6m), z in [54..102] (2.4m), floor at y=11
  const cotX0 = 92;
  const cotX1 = 144;
  const cotZ0 = 54;
  const cotZ1 = 102;
  const cotFloorY = 11;

  // 1. Base rolling terrain + pond basin + sandy footpath
  for (let x = 0; x < WORLD_X; x++) {
    for (let z = 0; z < WORLD_Z; z++) {
      let surfaceY = getBaseGroundY(x, z);

      // Flatten cottage terrace pad smoothly
      if (x >= cotX0 - 8 && x <= cotX1 + 6 && z >= cotZ0 - 6 && z <= cotZ1 + 6) {
        surfaceY = cotFloorY;
      }

      // Pond carving
      const pdx = (x - pondCx) / pondRx;
      const pdz = (z - pondCz) / pondRz;
      const pDist = Math.sqrt(pdx * pdx + pdz * pdz);
      if (pDist < 1.15) {
        const bowl = Math.round((1.15 - pDist) * 5.2);
        surfaceY = Math.min(surfaceY, waterY + 1 - bowl);
      }

      // Winding footpath from spawn (x=54, z=126) -> past pond -> cottage doorway (x=92, z=78)
      const pathCenterX = 54 + (126 - z) * 0.55 + Math.sin(z * 0.09) * 5;
      const onPath = z >= 72 && z <= 136 && Math.abs(x - pathCenterX) < 7.5 && pDist > 1.05;

      for (let y = 0; y <= surfaceY; y++) {
        let id: number;
        if (y === surfaceY) {
          if (pDist < 1.12) {
            id = BLOCKS.SAND;
          } else if (onPath) {
            id = hash2D(x, z) > 0.82 ? BLOCKS.STONE : BLOCKS.SAND;
          } else {
            id = BLOCKS.GRASS;
          }
        } else if (y >= surfaceY - 3) {
          id = BLOCKS.DIRT;
        } else {
          id = BLOCKS.STONE;
        }
        setSafe(x, y, z, id);
      }

      // Fill pond water up to waterY
      if (pDist < 0.98 && surfaceY < waterY) {
        for (let y = surfaceY + 1; y <= waterY; y++) {
          setSafe(x, y, z, BLOCKS.WATER);
        }
      }
    }
  }

  // 2. Micro-voxel Timber Footbridge across the south edge of the pond (x in [28..64], z in [86..96])
  for (let x = 28; x <= 64; x++) {
    const t = (x - 46) / 18;
    const archY = waterY + 2 + Math.round((1 - t * t) * 2.5);
    for (let z = 86; z <= 95; z++) {
      // Planks with tiny 5cm visual grooves
      if (x % 3 !== 0 || z === 86 || z === 95) {
        setSafe(x, archY, z, BLOCKS.WOOD);
      }
      if (z === 86 || z === 95) {
        setSafe(x, archY - 1, z, BLOCKS.WOOD);
      }
    }
    // Bridge posts & railings (0.9m tall = 18 voxels)
    if (x === 29 || x === 46 || x === 63) {
      for (let y = waterY - 2; y <= archY + 14; y++) {
        setSafe(x, y, 86, BLOCKS.WOOD);
        setSafe(x, y, 95, BLOCKS.WOOD);
      }
      if (x === 46) {
        setSafe(x, archY + 15, 86, BLOCKS.LANTERN);
        setSafe(x, archY + 15, 95, BLOCKS.LANTERN);
      }
    }
    if (x >= 29 && x <= 63) {
      setSafe(x, archY + 12, 86, BLOCKS.WOOD);
      setSafe(x, archY + 12, 95, BLOCKS.WOOD);
    }
  }

  // 3. Human-Scale Stone & Brick Cottage Ruin / Pavilion (2.6m x 2.4m, 2.3m tall walls, 20cm thick!)
  const wallH = 44; // 2.2m tall walls
  const wallT = 3;  // 4 voxels thick (20cm!)
  const roofY = cotFloorY + wallH;

  // Stone foundation & smooth cobblestone floor
  fillBox(cotX0 - 2, cotFloorY - 2, cotZ0 - 2, cotX1 + 2, cotFloorY, cotZ1 + 2, BLOCKS.STONE);

  // Build 4 thick brick/stone walls (stone plinth at bottom, brick body, timber corner posts)
  for (let y = cotFloorY + 1; y <= roofY; y++) {
    const relY = y - cotFloorY;
    const wallMat = relY <= 10 ? BLOCKS.STONE : BLOCKS.BRICK;

    // West wall (x = cotX0..cotX0+wallT) — faces player spawn, has arched doorway!
    for (let x = cotX0; x <= cotX0 + wallT; x++) {
      for (let z = cotZ0; z <= cotZ1; z++) {
        const dzDoor = Math.abs(z - 78);
        const inDoorRect = dzDoor <= 10 && relY <= 36;
        const inDoorArch = dzDoor * dzDoor + Math.max(0, relY - 36) * Math.max(0, relY - 36) <= 100 && relY > 36;
        if (inDoorRect || inDoorArch) continue;
        setSafe(x, y, z, wallMat);
      }
    }

    // East wall (x = cotX1-wallT..cotX1) — back wall with wide panoramic window
    for (let x = cotX1 - wallT; x <= cotX1; x++) {
      for (let z = cotZ0; z <= cotZ1; z++) {
        const inWin = z >= 68 && z <= 88 && relY >= 18 && relY <= 34;
        if (inWin) continue;
        setSafe(x, y, z, wallMat);
      }
    }

    // North wall (z = cotZ0..cotZ0+wallT) — two tall windows
    for (let z = cotZ0; z <= cotZ0 + wallT; z++) {
      for (let x = cotX0; x <= cotX1; x++) {
        const inWin1 = x >= 104 && x <= 114 && relY >= 18 && relY <= 34;
        const inWin2 = x >= 122 && x <= 132 && relY >= 18 && relY <= 34;
        if (inWin1 || inWin2) continue;
        setSafe(x, y, z, wallMat);
      }
    }

    // South wall (z = cotZ1-wallT..cotZ1) — weathered partial ruin opening + window
    for (let z = cotZ1 - wallT; z <= cotZ1; z++) {
      for (let x = cotX0; x <= cotX1; x++) {
        const inWin = x >= 110 && x <= 128 && relY >= 18 && relY <= 34;
        if (inWin) continue;
        // Slight weathered ruin break in top-right corner
        if (x > 134 && relY > 30 + (144 - x)) continue;
        setSafe(x, y, z, wallMat);
      }
    }
  }

  // Timber corner columns & roof beams (15cm x 15cm beams = 3x3 micro-voxels)
  const corners = [
    [cotX0, cotZ0],
    [cotX1 - 2, cotZ0],
    [cotX0, cotZ1 - 2],
    [cotX1 - 2, cotZ1 - 2],
  ];
  for (const [cx, cz] of corners) {
    fillBox(cx, cotFloorY + 1, cz, cx + 2, roofY + 2, cz + 2, BLOCKS.WOOD);
  }
  // Exposed timber rafters across top (every 12 voxels = 60cm apart)
  for (let z = cotZ0 + 2; z <= cotZ1 - 2; z += 12) {
    fillBox(cotX0 - 2, roofY + 1, z, cotX1 + 2, roofY + 3, z + 2, BLOCKS.WOOD);
  }
  // Partial pitched timber roof on north half so interior feels airy & sunlit
  for (let step = 0; step < 12; step++) {
    fillBox(cotX0 - 2, roofY + 4 + step, cotZ0 - 1 + step * 2, cotX1 + 2, roofY + 4 + step, cotZ0 + step * 2 + 1, BLOCKS.WOOD);
  }

  // Hanging interior lantern (20cm x 20cm glow core) + front doorway lantern
  fillBox(118, roofY - 10, 77, 119, roofY, 78, BLOCKS.WOOD);
  fillBox(117, roofY - 14, 76, 120, roofY - 11, 79, BLOCKS.LANTERN);
  fillBox(cotX0 - 3, cotFloorY + 32, 64, cotX0 - 1, cotFloorY + 35, 66, BLOCKS.LANTERN);

  // Micro-voxel stone staircase up to the cottage entrance (3 voxels = 15cm per riser!)
  for (let step = 0; step < 3; step++) {
    const sx = cotX0 - 8 + step * 3;
    const sy = cotFloorY - 2 + step;
    fillBox(sx, cotFloorY - 4, 67, sx + 2, sy, 89, BLOCKS.STONE);
  }

  // Micro-voxel wooden workbench / table inside cottage (0.8m tall = 16 voxels)
  fillBox(126, cotFloorY + 1, 62, 128, cotFloorY + 14, 64, BLOCKS.WOOD);
  fillBox(136, cotFloorY + 1, 62, 138, cotFloorY + 14, 64, BLOCKS.WOOD);
  fillBox(126, cotFloorY + 1, 74, 128, cotFloorY + 14, 76, BLOCKS.WOOD);
  fillBox(136, cotFloorY + 1, 74, 138, cotFloorY + 14, 76, BLOCKS.WOOD);
  fillBox(125, cotFloorY + 15, 61, 139, cotFloorY + 16, 77, BLOCKS.WOOD);
  // Small glowing lantern cube sitting on the table (15cm cube)
  fillBox(131, cotFloorY + 17, 68, 133, cotFloorY + 19, 70, BLOCKS.LANTERN);

  // Stacked micro-voxel wooden crates outside south-west corner (45cm crates = 9x9x9!)
  const buildCrate = (bx: number, by: number, bz: number, size: number) => {
    for (let y = 0; y < size; y++) {
      for (let z = 0; z < size; z++) {
        for (let x = 0; x < size; x++) {
          const isBorder =
            x === 0 || x === size - 1 || y === 0 || y === size - 1 || z === 0 || z === size - 1;
          setSafe(bx + x, by + y, bz + z, isBorder ? BLOCKS.WOOD : BLOCKS.DIRT);
        }
      }
    }
  };
  const crateGround = getBaseGroundY(82, 108);
  buildCrate(78, crateGround + 1, 106, 9);
  buildCrate(88, crateGround + 1, 107, 8);
  buildCrate(81, crateGround + 10, 107, 7);

  // 4. Campfire stone ring & glowing embers near clearing center (x=66, z=108)
  const fireGround = getBaseGroundY(66, 108);
  for (let a = 0; a < 16; a++) {
    const ang = (a / 16) * Math.PI * 2;
    const fx = Math.round(66 + Math.cos(ang) * 5.5);
    const fz = Math.round(108 + Math.sin(ang) * 5.5);
    fillBox(fx, fireGround, fz, fx + 1, fireGround + 2, fz + 1, BLOCKS.STONE);
  }
  fillBox(64, fireGround + 1, 106, 68, fireGround + 2, 110, BLOCKS.LANTERN);
  // Wooden log bench beside campfire (40cm tall = 8 voxels)
  fillBox(55, fireGround + 1, 114, 73, fireGround + 6, 119, BLOCKS.WOOD);

  // 5. Detailed Micro-Voxel Trees (3.1m - 4.1m tall!)
  const buildOakTree = (tx: number, tz: number, trunkHeight: number, canopyRadius: number) => {
    const baseY = getBaseGroundY(tx, tz);

    // Flared roots gripping terrain
    for (let r = 0; r < 4; r++) {
      const ang = (r / 4) * Math.PI * 2 + 0.35;
      for (let d = 1; d <= 6; d++) {
        const rx = Math.round(tx + Math.cos(ang) * d);
        const rz = Math.round(tz + Math.sin(ang) * d);
        const rh = Math.max(1, 5 - Math.floor(d * 0.7));
        fillBox(rx - 1, baseY - 1, rz - 1, rx + 1, baseY + rh, rz + 1, BLOCKS.WOOD);
      }
    }

    // Slightly tapering organic bark trunk (radius 3 -> 2 voxels = 30cm -> 20cm)
    for (let y = 0; y < trunkHeight; y++) {
      const swayX = Math.round(Math.sin(y * 0.08 + tx) * 1.2);
      const swayZ = Math.round(Math.cos(y * 0.07 + tz) * 1.2);
      const rad = y < trunkHeight * 0.35 ? 3 : 2;
      for (let dx = -rad; dx <= rad; dx++) {
        for (let dz = -rad; dz <= rad; dz++) {
          if (dx * dx + dz * dz <= rad * rad + 1) {
            setSafe(tx + swayX + dx, baseY + y, tz + swayZ + dz, BLOCKS.WOOD);
          }
        }
      }
    }

    // 4 Diagonal branches reaching into the canopy
    const topY = baseY + trunkHeight;
    const branchOffsets = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    const leafClusters: Array<[number, number, number, number]> = [
      [tx, topY + 6, tz, canopyRadius],
    ];
    for (let b = 0; b < branchOffsets.length; b++) {
      const [bx, bz] = branchOffsets[b];
      const startY = topY - 10 + (b % 2) * 4;
      for (let s = 1; s <= 10; s++) {
        const px = tx + bx * s;
        const py = startY + Math.round(s * 0.85);
        const pz = tz + bz * s;
        fillBox(px - 1, py, pz - 1, px + 1, py + 1, pz + 1, BLOCKS.WOOD);
      }
      leafClusters.push([
        tx + bx * 10,
        startY + 10,
        tz + bz * 10,
        Math.round(canopyRadius * 0.78),
      ]);
    }

    // Airy dappled micro-voxel leaf clusters
    for (const [cx, cy, cz, rad] of leafClusters) {
      const rSq = rad * rad;
      for (let dy = -Math.round(rad * 0.75); dy <= Math.round(rad * 0.85); dy++) {
        for (let dz = -rad; dz <= rad; dz++) {
          for (let dx = -rad; dx <= rad; dx++) {
            const distSq = dx * dx + dy * dy * 1.35 + dz * dz;
            if (distSq > rSq) continue;
            // Dappled outer shell so individual 5cm leaves catch sunlight!
            const edgeRatio = distSq / rSq;
            if (edgeRatio > 0.68 && hash3D(cx + dx, cy + dy, cz + dz) < 0.34) continue;
            const wx = cx + dx;
            const wy = cy + dy;
            const wz = cz + dz;
            if (wx >= 0 && wx < WORLD_X && wy >= 0 && wy < WORLD_Y && wz >= 0 && wz < WORLD_Z) {
              if (world.getVoxel(wx, wy, wz) === BLOCKS.AIR) {
                setSafe(wx, wy, wz, BLOCKS.LEAVES);
              }
            }
          }
        }
      }
    }
  };

  const buildPineTree = (tx: number, tz: number, totalHeight: number) => {
    const baseY = getBaseGroundY(tx, tz);
    // Straight tapered trunk
    for (let y = 0; y < totalHeight - 8; y++) {
      const rad = y < 12 ? 2 : 1;
      for (let dx = -rad; dx <= rad; dx++) {
        for (let dz = -rad; dz <= rad; dz++) {
          if (dx * dx + dz * dz <= rad * rad) {
            setSafe(tx + dx, baseY + y, tz + dz, BLOCKS.WOOD);
          }
        }
      }
    }
    // Tiered conical pine boughs
    for (let y = 16; y < totalHeight; y++) {
      const t = (y - 16) / (totalHeight - 16);
      const tierWave = ((totalHeight - y) % 9) / 9;
      const rad = Math.max(1, Math.round((1 - t) * 14 + tierWave * 3.5));
      for (let dz = -rad; dz <= rad; dz++) {
        for (let dx = -rad; dx <= rad; dx++) {
          const d = Math.sqrt(dx * dx + dz * dz);
          if (d > rad) continue;
          if (d > rad * 0.72 && hash3D(tx + dx, baseY + y, tz + dz) < 0.35) continue;
          const wx = tx + dx;
          const wy = baseY + y;
          const wz = tz + dz;
          if (wx >= 0 && wx < WORLD_X && wy >= 0 && wy < WORLD_Y && wz >= 0 && wz < WORLD_Z) {
            if (world.getVoxel(wx, wy, wz) === BLOCKS.AIR) {
              setSafe(wx, wy, wz, BLOCKS.LEAVES);
            }
          }
        }
      }
    }
  };

  // Place 5 scenic trees framing the clearing (reaching 3.2m - 4.1m tall!)
  buildOakTree(34, 42, 46, 15);   // Tall hero oak north-west of pond
  buildOakTree(122, 134, 42, 14); // South-east oak near crates
  buildOakTree(24, 124, 38, 13);  // South-west oak behind spawn
  buildPineTree(74, 30, 68);      // Tall alpine pine north-center
  buildPineTree(142, 26, 62);     // Tall pine behind cottage

  // 6. Mossy Boulders & Low Wooden Fence along North-West edge
  const buildBoulder = (bx: number, bz: number, rx: number, ry: number, rz: number) => {
    const by = getBaseGroundY(bx, bz);
    for (let dy = -1; dy <= ry; dy++) {
      for (let dz = -rz; dz <= rz; dz++) {
        for (let dx = -rx; dx <= rx; dx++) {
          const n = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) + (dz * dz) / (rz * rz);
          if (n <= 1.0 + (hash3D(bx + dx, by + dy, bz + dz) - 0.5) * 0.25) {
            setSafe(bx + dx, by + dy, bz + dz, dy >= ry - 1 && hash2D(bx + dx, bz + dz) > 0.55 ? BLOCKS.GRASS : BLOCKS.STONE);
          }
        }
      }
    }
  };
  buildBoulder(68, 56, 6, 5, 5);
  buildBoulder(22, 74, 7, 6, 6);
  buildBoulder(104, 126, 5, 4, 6);

  // Fence posts & rails along west path edge (0.95m tall = 19 voxels)
  for (let z = 104; z <= 140; z += 12) {
    const fy = getBaseGroundY(42, z);
    fillBox(41, fy + 1, z, 42, fy + 17, z + 1, BLOCKS.WOOD);
  }
  for (let z = 104; z <= 140; z++) {
    const fy = getBaseGroundY(42, z);
    setSafe(41, fy + 8, z, BLOCKS.WOOD);
    setSafe(41, fy + 14, z, BLOCKS.WOOD);
  }

  // 7. Starter Clearing Living Flora: floating pond lily pads, wildflowers, tall grass, and mushrooms
  const lilySpots: ReadonlyArray<readonly [number, number, number]> = [
    [35, 70, 3],
    [54, 72, 3],
    [38, 82, 2],
    [58, 80, 2],
  ];
  for (const [lx, lz, lrad] of lilySpots) {
    for (let dz = -lrad; dz <= lrad; dz++) {
      for (let dx = -lrad; dx <= lrad; dx++) {
        if (dx * dx + dz * dz <= lrad * lrad && !(dx === lrad && dz === 0)) {
          const wx = lx + dx;
          const wz = lz + dz;
          if (world.getVoxel(wx, waterY, wz) === BLOCKS.WATER && world.getVoxel(wx, waterY + 1, wz) === BLOCKS.AIR) {
            setSafe(wx, waterY + 1, wz, BLOCKS.LILY_PAD);
          }
        }
      }
    }
  }

  const flowerBlocks = [BLOCKS.FLOWER_RED, BLOCKS.FLOWER_YELLOW, BLOCKS.FLOWER_BLUE] as const;
  for (let z = 10; z < WORLD_Z - 10; z += 5) {
    for (let x = 10; x < WORLD_X - 10; x += 5) {
      // Keep footpath, cottage pad, and spawn zone clear
      if (x >= cotX0 - 10 && x <= cotX1 + 8 && z >= cotZ0 - 8 && z <= cotZ1 + 8) continue;
      if (Math.hypot(x - 54, z - 132) < 16) continue;
      const h = hash2D(x * 3 + 7, z * 5 + 11);
      if (h > 0.24) continue;
      const gy = getBaseGroundY(x, z);
      if (world.getVoxel(x, gy, z) !== BLOCKS.GRASS || world.getVoxel(x, gy + 1, z) !== BLOCKS.AIR) continue;
      if (h < 0.08) {
        const fId = flowerBlocks[Math.floor(hash2D(x, z) * flowerBlocks.length) % flowerBlocks.length];
        setSafe(x, gy + 1, z, BLOCKS.TALL_GRASS);
        setSafe(x, gy + 2, z, BLOCKS.TALL_GRASS);
        setSafe(x, gy + 3, z, fId);
      } else if (h < 0.20) {
        const bladeH = 2 + Math.floor(hash2D(x + 13, z + 19) * 3);
        for (let dy = 1; dy <= bladeH; dy++) {
          setSafe(x, gy + dy, z, BLOCKS.TALL_GRASS);
        }
      } else {
        setSafe(x, gy + 1, z, BLOCKS.MUSHROOM);
        setSafe(x, gy + 2, z, BLOCKS.MUSHROOM);
      }
    }
  }

  // Spawn standing on the sandy footpath looking straight at the cottage archway, campfire, pond & trees
  const spawnVoxelX = 54;
  const spawnVoxelZ = 132;
  let maxSpawnGroundY = 0;
  for (let dz = -6; dz <= 6; dz++) {
    for (let dx = -6; dx <= 6; dx++) {
      for (let y = WORLD_Y - 1; y >= 0; y--) {
        if (isVoxelSolidForPhysics(world.getVoxel(spawnVoxelX + dx, y, spawnVoxelZ + dz))) {
          if (y > maxSpawnGroundY) maxSpawnGroundY = y;
          break;
        }
      }
    }
  }

  return {
    spawnX: spawnVoxelX * VOXEL_SIZE,
    spawnY: (maxSpawnGroundY + 1) * VOXEL_SIZE + 0.02,
    spawnZ: spawnVoxelZ * VOXEL_SIZE,
    spawnYaw: -0.52,
    spawnPitch: 0.02,
    chunkKeys,
  };
}

// ============================================================================
// Infinite Streaming 5cm Micro-Voxel Store (LOD 0 + Starter Clearing + Edits)
// ============================================================================

export const CLEARING_Y_OFFSET_VOXELS = Math.round(CLEARING_BASE_HEIGHT_M / VOXEL_SIZE) - 14; // 14 -> rim aligns to 1.40m

export interface BuiltLod0ChunkMesh {
  geometry: BufferGeometry;
  originY: number;
  minRidgeY: number;
}

export class InfiniteMicroVoxelStore {
  readonly terrain: ProceduralTerrain;
  readonly edits = new Map<string, number>();
  private readonly chunkEditYBounds = new Map<string, { minVy: number; maxVy: number }>();
  private readonly clearingWorld: VoxelWorld | null;
  readonly clearingMeta: MicroVoxelWorldMeta | null;

  constructor(terrain: ProceduralTerrain) {
    this.terrain = terrain;
    if (terrain.includeStarterClearing) {
      this.clearingWorld = new VoxelWorld({
        chunkX: CHUNK_X,
        chunkY: CHUNK_Y,
        chunkZ: CHUNK_Z,
        maxChunks: GRID_CHUNKS * GRID_CHUNKS,
      });
      this.clearingMeta = populateMicroVoxelWorld(this.clearingWorld);
    } else {
      this.clearingWorld = null;
      this.clearingMeta = null;
    }
  }

  /** Returns the human-scale spawn position (starter clearing if enabled, else high scenic overlook). */
  getSpawnPoint(): { x: number; y: number; z: number; yaw: number; pitch: number } {
    if (this.clearingMeta) {
      return {
        x: this.clearingMeta.spawnX,
        y: this.clearingMeta.spawnY + CLEARING_Y_OFFSET_VOXELS * VOXEL_SIZE,
        z: this.clearingMeta.spawnZ,
        yaw: this.clearingMeta.spawnYaw,
        pitch: this.clearingMeta.spawnPitch,
      };
    }

    // Find a dry scenic overlook near origin for pure procedural seeds
    let bestX = 0;
    let bestZ = 0;
    let bestH = -Infinity;
    const sample: TerrainColumnSample = {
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
    for (let z = -32; z <= 32; z += 4) {
      for (let x = -32; x <= 32; x += 4) {
        this.terrain.sampleColumn(x, z, sample);
        if (!sample.hasWater && sample.surfaceHeightM > bestH && sample.surfaceHeightM < 22) {
          bestH = sample.surfaceHeightM;
          bestX = x;
          bestZ = z;
        }
      }
    }
    const spawnH = Number.isFinite(bestH) ? bestH : 4.0;
    return {
      x: bestX,
      y: Math.ceil(spawnH / VOXEL_SIZE) * VOXEL_SIZE + 0.15,
      z: bestZ,
      yaw: -0.52,
      pitch: -0.04,
    };
  }

  getVoxel(vx: number, vy: number, vz: number): number {
    if (this.edits.size > 0) {
      const edited = this.edits.get(`${vx},${vy},${vz}`);
      if (edited !== undefined) return edited;
    }

    if (
      this.clearingWorld !== null &&
      vx >= 0 &&
      vx < WORLD_X &&
      vz >= 0 &&
      vz < WORLD_Z
    ) {
      const localY = vy - CLEARING_Y_OFFSET_VOXELS;
      if (localY < 0) return BLOCKS.STONE;
      if (localY >= WORLD_Y) return BLOCKS.AIR;
      return this.clearingWorld.getVoxel(vx, localY, vz);
    }

    return this.terrain.sampleProceduralVoxel(vx, vy, vz, VOXEL_SIZE);
  }

  setVoxel(vx: number, vy: number, vz: number, blockId: number): void {
    this.edits.set(`${vx},${vy},${vz}`, blockId);
    const cx = Math.floor(vx / CHUNK_X);
    const cz = Math.floor(vz / CHUNK_Z);
    const recordBounds = (tcx: number, tcz: number) => {
      const key = `${tcx},${tcz}`;
      const bounds = this.chunkEditYBounds.get(key);
      if (bounds) {
        if (vy < bounds.minVy) bounds.minVy = vy;
        if (vy > bounds.maxVy) bounds.maxVy = vy;
      } else {
        this.chunkEditYBounds.set(key, { minVy: vy, maxVy: vy });
      }
    };
    recordBounds(cx, cz);

    // Expand Y-bounds on neighbor chunks when edits touch a chunk boundary so digging/C4 pits stay watertight
    const lx = ((vx % CHUNK_X) + CHUNK_X) % CHUNK_X;
    const lz = ((vz % CHUNK_Z) + CHUNK_Z) % CHUNK_Z;
    if (lx === 0) recordBounds(cx - 1, cz);
    else if (lx === CHUNK_X - 1) recordBounds(cx + 1, cz);
    if (lz === 0) recordBounds(cx, cz - 1);
    else if (lz === CHUNK_Z - 1) recordBounds(cx, cz + 1);
  }

  clearEdits(): void {
    this.edits.clear();
    this.chunkEditYBounds.clear();
  }

  /**
   * Meshes a single 32x32 (1.6m x 1.6m) LOD-0 5cm chunk at integer chunk coords `(cx, cz)`.
   * Pre-samples a 34x34 column heightfield for non-clearing chunks so meshing runs in ~1ms
   * with zero wasted empty-air scanning at any mountain elevation.
   */
  buildLod0ChunkGeometry(cx: number, cz: number): BuiltLod0ChunkMesh {
    const originX = cx * CHUNK_X;
    const originZ = cz * CHUNK_Z;
    const isClearingChunk =
      this.clearingWorld !== null &&
      cx >= 0 &&
      cx < GRID_CHUNKS &&
      cz >= 0 &&
      cz < GRID_CHUNKS;

    if (isClearingChunk) {
      const editBounds = this.chunkEditYBounds.get(`${cx},${cz}`);
      const minVy = Math.min(CLEARING_Y_OFFSET_VOXELS, editBounds ? editBounds.minVy - 1 : CLEARING_Y_OFFSET_VOXELS);
      const maxVy = Math.max(
        CLEARING_Y_OFFSET_VOXELS + WORLD_Y - 1,
        editBounds ? editBounds.maxVy + 1 : CLEARING_Y_OFFSET_VOXELS + WORLD_Y - 1
      );
      const sizeY = maxVy - minVy + 1;
      const geo = buildVoxelChunkGeometry({
        getVoxel: (wx, wy, wz) => this.getVoxel(wx, wy, wz),
        originX,
        originY: minVy,
        originZ,
        sizeX: CHUNK_X,
        sizeY,
        sizeZ: CHUNK_Z,
        voxelSize: VOXEL_SIZE,
        lodLevel: 0,
        palette: MICRO_VOXEL_PALETTE,
        bakeAO: true,
        encodeColorInVertices: true,
      });
      return {
        geometry: geo,
        originY: minVy * VOXEL_SIZE,
        minRidgeY: CLEARING_BASE_HEIGHT_M - 0.4,
      };
    }

    // Fast column-cached heightfield sampler for infinite procedural 5cm chunks
    const stride = CHUNK_X + 2;
    const surfVyArr = new Int32Array(stride * stride);
    const waterVyArr = new Int32Array(stride * stride);
    const hasWaterArr = new Uint8Array(stride * stride);
    const surfMatArr = new Uint8Array(stride * stride);
    const subMatArr = new Uint8Array(stride * stride);
    const deepMatArr = new Uint8Array(stride * stride);

    const col: TerrainColumnSample = {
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

    let minVy = Infinity;
    let maxVy = -Infinity;
    let minSurfaceM = Infinity;

    for (let lz = -1; lz <= CHUNK_Z; lz++) {
      const wz = (originZ + lz + 0.5) * VOXEL_SIZE;
      for (let lx = -1; lx <= CHUNK_X; lx++) {
        const wx = (originX + lx + 0.5) * VOXEL_SIZE;
        this.terrain.sampleColumn(wx, wz, col);
        const idx = (lz + 1) * stride + (lx + 1);
        const sVy = Math.floor(col.surfaceHeightM / VOXEL_SIZE);
        const wVy = Math.floor(col.waterHeightM / VOXEL_SIZE);
        surfVyArr[idx] = sVy;
        waterVyArr[idx] = wVy;
        hasWaterArr[idx] = col.hasWater ? 1 : 0;
        surfMatArr[idx] = col.surfaceBlock;
        subMatArr[idx] = col.subsurfaceBlock;
        deepMatArr[idx] = col.deepBlock;

        const topVy = col.hasWater ? Math.max(sVy, wVy) : sVy;
        if (sVy < minVy) minVy = sVy;
        if (topVy > maxVy) maxVy = topVy;
        if (col.surfaceHeightM < minSurfaceM) minSurfaceM = col.surfaceHeightM;
      }
    }

    const chunkMinXM = originX * VOXEL_SIZE;
    const chunkMaxXM = (originX + CHUNK_X) * VOXEL_SIZE;
    const chunkMinZM = originZ * VOXEL_SIZE;
    const chunkMaxZM = (originZ + CHUNK_Z) * VOXEL_SIZE;

    // Query deterministic world-space landmarks, 5-species trees, and ground props overlapping this 5cm LOD-0 chunk
    const overlappingLandmarks: WorldLandmarkDescriptor[] = [];
    this.terrain.forEachLandmarkInBounds(
      chunkMinXM,
      chunkMinZM,
      chunkMaxXM,
      chunkMaxZM,
      (lm) => {
        const reach = lm.halfSizeM + 0.25;
        if (
          lm.worldX + reach < chunkMinXM ||
          lm.worldX - reach > chunkMaxXM ||
          lm.worldZ + reach < chunkMinZM ||
          lm.worldZ - reach > chunkMaxZM
        ) {
          return;
        }
        overlappingLandmarks.push(lm);
        const lowVy = Math.floor((lm.groundY - 1.2) / VOXEL_SIZE);
        const topVy = Math.ceil((lm.groundY + lm.heightM + 0.25) / VOXEL_SIZE);
        if (lowVy < minVy) minVy = lowVy;
        if (topVy > maxVy) maxVy = topVy;
      },
      4.5
    );

    const overlappingTrees: WorldTreeDescriptor[] = [];
    this.terrain.forEachTreeInBounds(
      chunkMinXM,
      chunkMinZM,
      chunkMaxXM,
      chunkMaxZM,
      (tree) => {
        const reach = tree.canopyRadiusM + Math.hypot(tree.leanX, tree.leanZ) + 0.45;
        if (
          tree.worldX + reach < chunkMinXM ||
          tree.worldX - reach > chunkMaxXM ||
          tree.worldZ + reach < chunkMinZM ||
          tree.worldZ - reach > chunkMaxZM
        ) {
          return;
        }
        overlappingTrees.push(tree);
        const lowVy = Math.floor((tree.groundY - 0.25) / VOXEL_SIZE);
        const topVy = Math.ceil((tree.groundY + tree.heightM + 0.15) / VOXEL_SIZE);
        if (lowVy < minVy) minVy = lowVy;
        if (topVy > maxVy) maxVy = topVy;
      },
      4.5
    );

    const overlappingProps: WorldPropDescriptor[] = [];
    this.terrain.forEachPropInBounds(
      chunkMinXM,
      chunkMinZM,
      chunkMaxXM,
      chunkMaxZM,
      (prop) => {
        const reach = (prop.kind === 'cactus' ? 0.46 : prop.radiusM) + 0.25;
        if (
          prop.worldX + reach < chunkMinXM ||
          prop.worldX - reach > chunkMaxXM ||
          prop.worldZ + reach < chunkMinZM ||
          prop.worldZ - reach > chunkMaxZM
        ) {
          return;
        }
        overlappingProps.push(prop);
        const topVy = Math.ceil((prop.groundY + prop.heightM + 0.15) / VOXEL_SIZE);
        if (topVy > maxVy) maxVy = topVy;
      },
      1.8
    );

    const editBounds = this.chunkEditYBounds.get(`${cx},${cz}`);
    if (editBounds) {
      if (editBounds.minVy - 2 < minVy) minVy = editBounds.minVy - 2;
      if (editBounds.maxVy + 2 > maxVy) maxVy = editBounds.maxVy + 2;
    }

    const bandMinVy = minVy - 3;
    const bandSizeY = Math.max(8, maxVy - bandMinVy + 3);
    const padX = CHUNK_X + 2;
    const padZ = CHUNK_Z + 2;
    const padY = bandSizeY + 2;
    const strideZ = padX;
    const strideY = padX * padZ;
    const totalPad = padX * padY * padZ;
    if (_lod0PaddedScratch.length < totalPad) {
      _lod0PaddedScratch = new Uint8Array(Math.max(totalPad, _lod0PaddedScratch.length * 2));
    }
    const padded = _lod0PaddedScratch;
    padded.fill(BLOCKS.AIR, 0, totalPad);

    const hasClearing = this.clearingWorld !== null;
    const clearingWorld = this.clearingWorld;

    // 1. Pack terrain columns (and 1-voxel clearing border if adjacent to the starter clearing)
    for (let lz = -1; lz <= CHUNK_Z; lz++) {
      const wz = originZ + lz;
      const zOff = (lz + 1) * strideZ;
      for (let lx = -1; lx <= CHUNK_X; lx++) {
        const wx = originX + lx;
        const xOff = zOff + (lx + 1);

        if (hasClearing && wx >= 0 && wx < WORLD_X && wz >= 0 && wz < WORLD_Z) {
          for (let ly = -1; ly <= bandSizeY; ly++) {
            const wy = bandMinVy + ly;
            const localY = wy - CLEARING_Y_OFFSET_VOXELS;
            const id =
              localY < 0
                ? BLOCKS.STONE
                : localY >= WORLD_Y
                  ? BLOCKS.AIR
                  : clearingWorld!.getVoxel(wx, localY, wz);
            if (id !== BLOCKS.AIR) {
              padded[(ly + 1) * strideY + xOff] = id;
            }
          }
          continue;
        }

        const cIdx = (lz + 1) * stride + (lx + 1);
        const sVy = surfVyArr[cIdx];
        const wVy = waterVyArr[cIdx];
        const hasWater = hasWaterArr[cIdx] === 1;
        const sMat = surfMatArr[cIdx];
        const subMat = subMatArr[cIdx];
        const dMat = deepMatArr[cIdx];

        const maxSolidLy = Math.min(bandSizeY, sVy - bandMinVy);
        for (let ly = -1; ly <= maxSolidLy; ly++) {
          const wy = bandMinVy + ly;
          const id = wy === sVy ? sMat : wy >= sVy - 5 ? subMat : dMat;
          padded[(ly + 1) * strideY + xOff] = id;
        }
        if (hasWater) {
          const waterStartLy = Math.max(-1, sVy - bandMinVy + 1);
          const waterEndLy = Math.min(bandSizeY, wVy - bandMinVy);
          for (let ly = waterStartLy; ly <= waterEndLy; ly++) {
            padded[(ly + 1) * strideY + xOff] = BLOCKS.WATER;
          }
        }
      }
    }

    // 2a. Stamp ancient mossy ruins & stepped jungle temples (exact parity with sampleProceduralVoxel)
    for (let l = 0; l < overlappingLandmarks.length; l++) {
      const lm = overlappingLandmarks[l];
      const reach = lm.halfSizeM + 0.15;
      const minLx = Math.max(-1, Math.floor((lm.worldX - reach) / VOXEL_SIZE) - originX - 1);
      const maxLx = Math.min(CHUNK_X, Math.ceil((lm.worldX + reach) / VOXEL_SIZE) - originX + 1);
      const minLz = Math.max(-1, Math.floor((lm.worldZ - reach) / VOXEL_SIZE) - originZ - 1);
      const maxLz = Math.min(CHUNK_Z, Math.ceil((lm.worldZ + reach) / VOXEL_SIZE) - originZ + 1);
      const minLy = Math.max(-1, Math.floor((lm.groundY - 1.2) / VOXEL_SIZE) - bandMinVy);
      const maxLy = Math.min(bandSizeY, Math.ceil((lm.groundY + lm.heightM + 0.25) / VOXEL_SIZE) - bandMinVy);

      for (let ly = minLy; ly <= maxLy; ly++) {
        const wyM = (bandMinVy + ly + 0.5) * VOXEL_SIZE;
        const yOff = (ly + 1) * strideY;
        for (let lz = minLz; lz <= maxLz; lz++) {
          const wzM = (originZ + lz + 0.5) * VOXEL_SIZE;
          const yzOff = yOff + (lz + 1) * strideZ;
          for (let lx = minLx; lx <= maxLx; lx++) {
            const pIdx = yzOff + (lx + 1);
            if (padded[pIdx] !== BLOCKS.AIR) continue;
            const wxM = (originX + lx + 0.5) * VOXEL_SIZE;
            const mat = sampleLandmarkVoxel(lm, wxM, wyM, wzM);
            if (mat !== BLOCKS.AIR) padded[pIdx] = mat;
          }
        }
      }
    }

    // 2b. Stamp deterministic 5-species trees & hanging vines (with tight per-layer horizontal bounds)
    for (let t = 0; t < overlappingTrees.length; t++) {
      const tree = overlappingTrees[t];
      const fullReach = tree.canopyRadiusM + Math.hypot(tree.leanX, tree.leanZ) + 0.35;
      const baseMinLx = Math.max(-1, Math.floor((tree.worldX - fullReach) / VOXEL_SIZE) - originX - 1);
      const baseMaxLx = Math.min(CHUNK_X, Math.ceil((tree.worldX + fullReach) / VOXEL_SIZE) - originX + 1);
      const baseMinLz = Math.max(-1, Math.floor((tree.worldZ - fullReach) / VOXEL_SIZE) - originZ - 1);
      const baseMaxLz = Math.min(CHUNK_Z, Math.ceil((tree.worldZ + fullReach) / VOXEL_SIZE) - originZ + 1);
      const minLy = Math.max(-1, Math.floor((tree.groundY - 0.25) / VOXEL_SIZE) - bandMinVy);
      const maxLy = Math.min(bandSizeY, Math.ceil((tree.groundY + tree.heightM + 0.15) / VOXEL_SIZE) - bandMinVy);

      const cStart =
        tree.type === 'pine'
          ? tree.heightM * 0.26 - 0.15
          : tree.type === 'birch'
            ? tree.heightM * 0.48 - 0.15
            : tree.heightM * 0.42 - 0.15;

      for (let ly = minLy; ly <= maxLy; ly++) {
        const wyM = (bandMinVy + ly + 0.5) * VOXEL_SIZE;
        const relY = wyM - tree.groundY;

        let minLx = baseMinLx;
        let maxLx = baseMaxLx;
        let minLz = baseMinLz;
        let maxLz = baseMaxLz;

        if (tree.type === 'palm') {
          if (relY < tree.heightM * 0.88 - 0.82) {
            const pWy = (Math.floor(wyM / 0.10) + 0.5) * 0.10;
            const tH = Math.max(0, Math.min(1, (pWy - tree.groundY) / tree.heightM));
            const curve = tH * tH;
            const cxM = tree.worldX + tree.leanX * curve;
            const czM = tree.worldZ + tree.leanZ * curve;
            const rT = tree.trunkRadiusM * 1.2 + 0.08;
            minLx = Math.max(baseMinLx, Math.floor((cxM - rT) / VOXEL_SIZE) - originX);
            maxLx = Math.min(baseMaxLx, Math.ceil((cxM + rT) / VOXEL_SIZE) - originX);
            minLz = Math.max(baseMinLz, Math.floor((czM - rT) / VOXEL_SIZE) - originZ);
            maxLz = Math.min(baseMaxLz, Math.ceil((czM + rT) / VOXEL_SIZE) - originZ);
          }
        } else if (tree.type === 'jungle') {
          if (relY < 0.75) {
            const rRoot = tree.trunkRadiusM + 0.55;
            minLx = Math.max(baseMinLx, Math.floor((tree.worldX - rRoot) / VOXEL_SIZE) - originX);
            maxLx = Math.min(baseMaxLx, Math.ceil((tree.worldX + rRoot) / VOXEL_SIZE) - originX);
            minLz = Math.max(baseMinLz, Math.floor((tree.worldZ - rRoot) / VOXEL_SIZE) - originZ);
            maxLz = Math.min(baseMaxLz, Math.ceil((tree.worldZ + rRoot) / VOXEL_SIZE) - originZ);
          }
        } else if (relY < cStart) {
          const rTrunk = tree.trunkRadiusM + 0.08;
          minLx = Math.max(baseMinLx, Math.floor((tree.worldX - rTrunk) / VOXEL_SIZE) - originX);
          maxLx = Math.min(baseMaxLx, Math.ceil((tree.worldX + rTrunk) / VOXEL_SIZE) - originX);
          minLz = Math.max(baseMinLz, Math.floor((tree.worldZ - rTrunk) / VOXEL_SIZE) - originZ);
          maxLz = Math.min(baseMaxLz, Math.ceil((tree.worldZ + rTrunk) / VOXEL_SIZE) - originZ);
        }

        if (minLx > maxLx || minLz > maxLz) continue;

        const yOff = (ly + 1) * strideY;
        for (let lz = minLz; lz <= maxLz; lz++) {
          const wzM = (originZ + lz + 0.5) * VOXEL_SIZE;
          const yzOff = yOff + (lz + 1) * strideZ;
          for (let lx = minLx; lx <= maxLx; lx++) {
            const pIdx = yzOff + (lx + 1);
            if (padded[pIdx] !== BLOCKS.AIR) continue;
            const wxM = (originX + lx + 0.5) * VOXEL_SIZE;
            const mat = sampleTreeVoxel(tree, wxM, wyM, wzM);
            if (mat !== BLOCKS.AIR) padded[pIdx] = mat;
          }
        }
      }
    }

    // 2c. Stamp ground flora & micro-props (bushes, boulders, fallen logs, cacti, reeds, lily pads, flowers, mushrooms)
    for (let p = 0; p < overlappingProps.length; p++) {
      const prop = overlappingProps[p];
      const reach = (prop.kind === 'cactus' ? 0.46 : prop.radiusM) + 0.20;
      const minLx = Math.max(-1, Math.floor((prop.worldX - reach) / VOXEL_SIZE) - originX - 1);
      const maxLx = Math.min(CHUNK_X, Math.ceil((prop.worldX + reach) / VOXEL_SIZE) - originX + 1);
      const minLz = Math.max(-1, Math.floor((prop.worldZ - reach) / VOXEL_SIZE) - originZ - 1);
      const maxLz = Math.min(CHUNK_Z, Math.ceil((prop.worldZ + reach) / VOXEL_SIZE) - originZ + 1);
      const minLy = Math.max(-1, Math.floor((prop.groundY - 0.15) / VOXEL_SIZE) - bandMinVy);
      const maxLy = Math.min(bandSizeY, Math.ceil((prop.groundY + prop.heightM + 0.15) / VOXEL_SIZE) - bandMinVy);

      for (let ly = minLy; ly <= maxLy; ly++) {
        const wyM = (bandMinVy + ly + 0.5) * VOXEL_SIZE;
        const yOff = (ly + 1) * strideY;
        for (let lz = minLz; lz <= maxLz; lz++) {
          const wzM = (originZ + lz + 0.5) * VOXEL_SIZE;
          const yzOff = yOff + (lz + 1) * strideZ;
          for (let lx = minLx; lx <= maxLx; lx++) {
            const pIdx = yzOff + (lx + 1);
            if (padded[pIdx] !== BLOCKS.AIR) continue;
            const wxM = (originX + lx + 0.5) * VOXEL_SIZE;
            const mat = samplePropVoxel(prop, wxM, wyM, wzM);
            if (mat !== BLOCKS.AIR) padded[pIdx] = mat;
          }
        }
      }
    }

    // 3. Apply player voxel edits inside this padded chunk region
    if (this.edits.size > 0) {
      const minWx = originX - 1;
      const maxWx = originX + CHUNK_X;
      const minWy = bandMinVy - 1;
      const maxWy = bandMinVy + bandSizeY;
      const minWz = originZ - 1;
      const maxWz = originZ + CHUNK_Z;
      for (const [k, blockId] of this.edits) {
        const c1 = k.indexOf(',');
        const c2 = k.indexOf(',', c1 + 1);
        const wx = Number(k.slice(0, c1));
        if (wx < minWx || wx > maxWx) continue;
        const wy = Number(k.slice(c1 + 1, c2));
        if (wy < minWy || wy > maxWy) continue;
        const wz = Number(k.slice(c2 + 1));
        if (wz < minWz || wz > maxWz) continue;
        const lx = wx - originX;
        const ly = wy - bandMinVy;
        const lz = wz - originZ;
        padded[(ly + 1) * strideY + (lz + 1) * strideZ + (lx + 1)] = blockId;
      }
    }

    const geo = buildVoxelChunkGeometry({
      paddedVoxels: padded,
      originX,
      originY: bandMinVy,
      originZ,
      sizeX: CHUNK_X,
      sizeY: bandSizeY,
      sizeZ: CHUNK_Z,
      voxelSize: VOXEL_SIZE,
      lodLevel: 0,
      palette: MICRO_VOXEL_PALETTE,
      bakeAO: true,
      encodeColorInVertices: true,
    });

    return {
      geometry: geo,
      originY: bandMinVy * VOXEL_SIZE,
      minRidgeY: Number.isFinite(minSurfaceM) ? minSurfaceM : 0,
    };
  }
}

let _lod0PaddedScratch = new Uint8Array(34 * 34 * 160);

// ============================================================================
// Grounded First-Person Player Controller (5cm Voxel Physics + Explorer Flight)
// ============================================================================

export interface PlayerInputState {
  forward: number; // -1..1
  right: number;   // -1..1
  jump: boolean;
  sprint: boolean;
  descend?: boolean;
}

export interface PlayerWorldBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export class MicroVoxelPlayer {
  readonly position = new Vector3(); // Feet position in meters
  readonly velocity = new Vector3();
  yaw = 0;
  pitch = 0;
  grounded = false;
  flying = false;
  walkBobPhase = 0;
  visualStepOffset = 0;
  worldBounds: PlayerWorldBounds | null = null;

  // Human proportions (in meters)
  readonly radius = 0.24;        // ~4.8 micro-voxels radius
  readonly height = 1.65;        // 33 micro-voxels tall
  readonly eyeHeight = 1.50;     // 30 micro-voxels eye height
  readonly maxStepHeight = 0.30; // 6 micro-voxels auto step-up (climbs 15cm stairs smoothly!)
  readonly walkSpeed = 2.8;
  readonly sprintSpeed = 5.4;
  readonly flySpeed = 20.0;
  readonly flySprintSpeed = 58.0;
  readonly jumpSpeed = 6.8;
  readonly gravity = -20.0;

  reset(x: number, y: number, z: number, yaw = 0, pitch = 0): void {
    this.position.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = pitch;
    this.grounded = false;
    this.walkBobPhase = 0;
    this.visualStepOffset = 0;
  }

  /** Tests whether an AABB at feet `(x, y, z)` intersects any solid 5cm voxel. */
  collidesAt(
    x: number,
    y: number,
    z: number,
    getVoxel: (wx: number, wy: number, wz: number) => number
  ): boolean {
    const eps = 0.002;
    const minVx = Math.floor((x - this.radius + eps) / VOXEL_SIZE);
    const maxVx = Math.floor((x + this.radius - eps) / VOXEL_SIZE);
    const minVy = Math.floor((y + eps) / VOXEL_SIZE);
    const maxVy = Math.floor((y + this.height - eps) / VOXEL_SIZE);
    const minVz = Math.floor((z - this.radius + eps) / VOXEL_SIZE);
    const maxVz = Math.floor((z + this.radius - eps) / VOXEL_SIZE);

    // Outer loops on (vz, vx) and inner loop on vy so consecutive calls hit the same (vx, vz) column cache
    for (let vz = minVz; vz <= maxVz; vz++) {
      for (let vx = minVx; vx <= maxVx; vx++) {
        for (let vy = minVy; vy <= maxVy; vy++) {
          if (isVoxelSolidForPhysics(getVoxel(vx, vy, vz))) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /** Returns true if a specific voxel coordinate `(vx, vy, vz)` overlaps the player's body AABB. */
  overlapsVoxel(vx: number, vy: number, vz: number): boolean {
    const boxMinX = vx * VOXEL_SIZE;
    const boxMaxX = boxMinX + VOXEL_SIZE;
    const boxMinY = vy * VOXEL_SIZE;
    const boxMaxY = boxMinY + VOXEL_SIZE;
    const boxMinZ = vz * VOXEL_SIZE;
    const boxMaxZ = boxMinZ + VOXEL_SIZE;

    const pMinX = this.position.x - this.radius;
    const pMaxX = this.position.x + this.radius;
    const pMinY = this.position.y;
    const pMaxY = this.position.y + this.height;
    const pMinZ = this.position.z - this.radius;
    const pMaxZ = this.position.z + this.radius;

    return (
      pMinX < boxMaxX &&
      pMaxX > boxMinX &&
      pMinY < boxMaxY &&
      pMaxY > boxMinY &&
      pMinZ < boxMaxZ &&
      pMaxZ > boxMinZ
    );
  }

  step(
    dt: number,
    input: PlayerInputState,
    getVoxel: (wx: number, wy: number, wz: number) => number
  ): void {
    const clampedDt = Math.min(0.05, Math.max(0, dt));
    if (clampedDt === 0) return;

    const fwdX = -Math.sin(this.yaw);
    const fwdZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);

    // Optional Explorer Flight mode (F key) for soaring across the 1.1km procedural LOD vista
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
      this.position.y = Math.max(-12, Math.min(180, this.position.y + this.velocity.y * clampedDt));
      this.position.z += this.velocity.z * clampedDt;
      this.grounded = false;
      this.visualStepOffset *= Math.exp(-18 * clampedDt);
      this.walkBobPhase *= Math.exp(-8 * clampedDt);
      return;
    }

    let moveX = fwdX * input.forward + rightX * input.right;
    let moveZ = fwdZ * input.forward + rightZ * input.right;
    const moveLen = Math.hypot(moveX, moveZ);
    const targetSpeed = input.sprint ? this.sprintSpeed : this.walkSpeed;
    if (moveLen > 1e-4) {
      moveX = (moveX / moveLen) * targetSpeed;
      moveZ = (moveZ / moveLen) * targetSpeed;
    } else {
      moveX = 0;
      moveZ = 0;
    }

    // Crisp acceleration on ground, gentler control in midair
    const accel = this.grounded ? 18 : 6;
    const blend = Math.min(1, accel * clampedDt);
    this.velocity.x += (moveX - this.velocity.x) * blend;
    this.velocity.z += (moveZ - this.velocity.z) * blend;

    if (input.jump && this.grounded) {
      this.velocity.y = this.jumpSpeed;
      this.grounded = false;
    }

    this.velocity.y += this.gravity * clampedDt;
    if (this.velocity.y < -28) this.velocity.y = -28;

    // Horizontal move with micro-step auto-climbing (infinite unless worldBounds set)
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

      // Attempt smooth step-up (1..6 micro-voxels = 5cm..30cm) when grounded
      if (this.grounded) {
        const maxSteps = Math.round(this.maxStepHeight / VOXEL_SIZE);
        for (let s = 1; s <= maxSteps; s++) {
          const stepUpY = this.position.y + s * VOXEL_SIZE;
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

    // Vertical move in safe sub-steps (<= 1 voxel per substep so high speeds never tunnel!)
    const dyTotal = this.velocity.y * clampedDt;
    const subSteps = Math.max(1, Math.ceil(Math.abs(dyTotal) / (VOXEL_SIZE * 0.75)));
    const dy = dyTotal / subSteps;
    this.grounded = false;

    for (let i = 0; i < subSteps; i++) {
      const nextY = this.position.y + dy;
      if (!this.collidesAt(this.position.x, nextY, this.position.z, getVoxel)) {
        this.position.y = nextY;
      } else {
        if (dy < 0) {
          // Snap cleanly onto top of supporting 5cm voxel
          const footVoxelY = Math.floor((nextY + 0.002) / VOXEL_SIZE);
          this.position.y = (footVoxelY + 1) * VOXEL_SIZE;
          this.grounded = true;
        }
        this.velocity.y = 0;
        break;
      }
    }

    // Deep abyss safety clamp (allows underwater valleys down to -18m)
    if (this.position.y < -18) {
      this.position.y = -18;
      this.velocity.y = 0;
      this.grounded = true;
    }

    // Smoothly decay visual step-up offset & advance walk head-bob
    this.visualStepOffset *= Math.exp(-18 * clampedDt);
    if (Math.abs(this.visualStepOffset) < 0.0005) this.visualStepOffset = 0;

    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (this.grounded && horizSpeed > 0.25) {
      this.walkBobPhase += clampedDt * horizSpeed * 3.4;
    } else {
      this.walkBobPhase *= Math.exp(-8 * clampedDt);
    }
  }

  getEyePosition(out: Vector3): Vector3 {
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const bobAmp = this.grounded && !this.flying ? Math.min(1, horizSpeed / this.walkSpeed) * 0.022 : 0;
    const bobY = Math.sin(this.walkBobPhase) * bobAmp;
    return out.set(
      this.position.x,
      this.position.y + this.eyeHeight + this.visualStepOffset + bobY,
      this.position.z
    );
  }
}

// ============================================================================
// Single-Draw-Call Procedural Atmospheric Skybox Dome (Sun + Clouds + Haze)
// ============================================================================

const SKY_VERTEX_SHADER = `
varying vec3 vWorldDir;
void main() {
  vWorldDir = normalize(position);
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPos;
}
`;

const SKY_FRAGMENT_SHADER = `
precision mediump float;
uniform vec3 uSunDir;
uniform vec3 uZenithColor;
uniform vec3 uHorizonColor;
uniform vec3 uGroundColor;
uniform float uTime;
varying vec3 vWorldDir;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float cloudFbm(vec2 p) {
  float v = 0.0;
  v += 0.55 * valueNoise(p);
  v += 0.30 * valueNoise(p * 2.05 + vec2(1.7, 3.1));
  v += 0.15 * valueNoise(p * 4.15 + vec2(5.2, 1.3));
  return v;
}

void main() {
  vec3 dir = normalize(vWorldDir);
  float h = dir.y;

  // Sky gradient (horizon -> zenith) and subtle ground bounce below horizon
  float upT = pow(clamp(h, 0.0, 1.0), 0.58);
  vec3 sky = mix(uHorizonColor, uZenithColor, upT);
  if (h < 0.0) {
    sky = mix(uHorizonColor, uGroundColor, clamp(-h * 3.5, 0.0, 1.0));
  }

  // Sun disc + Mie atmospheric scatter halo
  vec3 sunD = normalize(uSunDir);
  float sunCos = max(dot(dir, sunD), 0.0);
  float halo = pow(sunCos, 10.0) * 0.38 + pow(sunCos, 64.0) * 0.45;
  float disc = smoothstep(0.9985, 0.9994, sunCos);
  sky += vec3(1.0, 0.91, 0.72) * halo + vec3(1.0, 0.98, 0.90) * disc * 1.4;

  // Delicate high-altitude cirrus wisps far above the 3D volumetric cumulus deck
  if (h > 0.06) {
    vec2 cirrusUv = dir.xz / (h + 0.28) * 1.15 + vec2(uTime * 0.005, uTime * 0.002);
    float streak = cloudFbm(vec2(cirrusUv.x * 0.75, cirrusUv.y * 2.4));
    float cirrusMask = smoothstep(0.64, 0.88, streak) * smoothstep(0.06, 0.34, h) * (1.0 - smoothstep(0.75, 1.0, h));
    vec3 cirrusCol = mix(uHorizonColor * 1.08, vec3(1.0, 0.96, 0.90), pow(sunCos, 2.0) * 0.55 + 0.35);
    sky = mix(sky, cirrusCol, cirrusMask * 0.22);
  }

  gl_FragColor = vec4(sky, 1.0);
}
`;

export type SkyPresetId = 'day' | 'sunset' | 'twilight';

export interface SkyPresetSpec {
  id: SkyPresetId;
  label: string;
  sunDir: [number, number, number];
  zenithHex: number;
  horizonHex: number;
  groundHex: number;
  sunTintHex: number;
  shadowTintHex: number;
  rimHex: number;
  hemiSkyHex: number;
  hemiGroundHex: number;
  hemiIntensity: number;
  sunIntensity: number;
}

export const SKY_PRESETS: ReadonlyArray<SkyPresetSpec> = [
  {
    id: 'day',
    label: 'Daylight',
    sunDir: [0.55, 0.72, 0.42],
    zenithHex: 0x1f5ca8,
    horizonHex: 0xc7e2f8,
    groundHex: 0x4a5b6a,
    sunTintHex: 0xfff5e4,
    shadowTintHex: 0x7b98b8,
    rimHex: 0xdbeafe,
    hemiSkyHex: 0xbcdbff,
    hemiGroundHex: 0x3b4a3e,
    hemiIntensity: 0.95,
    sunIntensity: 1.4,
  },
  {
    id: 'sunset',
    label: 'Golden Sunset',
    sunDir: [0.88, 0.24, -0.41],
    zenithHex: 0x2a3166,
    horizonHex: 0xf4a26b,
    groundHex: 0x382834,
    sunTintHex: 0xffc68a,
    shadowTintHex: 0x5c4f78,
    rimHex: 0xfdba74,
    hemiSkyHex: 0xffb38a,
    hemiGroundHex: 0x2d2433,
    hemiIntensity: 0.85,
    sunIntensity: 1.45,
  },
  {
    id: 'twilight',
    label: 'Twilight',
    sunDir: [-0.45, 0.16, -0.88],
    zenithHex: 0x090f24,
    horizonHex: 0x1e2e52,
    groundHex: 0x0d1321,
    sunTintHex: 0x8fb5e8,
    shadowTintHex: 0x263554,
    rimHex: 0x60a5fa,
    hemiSkyHex: 0x436094,
    hemiGroundHex: 0x111827,
    hemiIntensity: 0.6,
    sunIntensity: 0.72,
  },
];

export interface SkyDomeHandle {
  mesh: Mesh;
  material: ShaderMaterial;
  geometry: SphereGeometry;
  applyPreset: (preset: SkyPresetSpec) => void;
  update: (cameraPos: Vector3, elapsedSeconds: number) => void;
  dispose: () => void;
}

export function createSkyDome(sunDir: Vector3, radius = 1280): SkyDomeHandle {
  const geometry = new SphereGeometry(radius, 24, 16);
  const material = new ShaderMaterial({
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    side: BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uZenithColor: { value: new Color(0x1f5ca8) },
      uHorizonColor: { value: new Color(0xc7e2f8) },
      uGroundColor: { value: new Color(0x4a5b6a) },
      uTime: { value: 0 },
    },
  });

  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;

  return {
    mesh,
    material,
    geometry,
    applyPreset(preset: SkyPresetSpec): void {
      (material.uniforms.uSunDir.value as Vector3)
        .set(preset.sunDir[0], preset.sunDir[1], preset.sunDir[2])
        .normalize();
      (material.uniforms.uZenithColor.value as Color).setHex(preset.zenithHex);
      (material.uniforms.uHorizonColor.value as Color).setHex(preset.horizonHex);
      (material.uniforms.uGroundColor.value as Color).setHex(preset.groundHex);
    },
    update(cameraPos: Vector3, elapsedSeconds: number): void {
      mesh.position.copy(cameraPos);
      mesh.updateMatrixWorld(true);
      material.uniforms.uTime.value = elapsedSeconds;
    },
    dispose(): void {
      geometry.dispose();
      material.dispose();
    },
  };
}
