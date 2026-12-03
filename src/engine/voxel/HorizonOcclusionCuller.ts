/**
 * HorizonOcclusionCuller
 *
 * Zero-allocation 360-degree angular horizon height-slope buffer for voxel
 * terrains. Chunks are evaluated front-to-back from the camera:
 *   1. Test if the chunk's maximum possible top elevation slope across its
 *      horizontal azimuth span sits strictly below the already-recorded solid
 *      horizon ridge in every covered bin. If so, the chunk is guaranteed
 *      occluded behind closer terrain (mountains, hills, cliffs) and skipped.
 *   2. Insert the chunk's conservative minimum solid ridge height into the
 *      interior azimuth bins so distant chunks behind it can be culled.
 *
 * Conservative design guarantees zero false culling / terrain popping:
 *   - Chunks within `minCullDistance` meters of the camera are never culled.
 *   - Occludee tests use the chunk's MAX height + `safetyMarginY` at its
 *     NEAREST corner distance (highest possible apparent elevation).
 *   - Occluder inserts use the chunk's conservative MIN solid ridge height at
 *     its FARTHEST corner distance (lowest possible apparent elevation) and
 *     shrink the azimuth span by 1 bin on each side.
 */

export interface HorizonOcclusionCullerOptions {
  /** Number of 360-degree azimuth bins around the camera (default: 256) */
  numBins?: number;
  /** Never cull chunks closer than this horizontal distance in meters (default: 40) */
  minCullDistance?: number;
  /** Vertical safety margin added to occludee top height in meters (default: 1.5) */
  safetyMarginY?: number;
}

const TWO_PI = Math.PI * 2;
const NEG_INF = -1e9;

export class HorizonOcclusionCuller {
  readonly numBins: number;
  minCullDistance: number;
  safetyMarginY: number;

  private readonly horizonSlope: Float32Array;
  private camX = 0;
  private camY = 0;
  private camZ = 0;

  testedCount = 0;
  culledCount = 0;

  // Scratchpad for corner azimuth/distance projection (zero allocations)
  private readonly _binScratch = new Int32Array(4);

  constructor(options: HorizonOcclusionCullerOptions = {}) {
    this.numBins = Math.max(64, Math.min(1024, Math.round(options.numBins ?? 256)));
    this.minCullDistance = Math.max(0, options.minCullDistance ?? 40);
    this.safetyMarginY = Math.max(0, options.safetyMarginY ?? 1.5);
    this.horizonSlope = new Float32Array(this.numBins);
    this.horizonSlope.fill(NEG_INF);
  }

  /**
   * Resets the horizon buffer for a new frame from the given camera position.
   */
  beginFrame(camX: number, camY: number, camZ: number): void {
    this.camX = camX;
    this.camY = camY;
    this.camZ = camZ;
    this.horizonSlope.fill(NEG_INF);
    this.testedCount = 0;
    this.culledCount = 0;
  }

  /**
   * Maps a horizontal offset (dx, dz) from the camera into an azimuth bin in [0, numBins - 1].
   */
  private angleToBin(dx: number, dz: number): number {
    let angle = Math.atan2(dz, dx); // [-PI, PI]
    if (angle < 0) angle += TWO_PI; // [0, 2*PI)
    const bin = Math.floor((angle / TWO_PI) * this.numBins);
    return bin >= this.numBins ? 0 : bin;
  }

  /**
   * Computes the compact wrapped azimuth bin interval [startBin, spanBins]
   * covering the 4 XZ corners of an AABB, along with min/max horizontal
   * corner distances from the camera. Returns false if the camera is inside
   * or practically touching the AABB horizontally.
   */
  private projectBoxXZ(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    out: { startBin: number; spanBins: number; minDist: number; maxDist: number },
  ): boolean {
    const cx = this.camX;
    const cz = this.camZ;

    // If camera is inside the chunk XZ footprint, it spans all 360 deg -> never cull/insert
    if (cx >= minX - 1 && cx <= maxX + 1 && cz >= minZ - 1 && cz <= maxZ + 1) {
      return false;
    }

    const dx0 = minX - cx;
    const dx1 = maxX - cx;
    const dz0 = minZ - cz;
    const dz1 = maxZ - cz;

    const d00 = Math.hypot(dx0, dz0);
    const d10 = Math.hypot(dx1, dz0);
    const d01 = Math.hypot(dx0, dz1);
    const d11 = Math.hypot(dx1, dz1);

    // Closest point on AABB to camera for conservative nearest distance
    const nearDx = cx < minX ? minX - cx : cx > maxX ? cx - maxX : 0;
    const nearDz = cz < minZ ? minZ - cz : cz > maxZ ? cz - maxZ : 0;
    const minDist = Math.hypot(nearDx, nearDz);
    const maxDist = Math.max(d00, d10, d01, d11);

    const bins = this._binScratch;
    bins[0] = this.angleToBin(dx0, dz0);
    bins[1] = this.angleToBin(dx1, dz0);
    bins[2] = this.angleToBin(dx0, dz1);
    bins[3] = this.angleToBin(dx1, dz1);

    // Sort 4 small ints (unrolled insertion sort — zero allocations)
    for (let i = 1; i < 4; i++) {
      const key = bins[i];
      let j = i - 1;
      while (j >= 0 && bins[j] > key) {
        bins[j + 1] = bins[j];
        j--;
      }
      bins[j + 1] = key;
    }

    // Find the largest cyclic gap between consecutive sorted bins.
    // The complement of the largest gap is the minimal angular interval covering all 4 corners.
    const n = this.numBins;
    let maxGap = -1;
    let maxGapIdx = 0;
    for (let i = 0; i < 4; i++) {
      const next = i === 3 ? bins[0] + n : bins[i + 1];
      const gap = next - bins[i];
      if (gap > maxGap) {
        maxGap = gap;
        maxGapIdx = i;
      }
    }

    const startBin = bins[(maxGapIdx + 1) & 3];
    const spanBins = Math.min(n - 1, n - maxGap);

    out.startBin = startBin;
    out.spanBins = spanBins;
    out.minDist = minDist;
    out.maxDist = maxDist;
    return true;
  }

  private readonly _projScratch = { startBin: 0, spanBins: 0, minDist: 0, maxDist: 0 };

  /**
   * Tests whether a distant chunk AABB (with highest voxel top `maxY`) is
   * completely hidden behind closer terrain already inserted into the horizon.
   */
  isOccluded(
    minX: number,
    maxY: number,
    minZ: number,
    maxX: number,
    maxZ: number,
  ): boolean {
    this.testedCount++;
    const proj = this._projScratch;
    if (!this.projectBoxXZ(minX, minZ, maxX, maxZ, proj)) {
      return false;
    }
    if (proj.minDist < this.minCullDistance) {
      return false;
    }

    // Conservative upper bound on apparent elevation slope of this chunk:
    // - When above camera (dy >= 0), nearest distance yields the highest apparent angle.
    // - When below camera (dy < 0), farthest distance yields the highest (least negative) apparent angle.
    const dyTop = maxY + this.safetyMarginY - this.camY;
    const topSlope =
      dyTop >= 0
        ? dyTop / Math.max(1, proj.minDist)
        : dyTop / Math.max(1, proj.maxDist);
    const n = this.numBins;
    const horizon = this.horizonSlope;

    // Expand test span by 1 bin on each side for conservative edge safety
    const start = (proj.startBin - 1 + n) % n;
    const count = Math.min(n, proj.spanBins + 3);
    for (let i = 0; i < count; i++) {
      const idx = (start + i) % n;
      if (horizon[idx] <= topSlope) {
        return false;
      }
    }

    this.culledCount++;
    return true;
  }

  /**
   * Inserts a solid foreground chunk's conservative ridge height (`minRidgeY`)
   * into the horizon buffer so distant chunks behind it can be culled.
   */
  insertOccluder(
    minX: number,
    minRidgeY: number,
    minZ: number,
    maxX: number,
    maxZ: number,
  ): void {
    const proj = this._projScratch;
    if (!this.projectBoxXZ(minX, minZ, maxX, maxZ, proj)) {
      return;
    }
    // Need at least 2 bins of interior width to avoid edge leaks
    if (proj.spanBins < 2) return;

    // Conservative lower bound on occluder apparent elevation slope:
    // - When above camera (dy >= 0), farthest distance yields the lowest apparent angle.
    // - When below camera (dy < 0), nearest distance yields the lowest (steepest downward) apparent angle.
    const dyRidge = minRidgeY - this.camY;
    const ridgeSlope =
      dyRidge >= 0
        ? dyRidge / Math.max(1, proj.maxDist)
        : dyRidge / Math.max(1, proj.minDist);
    const n = this.numBins;
    const horizon = this.horizonSlope;

    // Shrink by 1 bin on each edge so silhouette seams never cause false culling
    const innerStart = (proj.startBin + 1) % n;
    const innerCount = Math.max(1, proj.spanBins - 1);
    for (let i = 0; i < innerCount; i++) {
      const idx = (innerStart + i) % n;
      if (ridgeSlope > horizon[idx]) {
        horizon[idx] = ridgeSlope;
      }
    }
  }

  /**
   * Convenience method for front-to-back loops: tests occlusion, and if visible
   * (not occluded), inserts the chunk's conservative ridge into the horizon.
   * Returns `true` if the chunk is VISIBLE, `false` if OCCLUDED.
   */
  testAndInsert(
    minX: number,
    minRidgeY: number,
    maxY: number,
    minZ: number,
    maxX: number,
    maxZ: number,
  ): boolean {
    if (this.isOccluded(minX, maxY, minZ, maxX, maxZ)) {
      return false;
    }
    this.insertOccluder(minX, minRidgeY, minZ, maxX, maxZ);
    return true;
  }

  /**
   * Returns a read-only view of the current angular horizon slope buffer (useful for debugging/tests).
   */
  getHorizonBuffer(): Float32Array {
    return this.horizonSlope;
  }
}
