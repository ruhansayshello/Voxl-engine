/**
 * Teardown-style 3D Structural Integrity & Disconnected Island Solver for @voxl.
 * Runs a bounded 6-connected flood fill around a cut or blast zone to detect floating
 * voxel clusters that are no longer anchored to the ground or search boundary, returning
 * detached voxel lists ready to clear and spawn as dynamic falling debris/rigid bodies.
 */

export interface DetachedVoxel {
  x: number;
  y: number;
  z: number;
  blockId: number;
}

export interface DetachedVoxelIsland {
  voxels: DetachedVoxel[];
  centerX: number;
  centerY: number;
  centerZ: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface StructuralIntegrityOptions {
  /** Seed coordinates adjacent to broken/blasted voxels to test for support. */
  seeds: ReadonlyArray<{ x: number; y: number; z: number }>;
  /** World voxel reader returning 0 for air. */
  getVoxel: (x: number, y: number, z: number) => number;
  /** Solid support predicate (defaults to id !== 0). */
  isSolid?: (blockId: number) => boolean;
  /**
   * Anchor predicate: returns true if voxel `(x, y, z)` is structurally rooted to terrain/bedrock.
   * Any connected component touching an anchored voxel OR reaching the search radius limit stays intact.
   */
  isAnchored: (x: number, y: number, z: number, blockId: number) => boolean;
  /** Max voxels to explore per component before treating it as large/anchored (default 384). */
  maxIslandVoxels?: number;
  /** Max Manhattan/Chebyshev search box radius around each seed (default 14). */
  maxSearchRadius?: number;
}

const NB_X = [1, -1, 0, 0, 0, 0];
const NB_Y = [0, 0, 1, -1, 0, 0];
const NB_Z = [0, 0, 0, 0, 1, -1];

/**
 * Detects disconnected floating voxel islands starting from `options.seeds`.
 * Strictly bounded by `maxIslandVoxels` and `maxSearchRadius` so explosions never hitch the main thread.
 */
export function detectDisconnectedIslands(
  options: StructuralIntegrityOptions,
): DetachedVoxelIsland[] {
  const {
    seeds,
    getVoxel,
    isAnchored,
    isSolid = (id) => id !== 0,
    maxIslandVoxels = 384,
    maxSearchRadius = 14,
  } = options;

  const globalVisited = new Set<string>();
  const islands: DetachedVoxelIsland[] = [];
  const queueX: number[] = [];
  const queueY: number[] = [];
  const queueZ: number[] = [];

  for (let s = 0; s < seeds.length; s++) {
    const seed = seeds[s];
    const seedId = getVoxel(seed.x, seed.y, seed.z);
    if (!isSolid(seedId)) continue;

    const seedKey = `${seed.x},${seed.y},${seed.z}`;
    if (globalVisited.has(seedKey)) continue;

    // BFS component exploration
    queueX.length = 0;
    queueY.length = 0;
    queueZ.length = 0;
    queueX.push(seed.x);
    queueY.push(seed.y);
    queueZ.push(seed.z);

    const compVisited = new Set<string>();
    compVisited.add(seedKey);
    const voxels: DetachedVoxel[] = [];

    let head = 0;
    let supported = false;

    while (head < queueX.length) {
      const cx = queueX[head];
      const cy = queueY[head];
      const cz = queueZ[head];
      head++;

      const id = getVoxel(cx, cy, cz);
      if (!isSolid(id)) continue;

      if (isAnchored(cx, cy, cz, id)) {
        supported = true;
        break;
      }

      voxels.push({ x: cx, y: cy, z: cz, blockId: id });
      if (voxels.length > maxIslandVoxels) {
        // Too massive to detach as a small floating piece -> treat as anchored structure
        supported = true;
        break;
      }

      for (let d = 0; d < 6; d++) {
        const nx = cx + NB_X[d];
        const ny = cy + NB_Y[d];
        const nz = cz + NB_Z[d];

        if (
          Math.abs(nx - seed.x) > maxSearchRadius ||
          Math.abs(ny - seed.y) > maxSearchRadius ||
          Math.abs(nz - seed.z) > maxSearchRadius
        ) {
          // Touched outer search boundary while still solid -> connected to larger world
          const nId = getVoxel(nx, ny, nz);
          if (isSolid(nId)) {
            supported = true;
            break;
          }
          continue;
        }

        const nKey = `${nx},${ny},${nz}`;
        if (compVisited.has(nKey)) continue;
        if (globalVisited.has(nKey)) {
          // Merged into an already-evaluated supported component
          supported = true;
          break;
        }

        const nId = getVoxel(nx, ny, nz);
        if (!isSolid(nId)) continue;

        compVisited.add(nKey);
        queueX.push(nx);
        queueY.push(ny);
        queueZ.push(nz);
      }
      if (supported) break;
    }

    for (const k of compVisited) {
      globalVisited.add(k);
    }

    if (!supported && voxels.length > 0) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      let sumX = 0, sumY = 0, sumZ = 0;

      for (let i = 0; i < voxels.length; i++) {
        const v = voxels[i];
        sumX += v.x;
        sumY += v.y;
        sumZ += v.z;
        if (v.x < minX) minX = v.x;
        if (v.y < minY) minY = v.y;
        if (v.z < minZ) minZ = v.z;
        if (v.x > maxX) maxX = v.x;
        if (v.y > maxY) maxY = v.y;
        if (v.z > maxZ) maxZ = v.z;
      }

      const inv = 1 / voxels.length;
      islands.push({
        voxels,
        centerX: sumX * inv,
        centerY: sumY * inv,
        centerZ: sumZ * inv,
        minX,
        minY,
        minZ,
        maxX,
        maxY,
        maxZ,
      });
    }
  }

  return islands;
}
