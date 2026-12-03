import { Color, Vector3, type ColorRepresentation, type Vector3Like } from '../math/index.js';
import { BufferAttribute } from '../core/BufferAttribute.js';
import { BufferGeometry } from '../core/BufferGeometry.js';
import { Group } from '../core/Group.js';
import { Mesh } from '../core/Mesh.js';
import { AdditiveBlending, DoubleSide } from '../core/constants.js';
import { ShaderMaterial } from '../materials/ShaderMaterial.js';
import type { VoxelWorld } from '../world/VoxelWorld.js';
import { raycastVoxels } from './VoxelMesher.js';
import {
  VOXEL_GRAPHICS_PRESETS,
  type ShadowSliceBounds,
  type VoxelGraphicsPreset,
  type VoxelGraphicsPresetId,
} from './VoxelSilhouetteShadows.js';

export const GOD_RAY_SHAFT_VERTEX_SHADER = `
attribute float extrudeDist;

varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vWorldPos;
varying vec3 vColor;
varying vec2 vUv;
varying float vExtrudeDist;
varying float vFogDepth;

void main() {
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPosition.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vViewDir = cameraPosition - worldPosition.xyz;
  vColor = color;
  vUv = uv;
  vExtrudeDist = extrudeDist;

  vec4 mvPosition = viewMatrix * worldPosition;
  vFogDepth = -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
}
`;

export const GOD_RAY_SHAFT_FRAGMENT_SHADER = `
uniform float uTime;
uniform float uShaftIntensity;
uniform float uMaxShaftDistance;
uniform float uFresnelPower;
uniform float uDustIntensity;
uniform float uFogEnabled;
uniform float uFogNear;
uniform float uFogFar;

varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vWorldPos;
varying vec3 vColor;
varying vec2 vUv;
varying float vExtrudeDist;
varying float vFogDepth;

void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vViewDir);

  // View-angle Fresnel edge fade so beams soften smoothly at grazing angles
  float viewDot = abs(dot(N, V));
  float fresnelFade = pow(clamp(viewDot, 0.0, 1.0), max(0.25, uFresnelPower));

  // Lateral edge fade across shaft width (vUv.x in 0..1)
  float edgeSoftness = smoothstep(0.0, 0.18, vUv.x) * (1.0 - smoothstep(0.82, 1.0, vUv.x));
  edgeSoftness = mix(0.45, 1.0, edgeSoftness);

  // Distance attenuation along the sunbeam ray
  float normDist = clamp(vExtrudeDist / max(0.001, uMaxShaftDistance), 0.0, 1.0);
  float distAtten = (1.0 - 0.72 * normDist) * (1.0 - smoothstep(0.75, 1.0, normDist));

  // Subtle animated 3D dust-mote shimmer driven by uTime
  float dustPhaseA = sin(vWorldPos.x * 5.8 + uTime * 1.15) *
                     cos(vWorldPos.y * 7.4 - uTime * 0.85) *
                     sin(vWorldPos.z * 6.1 + uTime * 0.95);
  float dustPhaseB = sin((vWorldPos.x + vWorldPos.z) * 11.2 - uTime * 1.65) *
                     cos(vWorldPos.y * 13.5 + uTime * 1.25);
  float dustMotes = 1.0 + uDustIntensity * (0.65 * dustPhaseA + 0.35 * dustPhaseB);

  float alpha = uShaftIntensity * fresnelFade * edgeSoftness * distAtten * max(0.2, dustMotes);

  if (uFogEnabled > 0.5) {
    float fogFactor = clamp((vFogDepth - uFogNear) / max(1.0, uFogFar - uFogNear), 0.0, 1.0);
    alpha *= (1.0 - fogFactor);
  }

  if (alpha < 0.003) discard;
  gl_FragColor = vec4(vColor * (1.0 + 0.15 * max(0.0, dustPhaseB)), clamp(alpha, 0.0, 1.0));
}
`;

export const GI_BOUNCE_PATCH_VERTEX_SHADER = `
attribute float bounceRole;

varying vec3 vColor;
varying vec2 vUv;
varying float vBounceRole;
varying float vFogDepth;

void main() {
  vColor = color;
  vUv = uv;
  vBounceRole = bounceRole;

  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vec4 mvPosition = viewMatrix * worldPosition;
  vFogDepth = -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
}
`;

export const GI_BOUNCE_PATCH_FRAGMENT_SHADER = `
uniform float uTime;
uniform float uPatchIntensity;
uniform float uBounceIntensity;
uniform float uFogEnabled;
uniform float uFogNear;
uniform float uFogFar;

varying vec3 vColor;
varying vec2 vUv;
varying float vBounceRole;
varying float vFogDepth;

void main() {
  vec2 centered = vUv * 2.0 - 1.0;
  float radial = length(centered);

  float alpha;
  if (vBounceRole < 0.5) {
    // Role 0: Projected floor/wall colored light patch with soft penumbra border
    float borderFade = (1.0 - smoothstep(0.62, 1.0, abs(centered.x))) *
                       (1.0 - smoothstep(0.62, 1.0, abs(centered.y)));
    alpha = uPatchIntensity * mix(0.25, 1.0, borderFade);
  } else {
    // Role 1: Upward-facing 1-bounce fake GI card illuminating adjacent shaded interior walls
    float giFalloff = 1.0 - smoothstep(0.0, 1.0, radial);
    float subtlePulse = 1.0 + 0.04 * sin(uTime * 1.4);
    alpha = uBounceIntensity * giFalloff * giFalloff * subtlePulse;
  }

  if (uFogEnabled > 0.5) {
    float fogFactor = clamp((vFogDepth - uFogNear) / max(1.0, uFogFar - uFogNear), 0.0, 1.0);
    alpha *= (1.0 - fogFactor);
  }

  if (alpha < 0.003) discard;
  gl_FragColor = vec4(vColor, clamp(alpha, 0.0, 1.0));
}
`;

export interface GodRayShaftMaterialOptions {
  shaftIntensity?: number;
  maxShaftDistance?: number;
  fresnelPower?: number;
  dustIntensity?: number;
  fogEnabled?: boolean;
  fogNear?: number;
  fogFar?: number;
}

export function createGodRayShaftMaterial(
  options: GodRayShaftMaterialOptions = {},
): ShaderMaterial {
  return new ShaderMaterial({
    name: 'GodRayShaftMaterial',
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: AdditiveBlending,
    side: DoubleSide,
    uniforms: {
      uTime: { value: 0.0 },
      uShaftIntensity: { value: options.shaftIntensity ?? 0.36 },
      uMaxShaftDistance: { value: Math.max(0.01, options.maxShaftDistance ?? 24.0) },
      uFresnelPower: { value: options.fresnelPower ?? 1.55 },
      uDustIntensity: { value: options.dustIntensity ?? 0.25 },
      uFogEnabled: { value: options.fogEnabled ? 1.0 : 0.0 },
      uFogNear: { value: options.fogNear ?? 60.0 },
      uFogFar: { value: options.fogFar ?? 320.0 },
    },
    vertexShader: GOD_RAY_SHAFT_VERTEX_SHADER,
    fragmentShader: GOD_RAY_SHAFT_FRAGMENT_SHADER,
  });
}

export interface BouncePatchMaterialOptions {
  patchIntensity?: number;
  bounceIntensity?: number;
  fogEnabled?: boolean;
  fogNear?: number;
  fogFar?: number;
  polygonOffsetFactor?: number;
  polygonOffsetUnits?: number;
}

export function createBouncePatchMaterial(
  options: BouncePatchMaterialOptions = {},
): ShaderMaterial {
  return new ShaderMaterial({
    name: 'SilhouetteBouncePatchMaterial',
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: options.polygonOffsetFactor ?? -2,
    polygonOffsetUnits: options.polygonOffsetUnits ?? -3,
    side: DoubleSide,
    uniforms: {
      uTime: { value: 0.0 },
      uPatchIntensity: { value: options.patchIntensity ?? 0.42 },
      uBounceIntensity: { value: options.bounceIntensity ?? 0.22 },
      uFogEnabled: { value: options.fogEnabled ? 1.0 : 0.0 },
      uFogNear: { value: options.fogNear ?? 60.0 },
      uFogFar: { value: options.fogFar ?? 320.0 },
    },
    vertexShader: GI_BOUNCE_PATCH_VERTEX_SHADER,
    fragmentShader: GI_BOUNCE_PATCH_FRAGMENT_SHADER,
  });
}

/**
 * Dedicated Mesh wrapper for extruded volumetric sunbeam shafts (`depthWrite: false`, additive blending).
 */
export class GodRayShaftMesh extends Mesh {
  readonly isGodRayShaftMesh = true;

  constructor(geometry: BufferGeometry, material: ShaderMaterial) {
    super(geometry, material);
    this.name = 'GodRayShaftMesh';
    this.frustumCulled = false;
  }
}

export type OpeningKind = 'breach' | 'doorway' | 'translucent';

export interface DetectedVoxelOpeningCell {
  vx: number;
  vy: number;
  vz: number;
  kind: OpeningKind;
  /** Outward sun-facing opening normal: `(0,1,0)` for roof holes, `(±1,0,0)` or `(0,0,±1)` for walls. */
  normal: Vector3;
  /** Inherited RGB light color (warm sunlight for open holes, stained-glass/crystal tint for translucent blocks). */
  color: Color;
  blockId: number;
}

export interface OpeningPerimeterEdgeSegment {
  /** Axis along which the perimeter edge runs: 0 = X, 1 = Y, 2 = Z. */
  axis: 0 | 1 | 2;
  /** Start point on the interior aperture plane in voxel grid coordinates. */
  start: Vector3;
  /** End point on the interior aperture plane in voxel grid coordinates. */
  end: Vector3;
  /** Outward sun-facing normal of the opening plane. */
  openingNormal: Vector3;
  /** Inward vector in the opening plane pointing from the rim edge into the opening interior. */
  inwardNormal: Vector3;
  /** Light color inherited from the opening cell. */
  color: Color;
  kind: OpeningKind;
  mergedUnitCount: number;
}

export interface ProjectedSunbeamShaftQuad {
  openingStart: Vector3;
  openingEnd: Vector3;
  floorStart: Vector3;
  floorEnd: Vector3;
  extrudeDistStart: number;
  extrudeDistEnd: number;
  color: Color;
  kind: OpeningKind;
}

export interface ProjectedLightPatch {
  /** 4 corners of the projected sunlit floor/wall patch in world coordinates. */
  corners: [Vector3, Vector3, Vector3, Vector3];
  /** Center of the sunlit floor/wall patch in world coordinates. */
  center: Vector3;
  /** Surface normal of the hit floor/wall. */
  surfaceNormal: Vector3;
  /** Tinted light color (stained glass or warm sunlight). */
  color: Color;
  /** Average ray travel distance from opening to floor patch in world units. */
  travelDistance: number;
  kind: OpeningKind;
}

export interface FakeGIBounceCard {
  /** 4 corners of the upward-facing 1-bounce GI card in world coordinates. */
  corners: [Vector3, Vector3, Vector3, Vector3];
  /** Center of the bounce card in world coordinates. */
  center: Vector3;
  /** Upward-biased bounce normal (`(0, 1, 0)`). */
  normal: Vector3;
  /** Soft bounce light color illuminating adjacent shaded interior walls. */
  color: Color;
  /** Radius of the bounce card in world units. */
  radius: number;
}

export interface DetectOpeningSilhouettesOptions extends ShadowSliceBounds {
  getVoxel: (vx: number, vy: number, vz: number) => number;
  sunDirection: Vector3Like;
  /** Returns true if a block ID is opaque/solid (stops light). Default: `id !== 0 && !isTranslucent(id)`. */
  isOpaque?: (blockId: number) => boolean;
  /** Returns true if a block ID is translucent/stained-glass/crystal (transmits colored light). */
  isTranslucent?: (blockId: number) => boolean;
  /** Returns the transmitted tint color for a translucent block ID. */
  getTranslucentColor?: (blockId: number, vx: number, vy: number, vz: number) => ColorRepresentation;
  /** Default warm sun color for open roof breaches and doorways (default: `0xfff3d1`). */
  sunColor?: ColorRepresentation;
  /** Maximum horizontal/vertical span in voxels to search for enclosing roof/wall framing (default: `6`). */
  maxOpeningSpan?: number;
}

export interface DetectedOpeningsResult {
  cells: DetectedVoxelOpeningCell[];
  perimeterEdges: OpeningPerimeterEdgeSegment[];
}

interface RawPerimeterEdge {
  axis: 0 | 1 | 2;
  c1: number;
  c2: number;
  u0: number;
  u1: number;
  openNx: number;
  openNy: number;
  openNz: number;
  inNx: number;
  inNy: number;
  inNz: number;
  r: number;
  g: number;
  b: number;
  colorHex: number;
  kind: OpeningKind;
}

function hasOpaqueInDirection(
  vx: number,
  vy: number,
  vz: number,
  dx: number,
  dy: number,
  dz: number,
  maxSpan: number,
  getVoxel: (x: number, y: number, z: number) => number,
  isOpaque: (id: number) => boolean,
): boolean {
  for (let k = 1; k <= maxSpan; k++) {
    if (isOpaque(getVoxel(vx + dx * k, vy + dy * k, vz + dz * k))) {
      return true;
    }
  }
  return false;
}

function isRoofRimInDirection(
  vx: number,
  vy: number,
  vz: number,
  dx: number,
  dz: number,
  maxSpan: number,
  getVoxel: (x: number, y: number, z: number) => number,
  isOpaque: (id: number) => boolean,
): boolean {
  for (let k = 1; k <= maxSpan; k++) {
    const rx = vx + dx * k;
    const rz = vz + dz * k;
    if (isOpaque(getVoxel(rx, vy, rz))) {
      // A roof slab block has open sky/air above (vy + 1) and hollow room interior below (vy - 1)
      return !isOpaque(getVoxel(rx, vy + 1, rz)) && !isOpaque(getVoxel(rx, vy - 1, rz));
    }
  }
  return false;
}

function hasExteriorWallJambInDirection(
  vx: number,
  vy: number,
  vz: number,
  tx: number,
  tz: number,
  nx: number,
  nz: number,
  maxSpan: number,
  getVoxel: (x: number, y: number, z: number) => number,
  isOpaque: (id: number) => boolean,
): boolean {
  for (let k = 1; k <= maxSpan; k++) {
    const jx = vx + tx * k;
    const jz = vz + tz * k;
    if (isOpaque(getVoxel(jx, vy, jz))) {
      // Wall jamb must have open exterior air on +N side and hollow room air on -N side
      return (
        !isOpaque(getVoxel(jx + nx, vy, jz + nz)) &&
        !isOpaque(getVoxel(jx - nx, vy, jz - nz))
      );
    }
  }
  return false;
}

/**
 * Step 1: Detects enclosed/semi-enclosed roof breaches, doorways/windows, and translucent/stained-glass
 * openings facing `sunDirection`, and extracts their collinear-merged perimeter silhouette edges.
 */
export function detectOpeningSilhouettes(
  options: DetectOpeningSilhouettesOptions,
): DetectedOpeningsResult {
  const { originX, originY, originZ, sizeX, sizeY, sizeZ, getVoxel } = options;
  const isTranslucent = options.isTranslucent ?? ((id: number) => id === 6);
  const isOpaque =
    options.isOpaque ?? ((id: number) => id !== 0 && !isTranslucent(id));
  const getTranslucentColor =
    options.getTranslucentColor ??
    ((id: number) => (id === 6 ? 0xf59e0b : 0x38bdf8));
  const sunColor = new Color(options.sunColor ?? 0xfff3d1);
  const maxSpan = Math.max(1, Math.floor(options.maxOpeningSpan ?? 6));

  const sLen = Math.hypot(
    options.sunDirection.x,
    options.sunDirection.y,
    options.sunDirection.z,
  );
  if (sLen < 1e-6) {
    return { cells: [], perimeterEdges: [] };
  }
  const sx = options.sunDirection.x / sLen;
  const sy = options.sunDirection.y / sLen;
  const sz = options.sunDirection.z / sLen;

  const cells: DetectedVoxelOpeningCell[] = [];
  // Map of `"nx,ny,nz:vx,vy,vz"` -> DetectedVoxelOpeningCell for O(1) perimeter neighbor lookup
  const cellMap = new Map<string, DetectedVoxelOpeningCell>();

  const maxX = originX + sizeX;
  const maxY = originY + sizeY;
  const maxZ = originZ + sizeZ;

  for (let vy = originY; vy < maxY; vy++) {
    for (let vz = originZ; vz < maxZ; vz++) {
      for (let vx = originX; vx < maxX; vx++) {
        const id = getVoxel(vx, vy, vz);
        if (isOpaque(id)) continue;

        const translucent = isTranslucent(id);

        if (translucent) {
          const tint = new Color(getTranslucentColor(id, vx, vy, vz));
          // Check top face (+Y) if sun is above horizon
          if (
            sy > 0.05 &&
            !isOpaque(getVoxel(vx, vy + 1, vz)) &&
            !isOpaque(getVoxel(vx, vy - 1, vz))
          ) {
            const cell: DetectedVoxelOpeningCell = {
              vx,
              vy,
              vz,
              kind: 'translucent',
              normal: new Vector3(0, 1, 0),
              color: tint.clone(),
              blockId: id,
            };
            cells.push(cell);
            cellMap.set(`0,1,0:${vx},${vy},${vz}`, cell);
            continue;
          }

          // Check sun-facing vertical wall faces (±X, ±Z)
          const wallDirs: [number, number, number][] = [
            [1, 0, 0],
            [-1, 0, 0],
            [0, 0, 1],
            [0, 0, -1],
          ];
          for (let d = 0; d < wallDirs.length; d++) {
            const [nx, ny, nz] = wallDirs[d];
            if (nx * sx + nz * sz <= 0.05) continue;
            if (
              !isOpaque(getVoxel(vx + nx, vy, vz + nz)) &&
              !isOpaque(getVoxel(vx - nx, vy, vz - nz))
            ) {
              const cell: DetectedVoxelOpeningCell = {
                vx,
                vy,
                vz,
                kind: 'translucent',
                normal: new Vector3(nx, ny, nz),
                color: tint.clone(),
                blockId: id,
              };
              cells.push(cell);
              cellMap.set(`${nx},${ny},${nz}:${vx},${vy},${vz}`, cell);
              break;
            }
          }
          continue;
        }

        // Open air voxel: check if it is a roof breach (hole in ceiling/roof) or wall doorway/window
        // 1. Horizontal roof breach check (when sun is above horizon):
        //    Must be open to sky above (no ceiling block above within maxSpan) and have interior air below.
        if (
          sy > 0.1 &&
          !isOpaque(getVoxel(vx, vy - 1, vz)) &&
          !hasOpaqueInDirection(vx, vy, vz, 0, 1, 0, maxSpan, getVoxel, isOpaque)
        ) {
          const east = isRoofRimInDirection(vx, vy, vz, 1, 0, maxSpan, getVoxel, isOpaque);
          const west = isRoofRimInDirection(vx, vy, vz, -1, 0, maxSpan, getVoxel, isOpaque);
          const south = isRoofRimInDirection(vx, vy, vz, 0, 1, maxSpan, getVoxel, isOpaque);
          const north = isRoofRimInDirection(vx, vy, vz, 0, -1, maxSpan, getVoxel, isOpaque);

          if ((east && west) || (south && north)) {
            const cell: DetectedVoxelOpeningCell = {
              vx,
              vy,
              vz,
              kind: 'breach',
              normal: new Vector3(0, 1, 0),
              color: sunColor.clone(),
              blockId: 0,
            };
            cells.push(cell);
            cellMap.set(`0,1,0:${vx},${vy},${vz}`, cell);
            continue;
          }
        }

        // 2. Vertical wall doorway / window aperture check
        const wallConfigs: {
          nx: number;
          nz: number;
          tx: number;
          tz: number;
        }[] = [
          { nx: 1, nz: 0, tx: 0, tz: 1 },
          { nx: -1, nz: 0, tx: 0, tz: 1 },
          { nx: 0, nz: 1, tx: 1, tz: 0 },
          { nx: 0, nz: -1, tx: 1, tz: 0 },
        ];

        for (let w = 0; w < wallConfigs.length; w++) {
          const { nx, nz, tx, tz } = wallConfigs[w];
          if (nx * sx + nz * sz <= 0.12) continue;

          // Must have unblocked exterior air outside (+N) and interior air inside (-N)
          if (
            isOpaque(getVoxel(vx - nx, vy, vz - nz)) ||
            hasOpaqueInDirection(vx, vy, vz, nx, 0, nz, maxSpan, getVoxel, isOpaque)
          ) {
            continue;
          }

          // Must have a solid wall lintel above within maxSpan that borders exterior air on +N
          let hasExteriorLintel = false;
          for (let ky = 1; ky <= maxSpan; ky++) {
            if (isOpaque(getVoxel(vx, vy + ky, vz))) {
              if (!isOpaque(getVoxel(vx + nx, vy + ky, vz + nz))) {
                hasExteriorLintel = true;
              }
              break;
            }
          }
          if (!hasExteriorLintel) continue;

          const hasLeftJamb = hasExteriorWallJambInDirection(
            vx,
            vy,
            vz,
            -tx,
            -tz,
            nx,
            nz,
            maxSpan,
            getVoxel,
            isOpaque,
          );
          const hasRightJamb = hasExteriorWallJambInDirection(
            vx,
            vy,
            vz,
            tx,
            tz,
            nx,
            nz,
            maxSpan,
            getVoxel,
            isOpaque,
          );
          if (!hasLeftJamb || !hasRightJamb) continue;

          // Verify there is an interior ceiling behind (-N)
          const hasInteriorCeiling = hasOpaqueInDirection(
            vx - nx,
            vy,
            vz - nz,
            0,
            1,
            0,
            maxSpan,
            getVoxel,
            isOpaque,
          );
          if (!hasInteriorCeiling) continue;

          const cell: DetectedVoxelOpeningCell = {
            vx,
            vy,
            vz,
            kind: 'doorway',
            normal: new Vector3(nx, 0, nz),
            color: sunColor.clone(),
            blockId: 0,
          };
          cells.push(cell);
          cellMap.set(`${nx},0,${nz}:${vx},${vy},${vz}`, cell);
          break;
        }
      }
    }
  }

  if (cells.length === 0) {
    return { cells: [], perimeterEdges: [] };
  }

  // Extract unit perimeter edges for all detected opening cells
  const rawEdges: RawPerimeterEdge[] = [];

  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const { vx, vy, vz, normal, color, kind } = cell;
    const nx = normal.x;
    const ny = normal.y;
    const nz = normal.z;
    const nKey = `${nx},${ny},${nz}`;
    const colorHex = color.getHex();

    const sameNeighbor = (qx: number, qy: number, qz: number): boolean => {
      const nb = cellMap.get(`${nKey}:${qx},${qy},${qz}`);
      return nb !== undefined && nb.color.getHex() === colorHex;
    };

    if (ny === 1) {
      // Horizontal opening in XZ plane: emit perimeter edges on the interior plane y = vy
      const planeY = vy;
      // -X border (runs along Z at x = vx, inwardNormal = (+1, 0, 0))
      if (!sameNeighbor(vx - 1, vy, vz)) {
        rawEdges.push({
          axis: 2,
          c1: vx,
          c2: planeY,
          u0: vz,
          u1: vz + 1,
          openNx: 0,
          openNy: 1,
          openNz: 0,
          inNx: 1,
          inNy: 0,
          inNz: 0,
          r: color.r,
          g: color.g,
          b: color.b,
          colorHex,
          kind,
        });
      }
      // +X border (runs along Z at x = vx + 1, inwardNormal = (-1, 0, 0))
      if (!sameNeighbor(vx + 1, vy, vz)) {
        rawEdges.push({
          axis: 2,
          c1: vx + 1,
          c2: planeY,
          u0: vz,
          u1: vz + 1,
          openNx: 0,
          openNy: 1,
          openNz: 0,
          inNx: -1,
          inNy: 0,
          inNz: 0,
          r: color.r,
          g: color.g,
          b: color.b,
          colorHex,
          kind,
        });
      }
      // -Z border (runs along X at z = vz, inwardNormal = (0, 0, +1))
      if (!sameNeighbor(vx, vy, vz - 1)) {
        rawEdges.push({
          axis: 0,
          c1: planeY,
          c2: vz,
          u0: vx,
          u1: vx + 1,
          openNx: 0,
          openNy: 1,
          openNz: 0,
          inNx: 0,
          inNy: 0,
          inNz: 1,
          r: color.r,
          g: color.g,
          b: color.b,
          colorHex,
          kind,
        });
      }
      // +Z border (runs along X at z = vz + 1, inwardNormal = (0, 0, -1))
      if (!sameNeighbor(vx, vy, vz + 1)) {
        rawEdges.push({
          axis: 0,
          c1: planeY,
          c2: vz + 1,
          u0: vx,
          u1: vx + 1,
          openNx: 0,
          openNy: 1,
          openNz: 0,
          inNx: 0,
          inNy: 0,
          inNz: -1,
          r: color.r,
          g: color.g,
          b: color.b,
          colorHex,
          kind,
        });
      }
    } else if (nx !== 0) {
      // Vertical wall opening in YZ plane: interior plane at x = (nx > 0 ? vx : vx + 1)
      const planeX = nx > 0 ? vx : vx + 1;
      // -Y border (runs along Z at y = vy, inwardNormal = (0, +1, 0))
      if (!sameNeighbor(vx, vy - 1, vz)) {
        rawEdges.push({
          axis: 2,
          c1: planeX,
          c2: vy,
          u0: vz,
          u1: vz + 1,
          openNx: nx,
          openNy: 0,
          openNz: 0,
          inNx: 0,
          inNy: 1,
          inNz: 0,
          r: color.r,
          g: color.g,
          b: color.b,
          colorHex,
          kind,
        });
      }
      // +Y border (runs along Z at y = vy + 1, inwardNormal = (0, -1, 0))
      if (!sameNeighbor(vx, vy + 1, vz)) {
        rawEdges.push({
          axis: 2,
          c1: planeX,
          c2: vy + 1,
          u0: vz,
          u1: vz + 1,
          openNx: nx,
          openNy: 0,
          openNz: 0,
          inNx: 0,
          inNy: -1,
          inNz: 0,
          r: color.r,
          g: color.g,
          b: color.b,
          colorHex,
          kind,
        });
      }
      // -Z border (runs along Y at z = vz, inwardNormal = (0, 0, +1))
      if (!sameNeighbor(vx, vy, vz - 1)) {
        rawEdges.push({
          axis: 1,
          c1: planeX,
          c2: vz,
          u0: vy,
          u1: vy + 1,
          openNx: nx,
          openNy: 0,
          openNz: 0,
          inNx: 0,
          inNy: 0,
          inNz: 1,
          r: color.r,
          g: color.g,
          b: color.b,
          colorHex,
          kind,
        });
      }
      // +Z border (runs along Y at z = vz + 1, inwardNormal = (0, 0, -1))
      if (!sameNeighbor(vx, vy, vz + 1)) {
        rawEdges.push({
          axis: 1,
          c1: planeX,
          c2: vz + 1,
          u0: vy,
          u1: vy + 1,
          openNx: nx,
          openNy: 0,
          openNz: 0,
          inNx: 0,
          inNy: 0,
          inNz: -1,
          r: color.r,
          g: color.g,
          b: color.b,
          colorHex,
          kind,
        });
      }
    } else if (nz !== 0) {
      // Vertical wall opening in XY plane: interior plane at z = (nz > 0 ? vz : vz + 1)
      const planeZ = nz > 0 ? vz : vz + 1;
      // -Y border (runs along X at y = vy, inwardNormal = (0, +1, 0))
      if (!sameNeighbor(vx, vy - 1, vz)) {
        rawEdges.push({
          axis: 0,
          c1: vy,
          c2: planeZ,
          u0: vx,
          u1: vx + 1,
          openNx: 0,
          openNy: 0,
          openNz: nz,
          inNx: 0,
          inNy: 1,
          inNz: 0,
          r: color.r,
          g: color.g,
          b: color.b,
          colorHex,
          kind,
        });
      }
      // +Y border (runs along X at y = vy + 1, inwardNormal = (0, -1, 0))
      if (!sameNeighbor(vx, vy + 1, vz)) {
        rawEdges.push({
          axis: 0,
          c1: vy + 1,
          c2: planeZ,
          u0: vx,
          u1: vx + 1,
          openNx: 0,
          openNy: 0,
          openNz: nz,
          inNx: 0,
          inNy: -1,
          inNz: 0,
          r: color.r,
          g: color.g,
          b: color.b,
          colorHex,
          kind,
        });
      }
      // -X border (runs along Y at x = vx, inwardNormal = (+1, 0, 0))
      if (!sameNeighbor(vx - 1, vy, vz)) {
        rawEdges.push({
          axis: 1,
          c1: vx,
          c2: planeZ,
          u0: vy,
          u1: vy + 1,
          openNx: 0,
          openNy: 0,
          openNz: nz,
          inNx: 1,
          inNy: 0,
          inNz: 0,
          r: color.r,
          g: color.g,
          b: color.b,
          colorHex,
          kind,
        });
      }
      // +X border (runs along Y at x = vx + 1, inwardNormal = (-1, 0, 0))
      if (!sameNeighbor(vx + 1, vy, vz)) {
        rawEdges.push({
          axis: 1,
          c1: vx + 1,
          c2: planeZ,
          u0: vy,
          u1: vy + 1,
          openNx: 0,
          openNy: 0,
          openNz: nz,
          inNx: -1,
          inNy: 0,
          inNz: 0,
          r: color.r,
          g: color.g,
          b: color.b,
          colorHex,
          kind,
        });
      }
    }
  }

  if (rawEdges.length === 0) {
    return { cells, perimeterEdges: [] };
  }

  // Sort and merge collinear perimeter edges
  rawEdges.sort((a, b) => {
    if (a.axis !== b.axis) return a.axis - b.axis;
    if (a.c1 !== b.c1) return a.c1 - b.c1;
    if (a.c2 !== b.c2) return a.c2 - b.c2;
    if (a.openNx !== b.openNx) return a.openNx - b.openNx;
    if (a.openNy !== b.openNy) return a.openNy - b.openNy;
    if (a.openNz !== b.openNz) return a.openNz - b.openNz;
    if (a.inNx !== b.inNx) return a.inNx - b.inNx;
    if (a.inNy !== b.inNy) return a.inNy - b.inNy;
    if (a.inNz !== b.inNz) return a.inNz - b.inNz;
    if (a.colorHex !== b.colorHex) return a.colorHex - b.colorHex;
    return a.u0 - b.u0;
  });

  const perimeterEdges: OpeningPerimeterEdgeSegment[] = [];
  let cur = rawEdges[0];
  let curU0 = cur.u0;
  let curU1 = cur.u1;
  let count = 1;

  const pushMerged = (): void => {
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
    perimeterEdges.push({
      axis: cur.axis,
      start,
      end,
      openingNormal: new Vector3(cur.openNx, cur.openNy, cur.openNz),
      inwardNormal: new Vector3(cur.inNx, cur.inNy, cur.inNz),
      color: new Color(cur.r, cur.g, cur.b),
      kind: cur.kind,
      mergedUnitCount: count,
    });
  };

  for (let i = 1; i < rawEdges.length; i++) {
    const next = rawEdges[i];
    if (
      next.axis === cur.axis &&
      next.c1 === cur.c1 &&
      next.c2 === cur.c2 &&
      next.openNx === cur.openNx &&
      next.openNy === cur.openNy &&
      next.openNz === cur.openNz &&
      next.inNx === cur.inNx &&
      next.inNy === cur.inNy &&
      next.inNz === cur.inNz &&
      next.colorHex === cur.colorHex &&
      next.u0 === curU1
    ) {
      curU1 = next.u1;
      count++;
    } else {
      pushMerged();
      cur = next;
      curU0 = next.u0;
      curU1 = next.u1;
      count = 1;
    }
  }
  pushMerged();

  return { cells, perimeterEdges };
}

export interface ProjectOpeningLightVolumesOptions {
  cells: readonly DetectedVoxelOpeningCell[];
  perimeterEdges: readonly OpeningPerimeterEdgeSegment[];
  sunDirection: Vector3Like;
  getVoxel: (vx: number, vy: number, vz: number) => number;
  isOpaque?: (blockId: number) => boolean;
  isTranslucent?: (blockId: number) => boolean;
  /** Maximum 3D DDA ray distance in voxel grid units (default: `32`). */
  maxRayDistance?: number;
  /** World units per voxel grid unit (default: `1.0`). */
  voxelScale?: number;
  /** Optional world-space origin offset added after scaling by `voxelScale`. */
  worldOffset?: Vector3Like;
  /** Elevation offset in voxel units for the upward-facing 1-bounce GI card above the floor patch (default: `0.35`). */
  bounceCardElevationVoxels?: number;
  /** Radius expansion factor for the 1-bounce fake GI card around each sunlit floor patch (default: `1.85`). */
  bounceCardRadiusMultiplier?: number;
}

export interface ProjectedLightVolumeData {
  shaftQuads: ProjectedSunbeamShaftQuad[];
  lightPatches: ProjectedLightPatch[];
  bounceCards: FakeGIBounceCard[];
}

const _pOrigin0 = new Vector3();
const _pOrigin1 = new Vector3();
const _pCenterOrigin = new Vector3();
const _pNegSun = new Vector3();

/**
 * Step 2 & 3: Projects opening perimeter edges and opening cells along `-sunDirection` via 3D DDA
 * (`raycastVoxels`) onto the interior floor/walls, generating:
 * 1. Volumetric sunbeam shaft side-wall quads (`shaftQuads`)
 * 2. Tinted floor/wall light patches (`lightPatches`)
 * 3. Upward-facing 1-bounce fake GI light cards (`bounceCards`)
 */
export function projectOpeningLightVolumes(
  options: ProjectOpeningLightVolumesOptions,
): ProjectedLightVolumeData {
  const { cells, perimeterEdges, getVoxel } = options;
  const isTranslucent = options.isTranslucent ?? ((id: number) => id === 6);
  const isOpaque =
    options.isOpaque ?? ((id: number) => id !== 0 && !isTranslucent(id));
  const maxRayDist = Math.max(1, options.maxRayDistance ?? 32);
  const scale = options.voxelScale ?? 1.0;
  const offX = options.worldOffset?.x ?? 0;
  const offY = options.worldOffset?.y ?? 0;
  const offZ = options.worldOffset?.z ?? 0;
  const bounceElev = (options.bounceCardElevationVoxels ?? 0.35) * scale;
  const bounceRadMult = Math.max(1.0, options.bounceCardRadiusMultiplier ?? 1.85);

  const sLen = Math.hypot(
    options.sunDirection.x,
    options.sunDirection.y,
    options.sunDirection.z,
  );
  if (sLen < 1e-6) {
    return { shaftQuads: [], lightPatches: [], bounceCards: [] };
  }

  _pNegSun.set(
    -options.sunDirection.x / sLen,
    -options.sunDirection.y / sLen,
    -options.sunDirection.z / sLen,
  );

  const shaftQuads: ProjectedSunbeamShaftQuad[] = [];
  const lightPatches: ProjectedLightPatch[] = [];
  const bounceCards: FakeGIBounceCard[] = [];

  // 1. Project merged perimeter silhouette edges along -sunDirection to extrude volumetric sunbeam side walls
  for (let i = 0; i < perimeterEdges.length; i++) {
    const edge = perimeterEdges[i];
    const tx = edge.axis === 0 ? 1e-3 : 0;
    const ty = edge.axis === 1 ? 1e-3 : 0;
    const tz = edge.axis === 2 ? 1e-3 : 0;

    // Bias ray origins slightly inward into the opening cell and slightly inside the interior plane
    const biasX = edge.inwardNormal.x * 1e-3 - edge.openingNormal.x * 1e-3;
    const biasY = edge.inwardNormal.y * 1e-3 - edge.openingNormal.y * 1e-3;
    const biasZ = edge.inwardNormal.z * 1e-3 - edge.openingNormal.z * 1e-3;

    _pOrigin0.set(
      edge.start.x + tx + biasX,
      edge.start.y + ty + biasY,
      edge.start.z + tz + biasZ,
    );
    _pOrigin1.set(
      edge.end.x - tx + biasX,
      edge.end.y - ty + biasY,
      edge.end.z - tz + biasZ,
    );

    const hit0 = raycastVoxels(_pOrigin0, _pNegSun, maxRayDist, getVoxel, isOpaque);
    const hit1 = raycastVoxels(_pOrigin1, _pNegSun, maxRayDist, getVoxel, isOpaque);

    if (!hit0 && !hit1) continue;

    const d0Grid = hit0 ? hit0.distance : hit1!.distance;
    const d1Grid = hit1 ? hit1.distance : hit0!.distance;
    if (d0Grid < 1e-2 && d1Grid < 1e-2) continue;

    let gx0 = edge.start.x + _pNegSun.x * d0Grid;
    let gy0 = edge.start.y + _pNegSun.y * d0Grid;
    let gz0 = edge.start.z + _pNegSun.z * d0Grid;
    if (hit0) {
      if (hit0.normalY > 0) gy0 = hit0.wy + 1;
      else if (hit0.normalY < 0) gy0 = hit0.wy;
      else if (hit0.normalX > 0) gx0 = hit0.wx + 1;
      else if (hit0.normalX < 0) gx0 = hit0.wx;
      else if (hit0.normalZ > 0) gz0 = hit0.wz + 1;
      else if (hit0.normalZ < 0) gz0 = hit0.wz;
    }

    let gx1 = edge.end.x + _pNegSun.x * d1Grid;
    let gy1 = edge.end.y + _pNegSun.y * d1Grid;
    let gz1 = edge.end.z + _pNegSun.z * d1Grid;
    if (hit1) {
      if (hit1.normalY > 0) gy1 = hit1.wy + 1;
      else if (hit1.normalY < 0) gy1 = hit1.wy;
      else if (hit1.normalX > 0) gx1 = hit1.wx + 1;
      else if (hit1.normalX < 0) gx1 = hit1.wx;
      else if (hit1.normalZ > 0) gz1 = hit1.wz + 1;
      else if (hit1.normalZ < 0) gz1 = hit1.wz;
    }

    shaftQuads.push({
      openingStart: new Vector3(
        offX + edge.start.x * scale,
        offY + edge.start.y * scale,
        offZ + edge.start.z * scale,
      ),
      openingEnd: new Vector3(
        offX + edge.end.x * scale,
        offY + edge.end.y * scale,
        offZ + edge.end.z * scale,
      ),
      floorStart: new Vector3(
        offX + gx0 * scale,
        offY + gy0 * scale,
        offZ + gz0 * scale,
      ),
      floorEnd: new Vector3(
        offX + gx1 * scale,
        offY + gy1 * scale,
        offZ + gz1 * scale,
      ),
      extrudeDistStart: d0Grid * scale,
      extrudeDistEnd: d1Grid * scale,
      color: edge.color.clone(),
      kind: edge.kind,
    });
  }

  // 2. Group contiguous coplanar opening cells of the same plane & color into merged rectangular apertures
  //    and project each onto the interior floor/wall to create a Colored Light Patch + 1-Bounce GI Card
  const visited = new Set<number>();

  for (let i = 0; i < cells.length; i++) {
    if (visited.has(i)) continue;
    const seed = cells[i];
    visited.add(i);

    let minVx = seed.vx;
    let maxVx = seed.vx + 1;
    let minVy = seed.vy;
    let maxVy = seed.vy + 1;
    let minVz = seed.vz;
    let maxVz = seed.vz + 1;
    const seedHex = seed.color.getHex();

    // Cluster nearby opening cells belonging to the same aperture (within 1 voxel adjacency)
    let grew = true;
    while (grew) {
      grew = false;
      for (let j = i + 1; j < cells.length; j++) {
        if (visited.has(j)) continue;
        const cand = cells[j];
        if (
          cand.normal.x !== seed.normal.x ||
          cand.normal.y !== seed.normal.y ||
          cand.normal.z !== seed.normal.z ||
          cand.color.getHex() !== seedHex
        ) {
          continue;
        }
        if (
          cand.vx >= minVx - 1 &&
          cand.vx <= maxVx &&
          cand.vy >= minVy - 1 &&
          cand.vy <= maxVy &&
          cand.vz >= minVz - 1 &&
          cand.vz <= maxVz
        ) {
          visited.add(j);
          minVx = Math.min(minVx, cand.vx);
          maxVx = Math.max(maxVx, cand.vx + 1);
          minVy = Math.min(minVy, cand.vy);
          maxVy = Math.max(maxVy, cand.vy + 1);
          minVz = Math.min(minVz, cand.vz);
          maxVz = Math.max(maxVz, cand.vz + 1);
          grew = true;
        }
      }
    }

    // Cast a ray from the interior aperture center along -sunDirection to find the floor/wall hit surface
    const cx = (minVx + maxVx) * 0.5 - seed.normal.x * 0.501;
    const cy = (minVy + maxVy) * 0.5 - seed.normal.y * 0.501;
    const cz = (minVz + maxVz) * 0.5 - seed.normal.z * 0.501;
    _pCenterOrigin.set(cx, cy, cz);

    const centerHit = raycastVoxels(_pCenterOrigin, _pNegSun, maxRayDist, getVoxel, isOpaque);
    if (!centerHit || centerHit.distance < 1e-2) continue;

    const hitDist = centerHit.distance;
    const surfNx = centerHit.normalX || 0;
    const surfNy = centerHit.normalY || (centerHit.normalX === 0 && centerHit.normalZ === 0 ? 1 : 0);
    const surfNz = centerHit.normalZ || 0;
    const surfaceNormal = new Vector3(surfNx, surfNy, surfNz);

    let hitCenterX = cx + _pNegSun.x * hitDist;
    let hitCenterY = cy + _pNegSun.y * hitDist;
    let hitCenterZ = cz + _pNegSun.z * hitDist;
    if (surfNy > 0) hitCenterY = centerHit.wy + 1;
    else if (surfNy < 0) hitCenterY = centerHit.wy;
    else if (surfNx > 0) hitCenterX = centerHit.wx + 1;
    else if (surfNx < 0) hitCenterX = centerHit.wx;
    else if (surfNz > 0) hitCenterZ = centerHit.wz + 1;
    else if (surfNz < 0) hitCenterZ = centerHit.wz;

    const halfSpanX = Math.max(0.5, (maxVx - minVx) * 0.5) * scale;
    const halfSpanZ = Math.max(0.5, (maxVz - minVz) * 0.5) * scale;
    const halfSpanY = Math.max(0.5, (maxVy - minVy) * 0.5) * scale;

    const worldCenter = new Vector3(
      offX + hitCenterX * scale,
      offY + hitCenterY * scale,
      offZ + hitCenterZ * scale,
    );

    const decalBias = 0.012 * scale;
    const px = worldCenter.x + surfNx * decalBias;
    const py = worldCenter.y + surfNy * decalBias;
    const pz = worldCenter.z + surfNz * decalBias;

    let patchCorners: [Vector3, Vector3, Vector3, Vector3];
    if (Math.abs(surfNy) >= 0.5) {
      // Horizontal floor/ceiling light patch
      patchCorners = [
        new Vector3(px - halfSpanX, py, pz - halfSpanZ),
        new Vector3(px + halfSpanX, py, pz - halfSpanZ),
        new Vector3(px + halfSpanX, py, pz + halfSpanZ),
        new Vector3(px - halfSpanX, py, pz + halfSpanZ),
      ];
    } else if (Math.abs(surfNx) >= 0.5) {
      // Vertical YZ wall light patch
      patchCorners = [
        new Vector3(px, py - halfSpanY, pz - halfSpanZ),
        new Vector3(px, py + halfSpanY, pz - halfSpanZ),
        new Vector3(px, py + halfSpanY, pz + halfSpanZ),
        new Vector3(px, py - halfSpanY, pz + halfSpanZ),
      ];
    } else {
      // Vertical XY wall light patch
      patchCorners = [
        new Vector3(px - halfSpanX, py - halfSpanY, pz),
        new Vector3(px + halfSpanX, py - halfSpanY, pz),
        new Vector3(px + halfSpanX, py + halfSpanY, pz),
        new Vector3(px - halfSpanX, py + halfSpanY, pz),
      ];
    }

    lightPatches.push({
      corners: patchCorners,
      center: worldCenter.clone(),
      surfaceNormal,
      color: seed.color.clone(),
      travelDistance: hitDist * scale,
      kind: seed.kind,
    });

    // 3. Spawn an upward-facing 1-bounce fake GI card at the sunlit floor patch to illuminate shaded walls
    const giRadius = Math.max(halfSpanX, halfSpanZ) * bounceRadMult;
    const giY = worldCenter.y + bounceElev;
    const giCenter = new Vector3(worldCenter.x, giY, worldCenter.z);
    const giCorners: [Vector3, Vector3, Vector3, Vector3] = [
      new Vector3(giCenter.x - giRadius, giY, giCenter.z - giRadius),
      new Vector3(giCenter.x + giRadius, giY, giCenter.z - giRadius),
      new Vector3(giCenter.x + giRadius, giY, giCenter.z + giRadius),
      new Vector3(giCenter.x - giRadius, giY, giCenter.z + giRadius),
    ];

    bounceCards.push({
      corners: giCorners,
      center: giCenter,
      normal: new Vector3(0, 1, 0),
      color: seed.color.clone(),
      radius: giRadius,
    });
  }

  return { shaftQuads, lightPatches, bounceCards };
}

export interface SilhouetteLightVolumesOptions {
  /** Voxel sampler returning block/material ID at integer grid coordinates `(vx, vy, vz)`. */
  getVoxel: (vx: number, vy: number, vz: number) => number;
  /** Returns true if a block ID is opaque/solid (stops light). */
  isOpaque?: (blockId: number) => boolean;
  /** Returns true if a block ID is translucent/stained-glass/crystal (transmits colored light). */
  isTranslucent?: (blockId: number) => boolean;
  /** Returns the transmitted tint color for a translucent block ID. */
  getTranslucentColor?: (blockId: number, vx: number, vy: number, vz: number) => ColorRepresentation;
  /** Default warm sun color for open roof breaches and doorways (default: `0xfff3d1`). */
  sunColor?: ColorRepresentation;
  /** Initial normalized sun direction vector (default: `(0.45, 0.82, 0.35)`). */
  sunDirection?: Vector3Like;
  /** World units per voxel grid unit (default: `1.0`). */
  voxelScale?: number;
  /** Optional world-space origin offset added to projected vertices. */
  worldOffset?: Vector3Like;
  /** Maximum 3D DDA ray distance in voxel grid units (default: `28`). */
  maxRayDistance?: number;
  /** Maximum span in voxels to search for enclosing roof/wall framing (default: `6`). */
  maxOpeningSpan?: number;
  /** Sun angle change threshold in radians before rebuilding light shafts (default: `0.015`). */
  sunAngleThreshold?: number;
  /** Default automatic spatial slice size in voxels when queueing voxel modifications (default: `16`). */
  sliceSize?: number;
  /** Default vertical slice height in voxels for automatic spatial slices (default: `32`). */
  sliceHeight?: number;
  /** Maximum dirty slices to rebuild per `update()` call (default: `64`). */
  maxSlicesPerUpdate?: number;
  /** Initial graphics quality preset (`'low' | 'balanced' | 'high'`, default: `'balanced'`). */
  preset?: VoxelGraphicsPresetId;
  /** Custom volumetric sunbeam shaft material options. */
  shaftMaterialOptions?: GodRayShaftMaterialOptions;
  /** Custom floor light patch & 1-bounce GI material options. */
  bounceMaterialOptions?: BouncePatchMaterialOptions;
}

interface LightVolumeSliceRecord {
  key: string;
  bounds: ShadowSliceBounds;
  openings: DetectedVoxelOpeningCell[];
  perimeterEdges: OpeningPerimeterEdgeSegment[];
  shaftQuads: ProjectedSunbeamShaftQuad[];
  lightPatches: ProjectedLightPatch[];
  bounceCards: FakeGIBounceCard[];

  shaftPositions: Float32Array;
  shaftNormals: Float32Array;
  shaftColors: Float32Array;
  shaftUvs: Float32Array;
  shaftExtrudeDists: Float32Array;
  shaftIndices: Uint32Array;
  shaftVertexCount: number;
  shaftIndexCount: number;

  bouncePositions: Float32Array;
  bounceNormals: Float32Array;
  bounceColors: Float32Array;
  bounceUvs: Float32Array;
  bounceRoles: Float32Array;
  bounceIndices: Uint32Array;
  bounceVertexCount: number;
  bounceIndexCount: number;
}

/**
 * SilhouetteLightVolumes — Zero-raymarch volumetric sunbeam (`GodRayShaftMesh`),
 * colored stained-glass floor projection, and 1-bounce fake global illumination system for @voxl.
 *
 * - Extracts perimeter silhouette edges of roof breaches (C4 holes), doorways/windows, and colored glass openings.
 * - Projects edges along `-sunDirection` via 3D DDA (`raycastVoxels`) onto interior floors/walls.
 * - Extrudes translucent 3D light-shaft side walls with view-angle Fresnel edge fade, distance attenuation,
 *   and `uTime` dust-mote shimmer (Draw Call #1).
 * - Projects tinted floor light patches and spawns upward-facing 1-bounce fake GI cards (Draw Call #2).
 * - Event-driven updates: rebuilds affected slices only when voxels change or `sunDirection` shifts.
 */
export class SilhouetteLightVolumes {
  public getVoxel: (vx: number, vy: number, vz: number) => number;
  public isTranslucent: (blockId: number) => boolean;
  public isOpaque: (blockId: number) => boolean;
  public getTranslucentColor: (
    blockId: number,
    vx: number,
    vy: number,
    vz: number,
  ) => ColorRepresentation;
  public readonly sunColor: Color;
  public readonly sunDirection: Vector3;
  public voxelScale: number;
  public readonly worldOffset: Vector3;
  public maxRayDistance: number;
  public maxOpeningSpan: number;
  public sunAngleThreshold: number;
  public readonly sliceSize: number;
  public readonly sliceHeight: number;
  public maxSlicesPerUpdate: number;

  public readonly shaftMaterial: ShaderMaterial;
  public readonly bounceMaterial: ShaderMaterial;
  public readonly shaftGeometry: BufferGeometry;
  public readonly bounceGeometry: BufferGeometry;
  public readonly shaftMesh: GodRayShaftMesh;
  public readonly godRayShaftMesh: GodRayShaftMesh;
  public readonly bouncePatchMesh: Mesh;
  public readonly group: Group;

  private _enabled = true;
  private _presetId: VoxelGraphicsPresetId = 'balanced';
  private readonly _lastBuiltSunDir = new Vector3(0, 0, 0);
  private _hasBuiltOnce = false;
  private _time = 0;

  private readonly _slices = new Map<string, LightVolumeSliceRecord>();
  private readonly _dirtySliceKeys = new Set<string>();
  private readonly _deferredBreakQueue: { x: number; y: number; z: number }[] = [];
  private _meshMergeDirty = false;

  /** Diagnostic telemetry counters for tests and profiling. */
  public rebuildsLastUpdate = 0;
  public totalRebuilds = 0;
  public openingCount = 0;
  public perimeterEdgeCount = 0;
  public shaftQuadCount = 0;
  public lightPatchCount = 0;
  public bounceCardCount = 0;
  public shaftVertexCount = 0;
  public bounceVertexCount = 0;

  constructor(options: SilhouetteLightVolumesOptions) {
    this.getVoxel = options.getVoxel;
    this.isTranslucent = options.isTranslucent ?? ((id: number) => id === 6);
    this.isOpaque =
      options.isOpaque ?? ((id: number) => id !== 0 && !this.isTranslucent(id));
    this.getTranslucentColor =
      options.getTranslucentColor ??
      ((id: number) => (id === 6 ? 0xf59e0b : 0x38bdf8));
    this.sunColor = new Color(options.sunColor ?? 0xfff3d1);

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
    this.maxOpeningSpan = Math.max(1, Math.floor(options.maxOpeningSpan ?? 6));
    this.sunAngleThreshold = options.sunAngleThreshold ?? preset.sunAngleThreshold;
    this.sliceSize = Math.max(4, Math.floor(options.sliceSize ?? 16));
    this.sliceHeight = Math.max(4, Math.floor(options.sliceHeight ?? 32));
    this.maxSlicesPerUpdate = Math.max(1, Math.floor(options.maxSlicesPerUpdate ?? 64));

    this.shaftMaterial = createGodRayShaftMaterial({
      ...options.shaftMaterialOptions,
      maxShaftDistance:
        options.shaftMaterialOptions?.maxShaftDistance ??
        this.maxRayDistance * this.voxelScale,
    });

    this.bounceMaterial = createBouncePatchMaterial({
      ...options.bounceMaterialOptions,
    });

    this.shaftGeometry = new BufferGeometry();
    this.shaftGeometry.setAttribute('position', new BufferAttribute(new Float32Array(0), 3));
    this.shaftGeometry.setAttribute('normal', new BufferAttribute(new Float32Array(0), 3));
    this.shaftGeometry.setAttribute('color', new BufferAttribute(new Float32Array(0), 3));
    this.shaftGeometry.setAttribute('uv', new BufferAttribute(new Float32Array(0), 2));
    this.shaftGeometry.setAttribute('extrudeDist', new BufferAttribute(new Float32Array(0), 1));
    this.shaftGeometry.setIndex(new BufferAttribute(new Uint16Array(0), 1));

    this.bounceGeometry = new BufferGeometry();
    this.bounceGeometry.setAttribute('position', new BufferAttribute(new Float32Array(0), 3));
    this.bounceGeometry.setAttribute('normal', new BufferAttribute(new Float32Array(0), 3));
    this.bounceGeometry.setAttribute('color', new BufferAttribute(new Float32Array(0), 3));
    this.bounceGeometry.setAttribute('uv', new BufferAttribute(new Float32Array(0), 2));
    this.bounceGeometry.setAttribute('bounceRole', new BufferAttribute(new Float32Array(0), 1));
    this.bounceGeometry.setIndex(new BufferAttribute(new Uint16Array(0), 1));

    this.shaftMesh = new GodRayShaftMesh(this.shaftGeometry, this.shaftMaterial);
    this.godRayShaftMesh = this.shaftMesh;

    this.bouncePatchMesh = new Mesh(this.bounceGeometry, this.bounceMaterial);
    this.bouncePatchMesh.name = 'SilhouetteBouncePatchMesh';
    this.bouncePatchMesh.frustumCulled = false;

    this.group = new Group();
    this.group.name = 'SilhouetteLightVolumes';
    this.group.add(this.shaftMesh);
    this.group.add(this.bouncePatchMesh);
    this.group.visible = this._enabled;
  }

  public get enabled(): boolean {
    return this._enabled;
  }

  public set enabled(value: boolean) {
    const next = Boolean(value);
    if (this._enabled === next) return;
    this._enabled = next;
    this.group.visible = next;
    this.shaftMesh.visible = next && this.shaftVertexCount > 0;
    this.bouncePatchMesh.visible = next && this.bounceVertexCount > 0;
  }

  public get presetId(): VoxelGraphicsPresetId {
    return this._presetId;
  }

  public get drawCallCount(): number {
    if (!this._enabled) return 0;
    let calls = 0;
    if (this.shaftMesh.visible && this.shaftVertexCount > 0) calls++;
    if (this.bouncePatchMesh.visible && this.bounceVertexCount > 0) calls++;
    return calls;
  }

  public get pendingVoxelQueueSize(): number {
    return this._deferredBreakQueue.length;
  }

  /**
   * Advances `uTime` for the animated dust-mote shimmer inside volumetric sunbeam shafts
   * and subtle 1-bounce GI breathing without rebuilding any geometry.
   */
  public setTime(timeSeconds: number): void {
    this._time = timeSeconds;
    this.shaftMaterial.uniforms.uTime.value = timeSeconds;
    this.shaftMaterial.uniformsNeedUpdate = true;
    this.bounceMaterial.uniforms.uTime.value = timeSeconds;
    this.bounceMaterial.uniformsNeedUpdate = true;
  }

  /**
   * Applies a graphics quality preset (`'low' | 'balanced' | 'high'`) or custom preset object.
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

    const intensityScale = preset.id === 'high' ? 1.18 : 1.0;
    this.shaftMaterial.uniforms.uShaftIntensity.value = 0.36 * intensityScale;
    this.shaftMaterial.uniforms.uMaxShaftDistance.value = Math.max(
      0.01,
      this.maxRayDistance * this.voxelScale,
    );
    this.shaftMaterial.uniformsNeedUpdate = true;

    this.bounceMaterial.uniforms.uPatchIntensity.value = 0.42 * intensityScale;
    this.bounceMaterial.uniforms.uBounceIntensity.value = 0.22 * intensityScale;
    this.bounceMaterial.uniformsNeedUpdate = true;

    if (!this._enabled) {
      this.group.visible = false;
      this.shaftMesh.visible = false;
      this.bouncePatchMesh.visible = false;
      return;
    }

    this.group.visible = true;
    if (prevMaxRay !== this.maxRayDistance || !this._hasBuiltOnce) {
      this.markAllSlicesDirty();
    }
    this.shaftMesh.visible = this.shaftVertexCount > 0;
    this.bouncePatchMesh.visible = this.bounceVertexCount > 0;
  }

  /**
   * Registers or updates a light-volume slice region and marks it dirty.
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
        openings: [],
        perimeterEdges: [],
        shaftQuads: [],
        lightPatches: [],
        bounceCards: [],
        shaftPositions: new Float32Array(0),
        shaftNormals: new Float32Array(0),
        shaftColors: new Float32Array(0),
        shaftUvs: new Float32Array(0),
        shaftExtrudeDists: new Float32Array(0),
        shaftIndices: new Uint32Array(0),
        shaftVertexCount: 0,
        shaftIndexCount: 0,
        bouncePositions: new Float32Array(0),
        bounceNormals: new Float32Array(0),
        bounceColors: new Float32Array(0),
        bounceUvs: new Float32Array(0),
        bounceRoles: new Float32Array(0),
        bounceIndices: new Uint32Array(0),
        bounceVertexCount: 0,
        bounceIndexCount: 0,
      });
    }
    this._dirtySliceKeys.add(strKey);
  }

  public removeSlice(key: string | number): boolean {
    const strKey = String(key);
    this._dirtySliceKeys.delete(strKey);
    const existed = this._slices.delete(strKey);
    if (existed) {
      this._meshMergeDirty = true;
    }
    return existed;
  }

  public clearSlices(): void {
    this._slices.clear();
    this._dirtySliceKeys.clear();
    this._deferredBreakQueue.length = 0;
    this._meshMergeDirty = true;
    this._mergeAllSlices();
  }

  /**
   * Enqueues a modified or broken voxel coordinate (e.g. from C4 roof breaches or stained-glass placement).
   */
  public queueVoxelEdit(vx: number, vy: number, vz: number): void {
    this._deferredBreakQueue.push({
      x: Math.floor(vx),
      y: Math.floor(vy),
      z: Math.floor(vz),
    });
  }

  /** Alias for `queueVoxelEdit`. */
  public enqueueBrokenVoxel(vx: number, vy: number, vz: number): void {
    this.queueVoxelEdit(vx, vy, vz);
  }

  public queueVoxelModifications(
    edits: ReadonlyArray<{ x: number; y: number; z: number }>,
  ): void {
    for (let i = 0; i < edits.length; i++) {
      const e = edits[i];
      this.queueVoxelEdit(e.x, e.y, e.z);
    }
  }

  public syncFromVoxelWorld(world: VoxelWorld): number {
    let queued = 0;
    for (let i = 0; i < world.voxelDestroyedEvents.length; i++) {
      const ev = world.voxelDestroyedEvents[i];
      this.queueVoxelEdit(ev.worldX, ev.worldY, ev.worldZ);
      queued++;
    }
    return queued;
  }

  public markAllSlicesDirty(): void {
    for (const key of this._slices.keys()) {
      this._dirtySliceKeys.add(key);
    }
  }

  /**
   * Event-driven update:
   * - Updates `uTime` uniform if `timeSeconds` is supplied.
   * - Rebuilds affected light-volume slices ONLY when voxels break/change or when `sunDirection`
   *   shifts past `sunAngleThreshold`.
   * - Returns `true` if any light-volume geometry was rebuilt, or `false` when static.
   */
  public update(nextSunDirection?: Vector3Like, timeSeconds?: number): boolean {
    this.rebuildsLastUpdate = 0;
    if (timeSeconds !== undefined) {
      this.setTime(timeSeconds);
    }

    if (!this._enabled) {
      this.group.visible = false;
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

    if (this._deferredBreakQueue.length > 0) {
      this._drainDeferredBreakQueue();
    }

    if (this._dirtySliceKeys.size === 0 && !this._meshMergeDirty) {
      return false;
    }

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

  public getOpenings(): DetectedVoxelOpeningCell[] {
    const out: DetectedVoxelOpeningCell[] = [];
    for (const slice of this._slices.values()) {
      for (let i = 0; i < slice.openings.length; i++) {
        out.push(slice.openings[i]);
      }
    }
    return out;
  }

  public getPerimeterEdges(): OpeningPerimeterEdgeSegment[] {
    const out: OpeningPerimeterEdgeSegment[] = [];
    for (const slice of this._slices.values()) {
      for (let i = 0; i < slice.perimeterEdges.length; i++) {
        out.push(slice.perimeterEdges[i]);
      }
    }
    return out;
  }

  public getLightPatches(): ProjectedLightPatch[] {
    const out: ProjectedLightPatch[] = [];
    for (const slice of this._slices.values()) {
      for (let i = 0; i < slice.lightPatches.length; i++) {
        out.push(slice.lightPatches[i]);
      }
    }
    return out;
  }

  public getBounceCards(): FakeGIBounceCard[] {
    const out: FakeGIBounceCard[] = [];
    for (const slice of this._slices.values()) {
      for (let i = 0; i < slice.bounceCards.length; i++) {
        out.push(slice.bounceCards[i]);
      }
    }
    return out;
  }

  private _drainDeferredBreakQueue(): void {
    const pad = this.maxOpeningSpan;
    while (this._deferredBreakQueue.length > 0) {
      const v = this._deferredBreakQueue.pop()!;

      if (this._slices.size === 0) {
        const sx = Math.floor(v.x / this.sliceSize);
        const sy = Math.floor(v.y / this.sliceHeight);
        const sz = Math.floor(v.z / this.sliceSize);
        const key = `${sx},${sy},${sz}`;
        this.registerSlice(key, {
          originX: sx * this.sliceSize,
          originY: sy * this.sliceHeight,
          originZ: sz * this.sliceSize,
          sizeX: this.sliceSize,
          sizeY: this.sliceHeight,
          sizeZ: this.sliceSize,
        });
        continue;
      }

      for (const [key, slice] of this._slices) {
        if (this._dirtySliceKeys.has(key)) continue;
        const b = slice.bounds;
        if (
          v.x >= b.originX - pad &&
          v.x <= b.originX + b.sizeX + pad &&
          v.y >= b.originY - pad &&
          v.y <= b.originY + b.sizeY + pad &&
          v.z >= b.originZ - pad &&
          v.z <= b.originZ + b.sizeZ + pad
        ) {
          this._dirtySliceKeys.add(key);
        }
      }
    }
  }

  private _rebuildSlice(slice: LightVolumeSliceRecord): void {
    const detected = detectOpeningSilhouettes({
      ...slice.bounds,
      getVoxel: this.getVoxel,
      isOpaque: this.isOpaque,
      isTranslucent: this.isTranslucent,
      getTranslucentColor: this.getTranslucentColor,
      sunColor: this.sunColor,
      sunDirection: this.sunDirection,
      maxOpeningSpan: this.maxOpeningSpan,
    });

    const projected = projectOpeningLightVolumes({
      cells: detected.cells,
      perimeterEdges: detected.perimeterEdges,
      sunDirection: this.sunDirection,
      getVoxel: this.getVoxel,
      isOpaque: this.isOpaque,
      isTranslucent: this.isTranslucent,
      maxRayDistance: this.maxRayDistance,
      voxelScale: this.voxelScale,
      worldOffset: this.worldOffset,
    });

    slice.openings = detected.cells;
    slice.perimeterEdges = detected.perimeterEdges;
    slice.shaftQuads = projected.shaftQuads;
    slice.lightPatches = projected.lightPatches;
    slice.bounceCards = projected.bounceCards;

    // 1. Pack volumetric sunbeam shaft quads
    const sQuads = projected.shaftQuads;
    const sQCount = sQuads.length;
    const sVCount = sQCount * 4;
    const sICount = sQCount * 6;

    if (slice.shaftPositions.length < sVCount * 3) {
      slice.shaftPositions = new Float32Array(sVCount * 3);
      slice.shaftNormals = new Float32Array(sVCount * 3);
      slice.shaftColors = new Float32Array(sVCount * 3);
      slice.shaftUvs = new Float32Array(sVCount * 2);
      slice.shaftExtrudeDists = new Float32Array(sVCount);
      slice.shaftIndices = new Uint32Array(sICount);
    }

    const sPos = slice.shaftPositions;
    const sNorm = slice.shaftNormals;
    const sCol = slice.shaftColors;
    const sUv = slice.shaftUvs;
    const sExt = slice.shaftExtrudeDists;
    const sIdx = slice.shaftIndices;

    for (let q = 0; q < sQCount; q++) {
      const quad = sQuads[q];
      const vBase = q * 4;
      const pBase = vBase * 3;
      const uBase = vBase * 2;
      const iBase = q * 6;

      // V0: openingStart (u=0, v=0, extrudeDist=0)
      sPos[pBase] = quad.openingStart.x;
      sPos[pBase + 1] = quad.openingStart.y;
      sPos[pBase + 2] = quad.openingStart.z;
      sUv[uBase] = 0;
      sUv[uBase + 1] = 0;
      sExt[vBase] = 0;

      // V1: openingEnd (u=1, v=0, extrudeDist=0)
      sPos[pBase + 3] = quad.openingEnd.x;
      sPos[pBase + 4] = quad.openingEnd.y;
      sPos[pBase + 5] = quad.openingEnd.z;
      sUv[uBase + 2] = 1;
      sUv[uBase + 3] = 0;
      sExt[vBase + 1] = 0;

      // V2: floorEnd (u=1, v=1, extrudeDist=extrudeDistEnd)
      sPos[pBase + 6] = quad.floorEnd.x;
      sPos[pBase + 7] = quad.floorEnd.y;
      sPos[pBase + 8] = quad.floorEnd.z;
      sUv[uBase + 4] = 1;
      sUv[uBase + 5] = 1;
      sExt[vBase + 2] = quad.extrudeDistEnd;

      // V3: floorStart (u=0, v=1, extrudeDist=extrudeDistStart)
      sPos[pBase + 9] = quad.floorStart.x;
      sPos[pBase + 10] = quad.floorStart.y;
      sPos[pBase + 11] = quad.floorStart.z;
      sUv[uBase + 6] = 0;
      sUv[uBase + 7] = 1;
      sExt[vBase + 3] = quad.extrudeDistStart;

      const ux = quad.openingEnd.x - quad.openingStart.x;
      const uy = quad.openingEnd.y - quad.openingStart.y;
      const uz = quad.openingEnd.z - quad.openingStart.z;
      const vx = quad.floorStart.x - quad.openingStart.x;
      const vy = quad.floorStart.y - quad.openingStart.y;
      const vz = quad.floorStart.z - quad.openingStart.z;

      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen > 1e-6) {
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
      } else {
        nx = 1;
        ny = 0;
        nz = 0;
      }

      const r = quad.color.r;
      const g = quad.color.g;
      const b = quad.color.b;
      for (let k = 0; k < 4; k++) {
        const nk = pBase + k * 3;
        sNorm[nk] = nx;
        sNorm[nk + 1] = ny;
        sNorm[nk + 2] = nz;
        sCol[nk] = r;
        sCol[nk + 1] = g;
        sCol[nk + 2] = b;
      }

      sIdx[iBase] = vBase;
      sIdx[iBase + 1] = vBase + 1;
      sIdx[iBase + 2] = vBase + 2;
      sIdx[iBase + 3] = vBase;
      sIdx[iBase + 4] = vBase + 2;
      sIdx[iBase + 5] = vBase + 3;
    }

    slice.shaftVertexCount = sVCount;
    slice.shaftIndexCount = sICount;

    // 2. Pack colored floor light patches (role = 0) + upward-facing 1-bounce GI cards (role = 1)
    const patches = projected.lightPatches;
    const cards = projected.bounceCards;
    const bQCount = patches.length + cards.length;
    const bVCount = bQCount * 4;
    const bICount = bQCount * 6;

    if (slice.bouncePositions.length < bVCount * 3) {
      slice.bouncePositions = new Float32Array(bVCount * 3);
      slice.bounceNormals = new Float32Array(bVCount * 3);
      slice.bounceColors = new Float32Array(bVCount * 3);
      slice.bounceUvs = new Float32Array(bVCount * 2);
      slice.bounceRoles = new Float32Array(bVCount);
      slice.bounceIndices = new Uint32Array(bICount);
    }

    const bPos = slice.bouncePositions;
    const bNorm = slice.bounceNormals;
    const bCol = slice.bounceColors;
    const bUv = slice.bounceUvs;
    const bRole = slice.bounceRoles;
    const bIdx = slice.bounceIndices;

    const writeQuad = (
      qIndex: number,
      corners: [Vector3, Vector3, Vector3, Vector3],
      normal: Vector3,
      color: Color,
      role: number,
    ): void => {
      const vBase = qIndex * 4;
      const pBase = vBase * 3;
      const uBase = vBase * 2;
      const iBase = qIndex * 6;

      const uvs: [number, number][] = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ];

      for (let k = 0; k < 4; k++) {
        const pk = pBase + k * 3;
        const uk = uBase + k * 2;
        const c = corners[k];
        bPos[pk] = c.x;
        bPos[pk + 1] = c.y;
        bPos[pk + 2] = c.z;
        bNorm[pk] = normal.x;
        bNorm[pk + 1] = normal.y;
        bNorm[pk + 2] = normal.z;
        bCol[pk] = color.r;
        bCol[pk + 1] = color.g;
        bCol[pk + 2] = color.b;
        bUv[uk] = uvs[k][0];
        bUv[uk + 1] = uvs[k][1];
        bRole[vBase + k] = role;
      }

      bIdx[iBase] = vBase;
      bIdx[iBase + 1] = vBase + 1;
      bIdx[iBase + 2] = vBase + 2;
      bIdx[iBase + 3] = vBase;
      bIdx[iBase + 4] = vBase + 2;
      bIdx[iBase + 5] = vBase + 3;
    };

    let qCursor = 0;
    for (let i = 0; i < patches.length; i++) {
      const p = patches[i];
      writeQuad(qCursor++, p.corners, p.surfaceNormal, p.color, 0.0);
    }
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      writeQuad(qCursor++, c.corners, c.normal, c.color, 1.0);
    }

    slice.bounceVertexCount = bVCount;
    slice.bounceIndexCount = bICount;
  }

  private _mergeAllSlices(): void {
    let totalOpenings = 0;
    let totalPerimeterEdges = 0;
    let totalShaftQuads = 0;
    let totalLightPatches = 0;
    let totalBounceCards = 0;
    let totalShaftVerts = 0;
    let totalShaftIndices = 0;
    let totalBounceVerts = 0;
    let totalBounceIndices = 0;

    for (const slice of this._slices.values()) {
      totalOpenings += slice.openings.length;
      totalPerimeterEdges += slice.perimeterEdges.length;
      totalShaftQuads += slice.shaftQuads.length;
      totalLightPatches += slice.lightPatches.length;
      totalBounceCards += slice.bounceCards.length;
      totalShaftVerts += slice.shaftVertexCount;
      totalShaftIndices += slice.shaftIndexCount;
      totalBounceVerts += slice.bounceVertexCount;
      totalBounceIndices += slice.bounceIndexCount;
    }

    this.openingCount = totalOpenings;
    this.perimeterEdgeCount = totalPerimeterEdges;
    this.shaftQuadCount = totalShaftQuads;
    this.lightPatchCount = totalLightPatches;
    this.bounceCardCount = totalBounceCards;
    this.shaftVertexCount = totalShaftVerts;
    this.bounceVertexCount = totalBounceVerts;

    // Merge Draw Call #1: GodRayShaftMesh
    const sPos = new Float32Array(totalShaftVerts * 3);
    const sNorm = new Float32Array(totalShaftVerts * 3);
    const sCol = new Float32Array(totalShaftVerts * 3);
    const sUv = new Float32Array(totalShaftVerts * 2);
    const sExt = new Float32Array(totalShaftVerts);
    const sIdx =
      totalShaftVerts > 65535
        ? new Uint32Array(totalShaftIndices)
        : new Uint16Array(totalShaftIndices);

    let svOff = 0;
    let siOff = 0;
    for (const slice of this._slices.values()) {
      if (slice.shaftVertexCount === 0) continue;
      const vc = slice.shaftVertexCount;
      const ic = slice.shaftIndexCount;
      sPos.set(slice.shaftPositions.subarray(0, vc * 3), svOff * 3);
      sNorm.set(slice.shaftNormals.subarray(0, vc * 3), svOff * 3);
      sCol.set(slice.shaftColors.subarray(0, vc * 3), svOff * 3);
      sUv.set(slice.shaftUvs.subarray(0, vc * 2), svOff * 2);
      sExt.set(slice.shaftExtrudeDists.subarray(0, vc), svOff);
      for (let i = 0; i < ic; i++) {
        sIdx[siOff + i] = slice.shaftIndices[i] + svOff;
      }
      svOff += vc;
      siOff += ic;
    }

    this.shaftGeometry.setAttribute('position', new BufferAttribute(sPos, 3));
    this.shaftGeometry.setAttribute('normal', new BufferAttribute(sNorm, 3));
    this.shaftGeometry.setAttribute('color', new BufferAttribute(sCol, 3));
    this.shaftGeometry.setAttribute('uv', new BufferAttribute(sUv, 2));
    this.shaftGeometry.setAttribute('extrudeDist', new BufferAttribute(sExt, 1));
    this.shaftGeometry.setIndex(new BufferAttribute(sIdx, 1));
    this.shaftGeometry.setDrawRange(0, totalShaftIndices);

    // Merge Draw Call #2: Colored Light Patches + 1-Bounce Fake GI Cards
    const bPos = new Float32Array(totalBounceVerts * 3);
    const bNorm = new Float32Array(totalBounceVerts * 3);
    const bCol = new Float32Array(totalBounceVerts * 3);
    const bUv = new Float32Array(totalBounceVerts * 2);
    const bRole = new Float32Array(totalBounceVerts);
    const bIdx =
      totalBounceVerts > 65535
        ? new Uint32Array(totalBounceIndices)
        : new Uint16Array(totalBounceIndices);

    let bvOff = 0;
    let biOff = 0;
    for (const slice of this._slices.values()) {
      if (slice.bounceVertexCount === 0) continue;
      const vc = slice.bounceVertexCount;
      const ic = slice.bounceIndexCount;
      bPos.set(slice.bouncePositions.subarray(0, vc * 3), bvOff * 3);
      bNorm.set(slice.bounceNormals.subarray(0, vc * 3), bvOff * 3);
      bCol.set(slice.bounceColors.subarray(0, vc * 3), bvOff * 3);
      bUv.set(slice.bounceUvs.subarray(0, vc * 2), bvOff * 2);
      bRole.set(slice.bounceRoles.subarray(0, vc), bvOff);
      for (let i = 0; i < ic; i++) {
        bIdx[biOff + i] = slice.bounceIndices[i] + bvOff;
      }
      bvOff += vc;
      biOff += ic;
    }

    this.bounceGeometry.setAttribute('position', new BufferAttribute(bPos, 3));
    this.bounceGeometry.setAttribute('normal', new BufferAttribute(bNorm, 3));
    this.bounceGeometry.setAttribute('color', new BufferAttribute(bCol, 3));
    this.bounceGeometry.setAttribute('uv', new BufferAttribute(bUv, 2));
    this.bounceGeometry.setAttribute('bounceRole', new BufferAttribute(bRole, 1));
    this.bounceGeometry.setIndex(new BufferAttribute(bIdx, 1));
    this.bounceGeometry.setDrawRange(0, totalBounceIndices);

    this.group.visible = this._enabled;
    this.shaftMesh.visible = this._enabled && totalShaftIndices > 0;
    this.bouncePatchMesh.visible = this._enabled && totalBounceIndices > 0;
  }

  public dispose(): void {
    this.shaftGeometry.dispose();
    this.bounceGeometry.dispose();
    this.shaftMaterial.dispose();
    this.bounceMaterial.dispose();
    this._slices.clear();
    this._dirtySliceKeys.clear();
    this._deferredBreakQueue.length = 0;
  }
}
