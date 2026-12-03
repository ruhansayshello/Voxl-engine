/**
 * Fast, deterministic, zero-dependency procedural noise & biome spline toolkit for @voxl.
 * Includes seeded 2D/3D gradient & value noise, FBM, ridged multifractal, domain warping,
 * Worley cellular noise, and piecewise linear splines.
 */

export interface FbmOptions {
  octaves?: number;
  lacunarity?: number;
  gain?: number;
}

export interface SplinePoint {
  x: number;
  y: number;
}

export class SeededNoise {
  readonly seed: number;
  private readonly perm: Uint8Array;

  constructor(seed = 1337) {
    this.seed = seed | 0;
    this.perm = new Uint8Array(512);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;

    // Deterministic Fisher-Yates shuffle via Mulberry32
    let state = (this.seed ^ 0x9e3779b9) >>> 0;
    for (let i = 255; i > 0; i--) {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      const j = (((t ^ (t >>> 14)) >>> 0) % (i + 1)) | 0;
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) {
      this.perm[i] = p[i & 255];
    }
  }

  /** Fast integer hash returning [0, 1). */
  hash2(ix: number, iz: number): number {
    let h = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263) + Math.imul(this.seed, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  /** Fast 3D integer hash returning [0, 1). */
  hash3(ix: number, iy: number, iz: number): number {
    let h =
      Math.imul(ix | 0, 374761393) +
      Math.imul(iy | 0, 668265263) +
      Math.imul(iz | 0, 2147483647) +
      Math.imul(this.seed, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  /** Smooth 2D Perlin-style gradient noise in [-1, 1]. */
  noise2D(x: number, y: number): number {
    const X = Math.floor(x) & 255;
    const Y = Math.floor(y) & 255;
    const xf = x - Math.floor(x);
    const yf = y - Math.floor(y);

    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);

    const perm = this.perm;
    const aa = perm[perm[X] + Y];
    const ab = perm[perm[X] + Y + 1];
    const ba = perm[perm[X + 1] + Y];
    const bb = perm[perm[X + 1] + Y + 1];

    const x1 = lerp(grad2(aa, xf, yf), grad2(ba, xf - 1, yf), u);
    const x2 = lerp(grad2(ab, xf, yf - 1), grad2(bb, xf - 1, yf - 1), u);
    return lerp(x1, x2, v);
  }

  /** Smooth 3D Perlin-style gradient noise in [-1, 1] (for caves, overhangs, 3D clouds). */
  noise3D(x: number, y: number, z: number): number {
    const X = Math.floor(x) & 255;
    const Y = Math.floor(y) & 255;
    const Z = Math.floor(z) & 255;
    const xf = x - Math.floor(x);
    const yf = y - Math.floor(y);
    const zf = z - Math.floor(z);

    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const w = zf * zf * zf * (zf * (zf * 6 - 15) + 10);

    const perm = this.perm;
    const A = perm[X] + Y;
    const AA = perm[A] + Z;
    const AB = perm[A + 1] + Z;
    const B = perm[X + 1] + Y;
    const BA = perm[B] + Z;
    const BB = perm[B + 1] + Z;

    const x1 = lerp(grad3(perm[AA], xf, yf, zf), grad3(perm[BA], xf - 1, yf, zf), u);
    const x2 = lerp(grad3(perm[AB], xf, yf - 1, zf), grad3(perm[BB], xf - 1, yf - 1, zf), u);
    const y1 = lerp(x1, x2, v);

    const x3 = lerp(grad3(perm[AA + 1], xf, yf, zf - 1), grad3(perm[BA + 1], xf - 1, yf, zf - 1), u);
    const x4 = lerp(grad3(perm[AB + 1], xf, yf - 1, zf - 1), grad3(perm[BB + 1], xf - 1, yf - 1, zf - 1), u);
    const y2 = lerp(x3, x4, v);

    return lerp(y1, y2, w);
  }

  /** Normalized 2D Fractal Brownian Motion in [-1, 1]. */
  fbm2D(x: number, y: number, options?: FbmOptions): number {
    const octaves = options?.octaves ?? 4;
    const lacunarity = options?.lacunarity ?? 2.0;
    const gain = options?.gain ?? 0.5;
    let sum = 0;
    let amp = 1;
    let freq = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += this.noise2D(x * freq, y * freq) * amp;
      norm += amp;
      amp *= gain;
      freq *= lacunarity;
    }
    return norm > 0 ? sum / norm : 0;
  }

  /** Normalized 3D Fractal Brownian Motion in [-1, 1]. */
  fbm3D(x: number, y: number, z: number, options?: FbmOptions): number {
    const octaves = options?.octaves ?? 3;
    const lacunarity = options?.lacunarity ?? 2.0;
    const gain = options?.gain ?? 0.5;
    let sum = 0;
    let amp = 1;
    let freq = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += this.noise3D(x * freq, y * freq, z * freq) * amp;
      norm += amp;
      amp *= gain;
      freq *= lacunarity;
    }
    return norm > 0 ? sum / norm : 0;
  }

  /** Sharp ridged multifractal noise in [0, 1] for mountain ranges and canyons. */
  ridged2D(x: number, y: number, options?: FbmOptions): number {
    const octaves = options?.octaves ?? 4;
    const lacunarity = options?.lacunarity ?? 2.08;
    const gain = options?.gain ?? 0.5;
    let sum = 0;
    let amp = 0.5;
    let freq = 1;
    let weight = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      let signal = 1.0 - Math.abs(this.noise2D(x * freq, y * freq));
      signal *= signal * weight;
      weight = Math.max(0, Math.min(1, signal * 1.8));
      sum += signal * amp;
      norm += amp;
      freq *= lacunarity;
      amp *= gain;
    }
    return norm > 0 ? Math.max(0, Math.min(1, sum / norm)) : 0;
  }

  /** Domain-warped 2D FBM for organic biomes, rivers, and cloud billows. */
  warpedFbm2D(x: number, y: number, warpStrength = 0.65, options?: FbmOptions): number {
    const wx = this.fbm2D(x + 5.2, y + 1.3, { octaves: 2 });
    const wy = this.fbm2D(x - 3.7, y + 8.9, { octaves: 2 });
    return this.fbm2D(x + wx * warpStrength, y + wy * warpStrength, options);
  }

  /** 2D Worley (Voronoi) cellular distance in [0, 1+] for biome regions, cracks, and stones. */
  worley2D(x: number, y: number): { f1: number; f2: number; edge: number } {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    let f1 = Infinity;
    let f2 = Infinity;

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = ix + dx;
        const cy = iy + dy;
        const px = cx + this.hash2(cx, cy);
        const py = cy + this.hash2(cx + 911, cy - 353);
        const ddx = px - x;
        const ddy = py - y;
        const d = Math.hypot(ddx, ddy);
        if (d < f1) {
          f2 = f1;
          f1 = d;
        } else if (d < f2) {
          f2 = d;
        }
      }
    }

    return { f1, f2, edge: f2 - f1 };
  }
}

/** Evaluates a sorted piecewise-linear spline (Minecraft-style continentalness/erosion/PV shaping). */
export function evaluateSpline(points: readonly SplinePoint[], x: number): number {
  const len = points.length;
  if (len === 0) return 0;
  if (x <= points[0].x) return points[0].y;
  if (x >= points[len - 1].x) return points[len - 1].y;
  for (let i = 0; i < len - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (x >= a.x && x <= b.x) {
      const span = b.x - a.x;
      if (span <= 1e-8) return b.y;
      const t = (x - a.x) / span;
      // Smooth Hermite blend between spline control points
      const s = t * t * (3 - 2 * t);
      return a.y + (b.y - a.y) * s;
    }
  }
  return points[len - 1].y;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function grad2(hash: number, x: number, y: number): number {
  switch (hash & 7) {
    case 0: return x + y;
    case 1: return -x + y;
    case 2: return x - y;
    case 3: return -x - y;
    case 4: return x;
    case 5: return -x;
    case 6: return y;
    default: return -y;
  }
}

function grad3(hash: number, x: number, y: number, z: number): number {
  const h = hash & 15;
  const u = h < 8 ? x : y;
  const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
  return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
}
