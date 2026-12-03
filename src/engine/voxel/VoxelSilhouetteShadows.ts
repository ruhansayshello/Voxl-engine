import { Color, Vector3, type ColorRepresentation, type Vector3Like } from '../math/index.js';
import { BufferAttribute } from '../core/BufferAttribute.js';
import { BufferGeometry } from '../core/BufferGeometry.js';
import { DoubleSide } from '../core/constants.js';
import { ShaderMaterial } from '../materials/ShaderMaterial.js';
import { Mesh } from '../core/Mesh.js';
import type { VoxelWorld } from '../world/VoxelWorld.js';
import { raycastVoxels } from './VoxelMesher.js';

export type VoxelGraphicsPresetId = 'low' | 'balanced' | 'high';

export interface VoxelGraphicsPreset {
  id: VoxelGraphicsPresetId;
  label: string;
  /** Whether event-driven silhouette shadows are enabled in this preset. */
  silhouetteShadows: boolean;
  /** Maximum 3D DDA shadow ray travel distance in voxels. */
  maxRayDistance: number;
  /** Base shadow opacity near the caster (0..1). */
  shadowOpacity: number;
  /** Fake penumbra softness factor at the far shadow edge (0.05..0.95). */
  penumbraSoftness: number;
  /** Sun angle change threshold in radians before triggering a shadow rebuild. */
  sunAngleThreshold: number;
}

export const VOXEL_GRAPHICS_PRESETS: Record<VoxelGraphicsPresetId, VoxelGraphicsPreset> = {
  low: {
    id: 'low',
    label: 'Low (Shadows Off)',
    silhouetteShadows: false,
    maxRayDistance: 16,
    shadowOpacity: 0.0,
    penumbraSoftness: 0.45,
    sunAngleThreshold: 0.035,
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    silhouetteShadows: true,
    maxRayDistance: 28,
    shadowOpacity: 0.34,
    penumbraSoftness: 0.55,
    sunAngleThreshold: 0.02,
  },
  high: {
    id: 'high',
    label: 'High',
    silhouetteShadows: true,
    maxRayDistance: 48,
    shadowOpacity: 0.42,
    penumbraSoftness: 0.68,
    sunAngleThreshold: 0.008,
  },
};

export const VOXEL_SILHOUETTE_SHADOW_VERTEX_SHADER = `
attribute float extrudeDist;

varying float vExtrudeDist;
varying float vFogDepth;

void main() {
  vExtrudeDist = extrudeDist;
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vec4 mvPosition = viewMatrix * worldPosition;
  vFogDepth = -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
}
`;

export const VOXEL_SILHOUETTE_SHADOW_FRAGMENT_SHADER = `
uniform vec3 uShadowColor;
uniform float uBaseOpacity;
uniform float uMaxExtrudeDist;
uniform float uPenumbraSoftness;
uniform float uFogEnabled;
uniform float uFogNear;
uniform float uFogFar;

varying float vExtrudeDist;
varying float vFogDepth;

void main() {
  float normDist = clamp(vExtrudeDist / max(0.001, uMaxExtrudeDist), 0.0, 1.0);
  // Fake penumbra: crisp near the caster (extrudeDist ~ 0), softly fading further from the caster
  float fadeStart = 1.0 - clamp(uPenumbraSoftness, 0.05, 0.95);
  float penumbraFade = 1.0 - smoothstep(fadeStart, 1.0, normDist);
  float distFalloff = mix(1.0, 0.28, normDist) * penumbraFade;
  float alpha = uBaseOpacity * distFalloff;

  if (uFogEnabled > 0.5) {
    float fogFactor = clamp((vFogDepth - uFogNear) / max(1.0, uFogFar - uFogNear), 0.0, 1.0);
    alpha *= (1.0 - fogFactor);
  }

  if (alpha < 0.003) discard;
  gl_FragColor = vec4(uShadowColor, alpha);
}
`;

export interface VoxelSilhouetteShadowMaterialOptions {
  shadowColor?: ColorRepresentation;
  baseOpacity?: number;
  maxExtrudeDist?: number;
  penumbraSoftness?: number;
  fogEnabled?: boolean;
  fogNear?: number;
  fogFar?: number;
  polygonOffsetFactor?: number;
  polygonOffsetUnits?: number;
}

export function createVoxelSilhouetteShadowMaterial(
  options: VoxelSilhouetteShadowMaterialOptions = {},
): ShaderMaterial {
  return new ShaderMaterial({
    name: 'VoxelSilhouetteShadowMaterial',
    transparent: true,
    depthWrite: false,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: options.polygonOffsetFactor ?? -1,
    polygonOffsetUnits: options.polygonOffsetUnits ?? -2,
    side: DoubleSide,
    uniforms: {
      uShadowColor: { value: new Color(options.shadowColor ?? 0x0b1320) },
      uBaseOpacity: { value: options.baseOpacity ?? 0.36 },
      uMaxExtrudeDist: { value: Math.max(0.01, options.maxExtrudeDist ?? 28.0) },
      uPenumbraSoftness: { value: options.penumbraSoftness ?? 0.55 },
      uFogEnabled: { value: options.fogEnabled ? 1.0 : 0.0 },
      uFogNear: { value: options.fogNear ?? 60.0 },
      uFogFar: { value: options.fogFar ?? 320.0 },
    },
    vertexShader: VOXEL_SILHOUETTE_SHADOW_VERTEX_SHADER,
    fragmentShader: VOXEL_SILHOUETTE_SHADOW_FRAGMENT_SHADER,
  });
}

export interface ShadowSliceBounds {
  originX: number;
  originY: number;
  originZ: number;
  sizeX: number;
  sizeY: number;
  sizeZ: number;
}

export interface SilhouetteEdgeSegment {
  /** Primary axis of the edge: 0 = X, 1 = Y, 2 = Z. */
  axis: 0 | 1 | 2;
  /** Start point of the merged silhouette edge in voxel grid coordinates. */
  start: Vector3;
  /** End point of the merged silhouette edge in voxel grid coordinates. */
  end: Vector3;
  /** Outward normal of the sun-facing voxel face (`dot(sunNormal, sunDir) > 0`). */
  sunNormal: Vector3;
  /** Outward normal of the bordering shadow-facing face (`dot(shadowNormal, sunDir) <= 0`). */
  shadowNormal: Vector3;
  /** Number of unit voxel grid edges merged into this collinear segment. */
  mergedUnitCount: number;
}

export interface ProjectedShadowQuad {
  /** Caster silhouette segment in world coordinates (`extrudeDist = 0`). */
  casterStart: Vector3;
  casterEnd: Vector3;
  /** Ground/surface hit points along `-sunDirection` in world coordinates. */
  groundStart: Vector3;
  groundEnd: Vector3;
  /** Ray travel distances (`extrudeDist`) in world units at `groundStart` and `groundEnd`. */
  extrudeDistStart: number;
  extrudeDistEnd: number;
}

export interface DetectSilhouetteEdgesOptions extends ShadowSliceBounds {
  getVoxel: (vx: number, vy: number, vz: number) => number;
  sunDirection: Vector3Like;
  isSolid?: (blockId: number) => boolean;
  /** Minimum local/grid Y to scan for shadow casters (default: originY). */
  minCasterY?: number;
}

interface RawUnitEdge {
  axis: 0 | 1 | 2;
  /** Fixed coordinate 1 perpendicular to `axis`. */
  c1: number;
  /** Fixed coordinate 2 perpendicular to `axis`. */
  c2: number;
  /** Start coordinate along `axis`. */
  u0: number;
  /** End coordinate along `axis` (`u0 + 1`). */
  u1: number;
  /** Encoded face pair ID (0..11) so only edges with identical sun/shadow normals merge. */
  edgeType: number;
  sunNx: number;
  sunNy: number;
  sunNz: number;
  shdNx: number;
  shdNy: number;
  shdNz: number;
}

/**
 * 12 canonical cube edges, each defined by two orthogonal faces A and B,
 * its axis (0=X, 1=Y, 2=Z), and its grid offset from `(vx, vy, vz)`.
 * Only top and side edges (where at least one face is top `+Y` or side `±X`/`±Z`) are included.
 */
interface CanonicalCubeEdgeDef {
  edgeType: number;
  axis: 0 | 1 | 2;
  /** Face A outward normal */
  nAx: number;
  nAy: number;
  nAz: number;
  /** Face B outward normal */
  nBx: number;
  nBy: number;
  nBz: number;
  /** Fixed perpendicular coordinate offsets from (vx, vy, vz) */
  offX: number;
  offY: number;
  offZ: number;
}

const CANONICAL_CUBE_EDGES: readonly CanonicalCubeEdgeDef[] = [
  // 4 Top horizontal edges (shared between +Y top face and ±X / ±Z side faces)
  // 0: Top-East (+Y, +X) -> runs along Z at (vx+1, vy+1, vz..vz+1)
  { edgeType: 0, axis: 2, nAx: 0, nAy: 1, nAz: 0, nBx: 1, nBy: 0, nBz: 0, offX: 1, offY: 1, offZ: 0 },
  // 1: Top-West (+Y, -X) -> runs along Z at (vx, vy+1, vz..vz+1)
  { edgeType: 1, axis: 2, nAx: 0, nAy: 1, nAz: 0, nBx: -1, nBy: 0, nBz: 0, offX: 0, offY: 1, offZ: 0 },
  // 2: Top-South (+Y, +Z) -> runs along X at (vx..vx+1, vy+1, vz+1)
  { edgeType: 2, axis: 0, nAx: 0, nAy: 1, nAz: 0, nBx: 0, nBy: 0, nBz: 1, offX: 0, offY: 1, offZ: 1 },
  // 3: Top-North (+Y, -Z) -> runs along X at (vx..vx+1, vy+1, vz)
  { edgeType: 3, axis: 0, nAx: 0, nAy: 1, nAz: 0, nBx: 0, nBy: 0, nBz: -1, offX: 0, offY: 1, offZ: 0 },

  // 4 Vertical side edges (shared between ±X and ±Z side faces)
  // 4: Vertical North-East (+X, -Z) -> runs along Y at (vx+1, vy..vy+1, vz)
  { edgeType: 4, axis: 1, nAx: 1, nAy: 0, nAz: 0, nBx: 0, nBy: 0, nBz: -1, offX: 1, offY: 0, offZ: 0 },
  // 5: Vertical South-East (+X, +Z) -> runs along Y at (vx+1, vy..vy+1, vz+1)
  { edgeType: 5, axis: 1, nAx: 1, nAy: 0, nAz: 0, nBx: 0, nBy: 0, nBz: 1, offX: 1, offY: 0, offZ: 1 },
  // 6: Vertical North-West (-X, -Z) -> runs along Y at (vx, vy..vy+1, vz)
  { edgeType: 6, axis: 1, nAx: -1, nAy: 0, nAz: 0, nBx: 0, nBy: 0, nBz: -1, offX: 0, offY: 0, offZ: 0 },
  // 7: Vertical South-West (-X, +Z) -> runs along Y at (vx, vy..vy+1, vz+1)
  { edgeType: 7, axis: 1, nAx: -1, nAy: 0, nAz: 0, nBx: 0, nBy: 0, nBz: 1, offX: 0, offY: 0, offZ: 1 },

  // 4 Side-Bottom overhang edges (shared between ±X / ±Z side faces and -Y bottom overhang face)
  // 8: Bottom-East (+X, -Y) -> runs along Z at (vx+1, vy, vz..vz+1)
  { edgeType: 8, axis: 2, nAx: 1, nAy: 0, nAz: 0, nBx: 0, nBy: -1, nBz: 0, offX: 1, offY: 0, offZ: 0 },
  // 9: Bottom-West (-X, -Y) -> runs along Z at (vx, vy, vz..vz+1)
  { edgeType: 9, axis: 2, nAx: -1, nAy: 0, nAz: 0, nBx: 0, nBy: -1, nBz: 0, offX: 0, offY: 0, offZ: 0 },
  // 10: Bottom-South (+Z, -Y) -> runs along X at (vx..vx+1, vy, vz+1)
  { edgeType: 10, axis: 0, nAx: 0, nAy: 0, nAz: 1, nBx: 0, nBy: -1, nBz: 0, offX: 0, offY: 0, offZ: 1 },
  // 11: Bottom-North (-Z, -Y) -> runs along X at (vx..vx+1, vy, vz)
  { edgeType: 11, axis: 0, nAx: 0, nAy: 0, nAz: -1, nBx: 0, nBy: -1, nBz: 0, offX: 0, offY: 0, offZ: 0 },
];

/**
 * Step 1: Scans a chunk or dirty voxel region for exposed top/side silhouette edges where a
 * sun-facing face (`dot(normal, sunDir) > 0`) borders air or a shadow-facing face
 * (`dot(neighborNormal, sunDir) <= 0`), and merges collinear grid edges into longer line segments.
 */
export function detectSilhouetteEdges(options: DetectSilhouetteEdgesOptions): SilhouetteEdgeSegment[] {
  const { originX, originY, originZ, sizeX, sizeY, sizeZ, getVoxel } = options;
  const isSolid = options.isSolid ?? ((id: number) => id !== 0);

  const sLen = Math.hypot(
    options.sunDirection.x,
    options.sunDirection.y,
    options.sunDirection.z,
  );
  if (sLen < 1e-6) return [];
  const sx = options.sunDirection.x / sLen;
  const sy = options.sunDirection.y / sLen;
  const sz = options.sunDirection.z / sLen;

  // Pre-filter which of the 12 canonical edges satisfy:
  // one face is sun-facing (dot > 0) and the other is shadow-facing (dot <= 0)
  const activeEdgeDefs: {
    def: CanonicalCubeEdgeDef;
    sunNx: number;
    sunNy: number;
    sunNz: number;
    shdNx: number;
    shdNy: number;
    shdNz: number;
  }[] = [];

  for (let i = 0; i < CANONICAL_CUBE_EDGES.length; i++) {
    const def = CANONICAL_CUBE_EDGES[i];
    const dotA = def.nAx * sx + def.nAy * sy + def.nAz * sz;
    const dotB = def.nBx * sx + def.nBy * sy + def.nBz * sz;

    if (dotA > 0 && dotB <= 0) {
      activeEdgeDefs.push({
        def,
        sunNx: def.nAx,
        sunNy: def.nAy,
        sunNz: def.nAz,
        shdNx: def.nBx,
        shdNy: def.nBy,
        shdNz: def.nBz,
      });
    } else if (dotB > 0 && dotA <= 0) {
      activeEdgeDefs.push({
        def,
        sunNx: def.nBx,
        sunNy: def.nBy,
        sunNz: def.nBz,
        shdNx: def.nAx,
        shdNy: def.nAy,
        shdNz: def.nAz,
      });
    }
  }

  if (activeEdgeDefs.length === 0) return [];

  const minY = options.minCasterY !== undefined ? Math.max(originY, options.minCasterY) : originY;
  const maxX = originX + sizeX;
  const maxY = originY + sizeY;
  const maxZ = originZ + sizeZ;

  const rawEdges: RawUnitEdge[] = [];

  for (let vy = minY; vy < maxY; vy++) {
    for (let vz = originZ; vz < maxZ; vz++) {
      for (let vx = originX; vx < maxX; vx++) {
        if (!isSolid(getVoxel(vx, vy, vz))) continue;

        for (let e = 0; e < activeEdgeDefs.length; e++) {
          const item = activeEdgeDefs[e];
          const def = item.def;

          // Sun-facing face must be exposed to air
          if (isSolid(getVoxel(vx + item.sunNx, vy + item.sunNy, vz + item.sunNz))) {
            continue;
          }
          // Bordering shadow-facing face must be exposed to air
          if (isSolid(getVoxel(vx + item.shdNx, vy + item.shdNy, vz + item.shdNz))) {
            continue;
          }
          // Diagonal neighbor across the edge must also be air (convex outer silhouette edge, not concave step)
          if (
            isSolid(
              getVoxel(
                vx + item.sunNx + item.shdNx,
                vy + item.sunNy + item.shdNy,
                vz + item.sunNz + item.shdNz,
              ),
            )
          ) {
            continue;
          }

          const ex = vx + def.offX;
          const ey = vy + def.offY;
          const ez = vz + def.offZ;

          if (def.axis === 0) {
            rawEdges.push({
              axis: 0,
              c1: ey,
              c2: ez,
              u0: vx,
              u1: vx + 1,
              edgeType: def.edgeType,
              sunNx: item.sunNx,
              sunNy: item.sunNy,
              sunNz: item.sunNz,
              shdNx: item.shdNx,
              shdNy: item.shdNy,
              shdNz: item.shdNz,
            });
          } else if (def.axis === 1) {
            rawEdges.push({
              axis: 1,
              c1: ex,
              c2: ez,
              u0: vy,
              u1: vy + 1,
              edgeType: def.edgeType,
              sunNx: item.sunNx,
              sunNy: item.sunNy,
              sunNz: item.sunNz,
              shdNx: item.shdNx,
              shdNy: item.shdNy,
              shdNz: item.shdNz,
            });
          } else {
            rawEdges.push({
              axis: 2,
              c1: ex,
              c2: ey,
              u0: vz,
              u1: vz + 1,
              edgeType: def.edgeType,
              sunNx: item.sunNx,
              sunNy: item.sunNy,
              sunNz: item.sunNz,
              shdNx: item.shdNx,
              shdNy: item.shdNy,
              shdNz: item.shdNz,
            });
          }
        }
      }
    }
  }

  if (rawEdges.length === 0) return [];

  // Sort collinear edges by (edgeType, axis, c1, c2, u0) and merge contiguous runs into single segments
  rawEdges.sort((a, b) => {
    if (a.edgeType !== b.edgeType) return a.edgeType - b.edgeType;
    if (a.axis !== b.axis) return a.axis - b.axis;
    if (a.c1 !== b.c1) return a.c1 - b.c1;
    if (a.c2 !== b.c2) return a.c2 - b.c2;
    return a.u0 - b.u0;
  });

  const merged: SilhouetteEdgeSegment[] = [];
  let cur = rawEdges[0];
  let curU0 = cur.u0;
  let curU1 = cur.u1;
  let count = 1;

  const pushCurrent = (): void => {
    let start: Vector3;
    let end: Vector3;
    if (cur.axis === 0) {
      start = new Vector3(curU0, cur.c1, cur.c2);
      end = new Vector3(curU1, cur.c1, cur.c2);
    } else if (cur.axis === 1) {
      start = new Vector3(cur.c1, curU0, cur.c2);
      end = new Vector3(cur.c1, curU1, cur.c2);
    } else {
      start = new Vector3(cur.c1, cur.c2, curU0);
      end = new Vector3(cur.c1, cur.c2, curU1);
    }
    merged.push({
      axis: cur.axis,
      start,
      end,
      sunNormal: new Vector3(cur.sunNx, cur.sunNy, cur.sunNz),
      shadowNormal: new Vector3(cur.shdNx, cur.shdNy, cur.shdNz),
      mergedUnitCount: count,
    });
  };

  for (let i = 1; i < rawEdges.length; i++) {
    const next = rawEdges[i];
    if (
      next.edgeType === cur.edgeType &&
      next.axis === cur.axis &&
      next.c1 === cur.c1 &&
      next.c2 === cur.c2 &&
      next.u0 === curU1
    ) {
      curU1 = next.u1;
      count++;
    } else {
      pushCurrent();
      cur = next;
      curU0 = next.u0;
      curU1 = next.u1;
      count = 1;
    }
  }
  pushCurrent();

  return merged;
}

export interface ProjectSilhouetteEdgesOptions {
  edges: readonly SilhouetteEdgeSegment[];
  sunDirection: Vector3Like;
  getVoxel: (vx: number, vy: number, vz: number) => number;
  isSolid?: (blockId: number) => boolean;
  /** Maximum ray travel distance in voxel grid units (default: 32). */
  maxRayDistance?: number;
  /** World scale per voxel grid unit (default: 1.0). */
  voxelScale?: number;
  /** Optional world-space origin offset added after scaling by `voxelScale`. */
  worldOffset?: Vector3Like;
  /**
   * When true, projects horizontal caster edge vertices down onto the receiving ground plane
   * so shadow quads lie flat on the ground surface rather than diagonal fins in the air (default: false).
   */
  flattenCasterToGround?: boolean;
}

const _rayOrigin0 = new Vector3();
const _rayOrigin1 = new Vector3();
const _negSunDir = new Vector3();

/**
 * Step 2: Casts 3D DDA rays (`raycastVoxels`) from the endpoints of each merged silhouette edge
 * along `-sunDirection` until hitting the first solid ground/surface voxel below, producing
 * projected shadow quads with ray travel distance (`extrudeDist`).
 */
export function projectSilhouetteEdges(
  options: ProjectSilhouetteEdgesOptions,
): ProjectedShadowQuad[] {
  const { edges, getVoxel } = options;
  if (edges.length === 0) return [];

  const isSolid = options.isSolid ?? ((id: number) => id !== 0);
  const maxRayDist = Math.max(1, options.maxRayDistance ?? 32);
  const scale = options.voxelScale ?? 1.0;
  const offX = options.worldOffset?.x ?? 0;
  const offY = options.worldOffset?.y ?? 0;
  const offZ = options.worldOffset?.z ?? 0;
  const flattenCaster = options.flattenCasterToGround ?? false;

  const sLen = Math.hypot(
    options.sunDirection.x,
    options.sunDirection.y,
    options.sunDirection.z,
  );
  if (sLen < 1e-6) return [];

  _negSunDir.set(
    -options.sunDirection.x / sLen,
    -options.sunDirection.y / sLen,
    -options.sunDirection.z / sLen,
  );

  const quads: ProjectedShadowQuad[] = [];

  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i];

    // Bias ray origins into the guaranteed-air voxel adjacent to the shadow-facing face
    // and slightly inward along the segment axis so Math.floor() never lands inside the caster voxel.
    const tx = edge.axis === 0 ? 1e-3 : 0;
    const ty = edge.axis === 1 ? 1e-3 : 0;
    const tz = edge.axis === 2 ? 1e-3 : 0;

    const biasX = edge.shadowNormal.x * 1e-3 - edge.sunNormal.x * 1e-4;
    const biasY = edge.shadowNormal.y * 1e-3 - edge.sunNormal.y * 1e-4;
    const biasZ = edge.shadowNormal.z * 1e-3 - edge.sunNormal.z * 1e-4;

    _rayOrigin0.set(
      edge.start.x + tx + biasX,
      edge.start.y + ty + biasY,
      edge.start.z + tz + biasZ,
    );
    _rayOrigin1.set(
      edge.end.x - tx + biasX,
      edge.end.y - ty + biasY,
      edge.end.z - tz + biasZ,
    );

    const hit0 = raycastVoxels(_rayOrigin0, _negSunDir, maxRayDist, getVoxel, isSolid);
    const hit1 = raycastVoxels(_rayOrigin1, _negSunDir, maxRayDist, getVoxel, isSolid);

    if (!hit0 && !hit1) continue;

    const d0Grid = hit0 ? hit0.distance : hit1!.distance;
    const d1Grid = hit1 ? hit1.distance : hit0!.distance;

    // Skip degenerate zero-extrusion edges where both endpoints already rest directly on a solid surface
    if (d0Grid < 1e-2 && d1Grid < 1e-2) continue;

    let gx0 = edge.start.x + _negSunDir.x * d0Grid;
    let gy0 = edge.start.y + _negSunDir.y * d0Grid;
    let gz0 = edge.start.z + _negSunDir.z * d0Grid;
    if (hit0) {
      if (hit0.normalY > 0) gy0 = hit0.wy + 1;
      else if (hit0.normalY < 0) gy0 = hit0.wy;
      else if (hit0.normalX > 0) gx0 = hit0.wx + 1;
      else if (hit0.normalX < 0) gx0 = hit0.wx;
      else if (hit0.normalZ > 0) gz0 = hit0.wz + 1;
      else if (hit0.normalZ < 0) gz0 = hit0.wz;
    }

    let gx1 = edge.end.x + _negSunDir.x * d1Grid;
    let gy1 = edge.end.y + _negSunDir.y * d1Grid;
    let gz1 = edge.end.z + _negSunDir.z * d1Grid;
    if (hit1) {
      if (hit1.normalY > 0) gy1 = hit1.wy + 1;
      else if (hit1.normalY < 0) gy1 = hit1.wy;
      else if (hit1.normalX > 0) gx1 = hit1.wx + 1;
      else if (hit1.normalX < 0) gx1 = hit1.wx;
      else if (hit1.normalZ > 0) gz1 = hit1.wz + 1;
      else if (hit1.normalZ < 0) gz1 = hit1.wz;
    }

    const groundStart = new Vector3(
      offX + gx0 * scale,
      offY + gy0 * scale,
      offZ + gz0 * scale,
    );
    const groundEnd = new Vector3(
      offX + gx1 * scale,
      offY + gy1 * scale,
      offZ + gz1 * scale,
    );

    let casterStart: Vector3;
    let casterEnd: Vector3;
    if (flattenCaster && edge.axis !== 1) {
      casterStart = new Vector3(
        offX + edge.start.x * scale,
        groundStart.y,
        offZ + edge.start.z * scale,
      );
      casterEnd = new Vector3(
        offX + edge.end.x * scale,
        groundEnd.y,
        offZ + edge.end.z * scale,
      );
    } else if (flattenCaster && edge.axis === 1) {
      // Vertical edge in flattened ground-decal mode: skip since horizontal top edges cover the ground footprint
      continue;
    } else {
      casterStart = new Vector3(
        offX + edge.start.x * scale,
        offY + edge.start.y * scale,
        offZ + edge.start.z * scale,
      );
      casterEnd = new Vector3(
        offX + edge.end.x * scale,
        offY + edge.end.y * scale,
        offZ + edge.end.z * scale,
      );
    }

    quads.push({
      casterStart,
      casterEnd,
      groundStart,
      groundEnd,
      extrudeDistStart: d0Grid * scale,
      extrudeDistEnd: d1Grid * scale,
    });
  }

  return quads;
}

export interface VoxelSilhouetteShadowsOptions {
  /** Voxel sampler returning block/material ID at integer grid coordinates `(vx, vy, vz)`. */
  getVoxel: (vx: number, vy: number, vz: number) => number;
  /** Optional predicate returning true when a block ID is solid (default: `id !== 0`). */
  isSolid?: (blockId: number) => boolean;
  /** Initial normalized sun direction vector (default: `(0.45, 0.82, 0.35)`). */
  sunDirection?: Vector3Like;
  /** World units per voxel grid unit (default: `1.0`). */
  voxelScale?: number;
  /** Optional world-space origin offset added to projected shadow vertices. */
  worldOffset?: Vector3Like;
  /** Maximum 3D DDA shadow ray travel distance in voxel grid units (default: `28`). */
  maxRayDistance?: number;
  /** Sun angle change threshold in radians before rebuilding shadow geometry (default: `0.015`). */
  sunAngleThreshold?: number;
  /** Default automatic spatial slice size in voxels when queueing voxel modifications (default: `16`). */
  sliceSize?: number;
  /** Default vertical slice height in voxels for automatic spatial slices (default: `32`). */
  sliceHeight?: number;
  /** Minimum caster grid Y coordinate to scan (optional). */
  minCasterY?: number;
  /** Optional maximum dirty slices to rebuild per `update()` call (default: `64`). */
  maxSlicesPerUpdate?: number;
  /** Project caster edges directly onto the ground plane for ground-only shadow decals (default: `false`). */
  flattenCasterToGround?: boolean;
  /** Initial graphics quality preset (`'low' | 'balanced' | 'high'`, default: `'balanced'`). */
  preset?: VoxelGraphicsPresetId;
  /** Custom shadow material options. */
  materialOptions?: VoxelSilhouetteShadowMaterialOptions;
}

interface ShadowSliceRecord {
  key: string;
  bounds: ShadowSliceBounds;
  edges: SilhouetteEdgeSegment[];
  quads: ProjectedShadowQuad[];
  positions: Float32Array;
  normals: Float32Array;
  extrudeDists: Float32Array;
  indices: Uint32Array;
  vertexCount: number;
  indexCount: number;
}

/**
 * VoxelSilhouetteShadows — Lightweight, event-driven silhouette & sun-ray ground-projected
 * shadow system for @voxl optimized for older integrated GPUs (no shadow maps or per-pixel raytracing).
 *
 * - Scans exposed top/side silhouette edges where sun-facing faces border air or shadow-facing faces.
 * - Merges collinear grid edges into longer segments to minimize vertex count.
 * - Projects silhouette edge endpoints along `-sunDirection` via 3D DDA (`raycastVoxels`) onto solid ground.
 * - Batches all shadow quads into a single merged `Mesh` with `polygonOffset`, `depthWrite: false`,
 *   and an `extrudeDist` penumbra-fading shader.
 * - Event-driven deferred updates: zero per-frame CPU/GPU work when voxels and sun angle are static.
 */
export class VoxelSilhouetteShadows {
  public getVoxel: (vx: number, vy: number, vz: number) => number;
  public isSolid: (blockId: number) => boolean;
  public readonly sunDirection: Vector3;
  public voxelScale: number;
  public readonly worldOffset: Vector3;
  public maxRayDistance: number;
  public sunAngleThreshold: number;
  public readonly sliceSize: number;
  public readonly sliceHeight: number;
  public minCasterY: number | undefined;
  public maxSlicesPerUpdate: number;
  public flattenCasterToGround: boolean;

  public readonly material: ShaderMaterial;
  public readonly geometry: BufferGeometry;
  public readonly mesh: Mesh;

  private _enabled = true;
  private _presetId: VoxelGraphicsPresetId = 'balanced';
  private readonly _lastBuiltSunDir = new Vector3(0, 0, 0);
  private _hasBuiltOnce = false;

  private readonly _slices = new Map<string, ShadowSliceRecord>();
  private readonly _dirtySliceKeys = new Set<string>();
  private readonly _deferredBreakQueue: { x: number; y: number; z: number }[] = [];
  private _meshMergeDirty = false;

  /** Diagnostic telemetry counters for tests and profiling. */
  public rebuildsLastUpdate = 0;
  public totalRebuilds = 0;
  public mergedEdgeCount = 0;
  public quadCount = 0;
  public vertexCount = 0;

  constructor(options: VoxelSilhouetteShadowsOptions) {
    this.getVoxel = options.getVoxel;
    this.isSolid = options.isSolid ?? ((id: number) => id !== 0);

    const initSun = options.sunDirection ?? { x: 0.45, y: 0.82, z: 0.35 };
    this.sunDirection = new Vector3(initSun.x, initSun.y, initSun.z).normalize();
    this.voxelScale = options.voxelScale ?? 1.0;
    this.worldOffset = new Vector3(
      options.worldOffset?.x ?? 0,
      options.worldOffset?.y ?? 0,
      options.worldOffset?.z ?? 0,
    );

    const preset = VOXEL_GRAPHICS_PRESETS[options.preset ?? 'balanced'];
    this._presetId = preset.id;
    this._enabled = preset.silhouetteShadows;
    this.maxRayDistance = options.maxRayDistance ?? preset.maxRayDistance;
    this.sunAngleThreshold = options.sunAngleThreshold ?? preset.sunAngleThreshold;
    this.sliceSize = Math.max(4, Math.floor(options.sliceSize ?? 16));
    this.sliceHeight = Math.max(4, Math.floor(options.sliceHeight ?? 32));
    this.minCasterY = options.minCasterY;
    this.maxSlicesPerUpdate = Math.max(1, Math.floor(options.maxSlicesPerUpdate ?? 64));
    this.flattenCasterToGround = options.flattenCasterToGround ?? false;

    this.material = createVoxelSilhouetteShadowMaterial({
      baseOpacity: preset.shadowOpacity,
      penumbraSoftness: preset.penumbraSoftness,
      ...options.materialOptions,
      maxExtrudeDist:
        options.materialOptions?.maxExtrudeDist ?? this.maxRayDistance * this.voxelScale,
    });

    this.geometry = new BufferGeometry();
    this.geometry.setAttribute('position', new BufferAttribute(new Float32Array(0), 3));
    this.geometry.setAttribute('normal', new BufferAttribute(new Float32Array(0), 3));
    this.geometry.setAttribute('extrudeDist', new BufferAttribute(new Float32Array(0), 1));
    this.geometry.setIndex(new BufferAttribute(new Uint16Array(0), 1));

    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.name = 'VoxelSilhouetteShadows';
    this.mesh.frustumCulled = false;
    this.mesh.visible = this._enabled;
  }

  public get enabled(): boolean {
    return this._enabled;
  }

  public set enabled(value: boolean) {
    const next = Boolean(value);
    if (this._enabled === next) return;
    this._enabled = next;
    this.mesh.visible = next && this.vertexCount > 0;
  }

  public get presetId(): VoxelGraphicsPresetId {
    return this._presetId;
  }

  public get sliceCount(): number {
    return this._slices.size;
  }

  public get dirtySliceCount(): number {
    return this._dirtySliceKeys.size;
  }

  public get pendingVoxelQueueSize(): number {
    return this._deferredBreakQueue.length;
  }

  /**
   * Applies a graphics quality preset (`'low' | 'balanced' | 'high'`) or custom preset object,
   * toggling silhouette shadows and tuning ray reach, penumbra softness, and sun threshold.
   */
  public applyGraphicsPreset(presetOrId: VoxelGraphicsPresetId | VoxelGraphicsPreset): void {
    const preset =
      typeof presetOrId === 'string' ? VOXEL_GRAPHICS_PRESETS[presetOrId] : presetOrId;
    if (!preset) return;

    const prevMaxRay = this.maxRayDistance;
    this._presetId = preset.id;
    this._enabled = preset.silhouetteShadows;
    this.maxRayDistance = preset.maxRayDistance;
    this.sunAngleThreshold = preset.sunAngleThreshold;

    this.material.uniforms.uBaseOpacity.value = preset.shadowOpacity;
    this.material.uniforms.uPenumbraSoftness.value = preset.penumbraSoftness;
    this.material.uniforms.uMaxExtrudeDist.value = Math.max(
      0.01,
      this.maxRayDistance * this.voxelScale,
    );
    this.material.uniformsNeedUpdate = true;

    if (!this._enabled) {
      this.mesh.visible = false;
      return;
    }

    if (prevMaxRay !== this.maxRayDistance || !this._hasBuiltOnce) {
      this.markAllSlicesDirty();
    }
    this.mesh.visible = this.vertexCount > 0;
  }

  /**
   * Registers or updates a shadow slice region (e.g. a chunk or sub-chunk) and marks it dirty.
   */
  public registerSlice(key: string | number, bounds: ShadowSliceBounds): void {
    const strKey = String(key);
    const existing = this._slices.get(strKey);
    if (existing) {
      existing.bounds = { ...bounds };
    } else {
      this._slices.set(strKey, {
        key: strKey,
        bounds: { ...bounds },
        edges: [],
        quads: [],
        positions: new Float32Array(0),
        normals: new Float32Array(0),
        extrudeDists: new Float32Array(0),
        indices: new Uint32Array(0),
        vertexCount: 0,
        indexCount: 0,
      });
    }
    this._dirtySliceKeys.add(strKey);
  }

  /**
   * Removes a registered shadow slice and schedules a single-draw-call mesh re-merge.
   */
  public removeSlice(key: string | number): boolean {
    const strKey = String(key);
    this._dirtySliceKeys.delete(strKey);
    const existed = this._slices.delete(strKey);
    if (existed) {
      this._meshMergeDirty = true;
    }
    return existed;
  }

  /**
   * Clears all slices and deferred queues.
   */
  public clearSlices(): void {
    this._slices.clear();
    this._dirtySliceKeys.clear();
    this._deferredBreakQueue.length = 0;
    this._meshMergeDirty = true;
    this._mergeAllSlices();
  }

  /**
   * Enqueues a modified or broken voxel coordinate into the deferred breaking queue.
   * Affected shadow slices are only rebuilt on the next `update()` pass.
   */
  public queueVoxelEdit(vx: number, vy: number, vz: number): void {
    this._deferredBreakQueue.push({
      x: Math.floor(vx),
      y: Math.floor(vy),
      z: Math.floor(vz),
    });
  }

  /** Alias for `queueVoxelEdit` matching deferred breaking queue nomenclature. */
  public enqueueBrokenVoxel(vx: number, vy: number, vz: number): void {
    this.queueVoxelEdit(vx, vy, vz);
  }

  /**
   * Enqueues a batch of modified or broken voxel coordinates into the deferred breaking queue.
   */
  public queueVoxelModifications(
    edits: ReadonlyArray<{ x: number; y: number; z: number }>,
  ): void {
    for (let i = 0; i < edits.length; i++) {
      const e = edits[i];
      this.queueVoxelEdit(e.x, e.y, e.z);
    }
  }

  /**
   * Marks an axis-aligned voxel bounding box dirty by queueing its overlapping shadow slices.
   */
  public markRegionDirty(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
  ): void {
    if (this._slices.size === 0) {
      const sx0 = Math.floor(minX / this.sliceSize);
      const sy0 = Math.floor(minY / this.sliceHeight);
      const sz0 = Math.floor(minZ / this.sliceSize);
      const sx1 = Math.floor(maxX / this.sliceSize);
      const sy1 = Math.floor(maxY / this.sliceHeight);
      const sz1 = Math.floor(maxZ / this.sliceSize);
      for (let sy = sy0; sy <= sy1; sy++) {
        for (let sz = sz0; sz <= sz1; sz++) {
          for (let sx = sx0; sx <= sx1; sx++) {
            this._ensureAutoSlice(sx, sy, sz);
          }
        }
      }
      return;
    }

    for (const [key, slice] of this._slices) {
      const b = slice.bounds;
      const bMaxX = b.originX + b.sizeX;
      const bMaxY = b.originY + b.sizeY;
      const bMaxZ = b.originZ + b.sizeZ;
      if (
        maxX >= b.originX - 1 &&
        minX <= bMaxX + 1 &&
        maxY >= b.originY - 1 &&
        minY <= bMaxY + 1 &&
        maxZ >= b.originZ - 1 &&
        minZ <= bMaxZ + 1
      ) {
        this._dirtySliceKeys.add(key);
      }
    }
  }

  /**
   * Drains modified/broken voxels from a `VoxelWorld`'s `voxelDestroyedEvents` and
   * `chunkPendingRemovals` into the deferred shadow breaking queue.
   */
  public syncFromVoxelWorld(world: VoxelWorld): number {
    let queued = 0;
    for (let i = 0; i < world.voxelDestroyedEvents.length; i++) {
      const ev = world.voxelDestroyedEvents[i];
      this.queueVoxelEdit(ev.worldX, ev.worldY, ev.worldZ);
      queued++;
    }

    const cxSize = world.chunkX;
    const czSize = world.chunkZ;
    const strideY = cxSize * czSize;
    for (let slot = 0; slot < world.maxChunks; slot++) {
      if (world.chunkIds[slot] === -1) continue;
      const pending = world.chunkPendingRemovals[slot];
      if (pending && pending.size > 0) {
        const ox = world.chunkWorldX[slot];
        const oy = world.chunkWorldY[slot];
        const oz = world.chunkWorldZ[slot];
        for (const linearIdx of pending.keys()) {
          const ly = Math.floor(linearIdx / strideY);
          const rem = linearIdx - ly * strideY;
          const lz = Math.floor(rem / cxSize);
          const lx = rem - lz * cxSize;
          this.queueVoxelEdit(ox + lx, oy + ly, oz + lz);
          queued++;
        }
      }
    }
    return queued;
  }

  /**
   * Marks all registered shadow slices dirty.
   */
  public markAllSlicesDirty(): void {
    for (const key of this._slices.keys()) {
      this._dirtySliceKeys.add(key);
    }
  }

  /**
   * Event-driven update:
   * - Checks if `sunDirection` rotated past `sunAngleThreshold`.
   * - Drains the deferred voxel breaking/modification queue to mark only affected slices dirty.
   * - Rebuilds dirty slices and re-merges the single-draw-call shadow `Mesh` ONLY when needed.
   * - Returns `true` if any shadow geometry was rebuilt this call, or `false` (zero CPU/GPU work) when static.
   */
  public update(nextSunDirection?: Vector3Like): boolean {
    this.rebuildsLastUpdate = 0;
    if (!this._enabled) {
      this.mesh.visible = false;
      return false;
    }

    if (nextSunDirection) {
      const len = Math.hypot(nextSunDirection.x, nextSunDirection.y, nextSunDirection.z);
      if (len > 1e-6) {
        this.sunDirection.set(
          nextSunDirection.x / len,
          nextSunDirection.y / len,
          nextSunDirection.z / len,
        );
      }
    }

    // 1. Check if sun angle changed past threshold
    if (!this._hasBuiltOnce) {
      this.markAllSlicesDirty();
    } else {
      const dot = Math.max(
        -1,
        Math.min(1, this.sunDirection.dot(this._lastBuiltSunDir)),
      );
      const angleDelta = Math.acos(dot);
      if (angleDelta > this.sunAngleThreshold) {
        this.markAllSlicesDirty();
      }
    }

    // 2. Drain deferred voxel breaking / modification queue
    if (this._deferredBreakQueue.length > 0) {
      this._drainDeferredBreakQueue();
    }

    // 3. Fast exit: zero per-frame CPU/GPU overhead when static!
    if (this._dirtySliceKeys.size === 0 && !this._meshMergeDirty) {
      return false;
    }

    // 4. Rebuild dirty slices (up to maxSlicesPerUpdate budget)
    let rebuiltCount = 0;
    for (const key of this._dirtySliceKeys) {
      this._dirtySliceKeys.delete(key);
      const slice = this._slices.get(key);
      if (!slice) continue;
      this._rebuildSlice(slice);
      rebuiltCount++;
      this._meshMergeDirty = true;
      if (rebuiltCount >= this.maxSlicesPerUpdate) {
        break;
      }
    }

    if (this._dirtySliceKeys.size === 0) {
      this._lastBuiltSunDir.copy(this.sunDirection);
      this._hasBuiltOnce = true;
    }

    if (this._meshMergeDirty) {
      this._mergeAllSlices();
      this._meshMergeDirty = false;
    }

    this.rebuildsLastUpdate = rebuiltCount;
    this.totalRebuilds += rebuiltCount;
    return rebuiltCount > 0;
  }

  /**
   * Returns all currently active merged silhouette edges across all slices.
   */
  public getSilhouetteEdges(): SilhouetteEdgeSegment[] {
    const out: SilhouetteEdgeSegment[] = [];
    for (const slice of this._slices.values()) {
      for (let i = 0; i < slice.edges.length; i++) {
        out.push(slice.edges[i]);
      }
    }
    return out;
  }

  /**
   * Returns all currently projected shadow quads across all slices.
   */
  public getProjectedQuads(): ProjectedShadowQuad[] {
    const out: ProjectedShadowQuad[] = [];
    for (const slice of this._slices.values()) {
      for (let i = 0; i < slice.quads.length; i++) {
        out.push(slice.quads[i]);
      }
    }
    return out;
  }

  private _ensureAutoSlice(sx: number, sy: number, sz: number): void {
    const key = `${sx},${sy},${sz}`;
    if (!this._slices.has(key)) {
      this.registerSlice(key, {
        originX: sx * this.sliceSize,
        originY: sy * this.sliceHeight,
        originZ: sz * this.sliceSize,
        sizeX: this.sliceSize,
        sizeY: this.sliceHeight,
        sizeZ: this.sliceSize,
      });
    } else {
      this._dirtySliceKeys.add(key);
    }
  }

  private _drainDeferredBreakQueue(): void {
    while (this._deferredBreakQueue.length > 0) {
      const v = this._deferredBreakQueue.pop()!;

      if (this._slices.size === 0) {
        const sx = Math.floor(v.x / this.sliceSize);
        const sy = Math.floor(v.y / this.sliceHeight);
        const sz = Math.floor(v.z / this.sliceSize);
        this._ensureAutoSlice(sx, sy, sz);
        continue;
      }

      for (const [key, slice] of this._slices) {
        if (this._dirtySliceKeys.has(key)) continue;
        const b = slice.bounds;
        if (
          v.x >= b.originX - 1 &&
          v.x <= b.originX + b.sizeX &&
          v.y >= b.originY - 1 &&
          v.y <= b.originY + b.sizeY &&
          v.z >= b.originZ - 1 &&
          v.z <= b.originZ + b.sizeZ
        ) {
          this._dirtySliceKeys.add(key);
        }
      }
    }
  }

  private _rebuildSlice(slice: ShadowSliceRecord): void {
    const edges = detectSilhouetteEdges({
      ...slice.bounds,
      getVoxel: this.getVoxel,
      isSolid: this.isSolid,
      sunDirection: this.sunDirection,
      minCasterY: this.minCasterY,
    });

    const quads = projectSilhouetteEdges({
      edges,
      sunDirection: this.sunDirection,
      getVoxel: this.getVoxel,
      isSolid: this.isSolid,
      maxRayDistance: this.maxRayDistance,
      voxelScale: this.voxelScale,
      worldOffset: this.worldOffset,
      flattenCasterToGround: this.flattenCasterToGround,
    });

    slice.edges = edges;
    slice.quads = quads;

    const qCount = quads.length;
    const vCount = qCount * 4;
    const iCount = qCount * 6;

    if (slice.positions.length < vCount * 3) {
      slice.positions = new Float32Array(vCount * 3);
      slice.normals = new Float32Array(vCount * 3);
      slice.extrudeDists = new Float32Array(vCount);
      slice.indices = new Uint32Array(iCount);
    }

    const pos = slice.positions;
    const norm = slice.normals;
    const ext = slice.extrudeDists;
    const idx = slice.indices;

    for (let q = 0; q < qCount; q++) {
      const quad = quads[q];
      const vBase = q * 4;
      const pBase = vBase * 3;
      const iBase = q * 6;

      // Vertex 0: casterStart (extrudeDist = 0)
      pos[pBase] = quad.casterStart.x;
      pos[pBase + 1] = quad.casterStart.y;
      pos[pBase + 2] = quad.casterStart.z;
      ext[vBase] = 0;

      // Vertex 1: casterEnd (extrudeDist = 0)
      pos[pBase + 3] = quad.casterEnd.x;
      pos[pBase + 4] = quad.casterEnd.y;
      pos[pBase + 5] = quad.casterEnd.z;
      ext[vBase + 1] = 0;

      // Vertex 2: groundEnd (extrudeDist = extrudeDistEnd)
      pos[pBase + 6] = quad.groundEnd.x;
      pos[pBase + 7] = quad.groundEnd.y;
      pos[pBase + 8] = quad.groundEnd.z;
      ext[vBase + 2] = quad.extrudeDistEnd;

      // Vertex 3: groundStart (extrudeDist = extrudeDistStart)
      pos[pBase + 9] = quad.groundStart.x;
      pos[pBase + 10] = quad.groundStart.y;
      pos[pBase + 11] = quad.groundStart.z;
      ext[vBase + 3] = quad.extrudeDistStart;

      // Compute quad face normal
      const ux = quad.casterEnd.x - quad.casterStart.x;
      const uy = quad.casterEnd.y - quad.casterStart.y;
      const uz = quad.casterEnd.z - quad.casterStart.z;
      const vx = quad.groundStart.x - quad.casterStart.x;
      const vy = quad.groundStart.y - quad.casterStart.y;
      const vz = quad.groundStart.z - quad.casterStart.z;

      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen > 1e-6) {
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
      } else {
        nx = 0;
        ny = 1;
        nz = 0;
      }

      for (let k = 0; k < 4; k++) {
        const nk = pBase + k * 3;
        norm[nk] = nx;
        norm[nk + 1] = ny;
        norm[nk + 2] = nz;
      }

      idx[iBase] = vBase;
      idx[iBase + 1] = vBase + 1;
      idx[iBase + 2] = vBase + 2;
      idx[iBase + 3] = vBase;
      idx[iBase + 4] = vBase + 2;
      idx[iBase + 5] = vBase + 3;
    }

    slice.vertexCount = vCount;
    slice.indexCount = iCount;
  }

  private _mergeAllSlices(): void {
    let totalVertices = 0;
    let totalIndices = 0;
    let totalEdges = 0;
    let totalQuads = 0;

    for (const slice of this._slices.values()) {
      totalVertices += slice.vertexCount;
      totalIndices += slice.indexCount;
      totalEdges += slice.edges.length;
      totalQuads += slice.quads.length;
    }

    this.mergedEdgeCount = totalEdges;
    this.quadCount = totalQuads;
    this.vertexCount = totalVertices;

    const mergedPos = new Float32Array(totalVertices * 3);
    const mergedNorm = new Float32Array(totalVertices * 3);
    const mergedExt = new Float32Array(totalVertices);
    const useUint32 = totalVertices > 65535;
    const mergedIdx = useUint32
      ? new Uint32Array(totalIndices)
      : new Uint16Array(totalIndices);

    let vOffset = 0;
    let iOffset = 0;

    for (const slice of this._slices.values()) {
      if (slice.vertexCount === 0) continue;
      const vCount = slice.vertexCount;
      const iCount = slice.indexCount;

      mergedPos.set(slice.positions.subarray(0, vCount * 3), vOffset * 3);
      mergedNorm.set(slice.normals.subarray(0, vCount * 3), vOffset * 3);
      mergedExt.set(slice.extrudeDists.subarray(0, vCount), vOffset);

      const srcIdx = slice.indices;
      for (let i = 0; i < iCount; i++) {
        mergedIdx[iOffset + i] = srcIdx[i] + vOffset;
      }

      vOffset += vCount;
      iOffset += iCount;
    }

    this.geometry.setAttribute('position', new BufferAttribute(mergedPos, 3));
    this.geometry.setAttribute('normal', new BufferAttribute(mergedNorm, 3));
    this.geometry.setAttribute('extrudeDist', new BufferAttribute(mergedExt, 1));
    this.geometry.setIndex(new BufferAttribute(mergedIdx, 1));
    this.geometry.setDrawRange(0, totalIndices);

    this.mesh.visible = this._enabled && totalIndices > 0;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this._slices.clear();
    this._dirtySliceKeys.clear();
    this._deferredBreakQueue.length = 0;
  }
}
