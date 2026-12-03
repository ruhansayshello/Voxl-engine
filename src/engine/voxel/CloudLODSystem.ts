import { DoubleSide, FrontSide } from '../constants.js';
import { BufferAttribute, BufferGeometry, Group } from '../core/index.js';
import { ShaderMaterial } from '../materials/ShaderMaterial.js';
import { Color, Matrix4, Quaternion, Vector2, Vector3, type ColorRepresentation } from '../math/index.js';
import { InstancedMesh } from '../objects/InstancedMesh.js';
import { VOLUME_WAKE_MAX_SLOTS, VolumeWakeField } from './VolumeWakeField.js';

// ============================================================================
// RDR2-Inspired Volumetric CloudShaderMaterial
// ============================================================================

export const CLOUD_VERTEX_SHADER = `
uniform vec3 uSunDir;
uniform float uTime;
uniform float uBillboardMode;
uniform float uWakeEnabled;

uniform vec4 uWakePos[${VOLUME_WAKE_MAX_SLOTS}];
uniform vec4 uWakeParams[${VOLUME_WAKE_MAX_SLOTS}];
uniform int uActiveWakeCount;
uniform float uWakeTime;

varying vec3 vNormal;
varying vec3 vWorldPos;
varying vec3 vCloudData; // x = crown height [0..1], y = inter-puff volumetric AO, z = radial wispiness
varying vec2 vUv;
varying float vWakeCarve;
varying float vShockFlash;
varying float vCamDist;

void main() {
  vUv = uv;
  vCloudData = color;
  vWakeCarve = 0.0;
  vShockFlash = 0.0;

  vec3 worldPos;
  vec3 worldNormal;

  if (uBillboardMode > 0.5) {
    // LOD 2 horizon impostor: extract instance world center & scale, face camera cleanly
    #ifdef USE_INSTANCING
      vec3 center = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
      float scaleX = length((modelMatrix * instanceMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
      float scaleY = length((modelMatrix * instanceMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
    #else
      vec3 center = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
      float scaleX = 1.0;
      float scaleY = 1.0;
    #endif
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(0.0, 1.0, 0.0);
    worldPos = center + camRight * (position.x * scaleX) + camUp * (position.y * scaleY);
    vec3 toCam = normalize(cameraPosition - center);
    worldNormal = normalize(mix(toCam, vec3(0.0, 1.0, 0.0), clamp(color.x * 0.85, 0.0, 0.85)));
  } else {
    #ifdef USE_INSTANCING
      mat4 worldMat = modelMatrix * instanceMatrix;
    #else
      mat4 worldMat = modelMatrix;
    #endif
    worldPos = (worldMat * vec4(position, 1.0)).xyz;
    worldNormal = normalize(mat3(worldMat) * normal);

    // Slow convective billowing upward drift on upper cumulus turrets
    float phase = worldPos.x * 0.028 + worldPos.z * 0.024 + uTime * 0.28;
    float billow = sin(phase) * cos(worldPos.y * 0.055 - uTime * 0.19) * 0.55 * color.x;
    worldPos += worldNormal * (billow * 0.35);
    worldPos.y += billow * 0.65;
  }

  // LOD 0 interactive VolumeWakeField displacement & alpha tunnel carving
  if (uWakeEnabled > 0.5 && uActiveWakeCount > 0) {
    vec3 totalDisp = vec3(0.0);
    float carve = 0.0;
    float flash = 0.0;

    for (int i = 0; i < ${VOLUME_WAKE_MAX_SLOTS}; i++) {
      if (i >= uActiveWakeCount) break;
      vec4 wp = uWakePos[i];
      vec4 param = uWakeParams[i];
      float age = uWakeTime - wp.w;
      float duration = max(param.z, 0.001);
      if (age < 0.0 || age >= duration) continue;

      float progress = clamp(age / duration, 0.0, 1.0);
      vec3 delta = worldPos - wp.xyz;
      float dist = length(delta);

      if (param.w < 0.5) {
        // Mode 0: Fly-through tunnel that starts open and gradually heals closed
        float heal = 1.0 - smoothstep(0.12, 1.0, progress);
        float activeRadius = mix(param.x, param.y, smoothstep(0.0, 0.12, progress)) * heal;
        float influenceRadius = activeRadius * 1.45;
        if (dist < influenceRadius && activeRadius > 0.01) {
          float normD = dist / max(influenceRadius, 0.001);
          float push = (1.0 - smoothstep(0.0, 1.0, normD));
          vec3 dir = dist > 0.001 ? (delta / dist) : vec3(0.0, 1.0, 0.0);
          totalDisp += dir * (push * activeRadius * 0.85);
          float hole = 1.0 - smoothstep(activeRadius * 0.35, activeRadius * 1.05, dist);
          carve = max(carve, hole * heal);
        }
      } else {
        // Mode 1: Expanding blast shockwave dome that parts clouds outward
        float curRadius = mix(param.x, param.y, pow(progress, 0.65));
        float strength = 1.0 - smoothstep(0.55, 1.0, progress);
        float shellThickness = max(curRadius * 0.32, 3.0);
        if (dist < curRadius + shellThickness) {
          vec3 dir = dist > 0.001 ? (delta / dist) : vec3(0.0, 1.0, 0.0);
          float insideMask = 1.0 - smoothstep(curRadius * 0.72, curRadius * 1.08, dist);
          float shellBand = 1.0 - smoothstep(0.0, shellThickness, abs(dist - curRadius));
          totalDisp += dir * ((shellBand * 0.95 + insideMask * 0.45) * curRadius * 0.28 * strength);
          carve = max(carve, insideMask * strength * 0.95);
          flash = max(flash, shellBand * strength);
        }
      }
    }

    worldPos += totalDisp;
    vWakeCarve = clamp(carve, 0.0, 1.0);
    vShockFlash = clamp(flash, 0.0, 1.0);
  }

  vWorldPos = worldPos;
  vNormal = normalize(worldNormal);
  vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
  vCamDist = length(cameraPosition - worldPos);
  gl_Position = projectionMatrix * mvPos;
}
`;

export const CLOUD_FRAGMENT_SHADER = `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uShadowColor;
uniform vec3 uHorizonColor;
uniform float uTime;
uniform float uHgG;
uniform float uSilverIntensity;
uniform float uOpacity;
uniform float uBillboardMode;
uniform vec2 uRingFadeRange; // x = inner fade start, y = inner fade end
uniform vec2 uOuterFadeRange; // x = outer fade start, y = outer fade end
uniform float uFogNear;
uniform float uFogFar;

varying vec3 vNormal;
varying vec3 vWorldPos;
varying vec3 vCloudData;
varying vec2 vUv;
varying float vWakeCarve;
varying float vShockFlash;
varying float vCamDist;

// Fast zero-texture 3D hash & value noise for crisp cauliflower micro-billows & wispy fringes
float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3D(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);

  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));

  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);

  float nxy0 = mix(nx00, nx10, f.y);
  float nxy1 = mix(nx01, nx11, f.y);

  return mix(nxy0, nxy1, f.z);
}

float cloudFbm3(vec3 p) {
  float v = 0.62 * noise3D(p);
  v += 0.38 * noise3D(p * 2.18 + vec3(4.3, 1.9, 7.1));
  return v;
}

void main() {
  // Alpha fade for LOD 0 wake tunnel / shockwave hole carving
  float wakeAlpha = 1.0 - smoothstep(0.12, 0.92, vWakeCarve);
  if (wakeAlpha < 0.02) discard;

  vec3 geomN = normalize(vNormal);
  vec3 sunDir = normalize(uSunDir);
  vec3 viewDir = normalize(vWorldPos - cameraPosition);

  // Sample slowly-evolving world-space 3D billowing turbulence
  vec3 noisePos = vWorldPos * 0.048 + vec3(-uTime * 0.045, uTime * 0.02, -uTime * 0.02);
  float fbmLarge = cloudFbm3(noisePos);
  float fbmFine = noise3D(noisePos * 2.75 + vec3(11.4, -3.2, 5.7));

  // Perturb normal with 3D cloud billow lumps so sunlight carves crisp cauliflower detail
  vec3 bumpVec = vec3(fbmLarge - 0.5, (fbmFine - 0.5) * 0.85, (fbmLarge - fbmFine) * 0.7);
  vec3 N = normalize(geomN + bumpVec * (uBillboardMode > 0.5 ? 0.25 : 0.48));

  // RDR2-inspired subsurface wrap-diffuse lighting: dot(N, sunDir) * 0.5 + 0.5
  float wrapDiffuse = dot(N, sunDir) * 0.5 + 0.5;
  float directSun = max(dot(N, sunDir), 0.0);
  float crownH = clamp(vCloudData.x + (fbmLarge - 0.5) * 0.18, 0.0, 1.0);
  float densityAO = clamp(vCloudData.y, 0.25, 1.0);

  // Real cumulus shading: deep cool blue-slate flat condensation base, shadowed inter-puff crevices,
  // luminous warm creamy white sunlit upper cauliflower crowns + Beer-Powder multiple scattering
  float selfShadow = clamp(densityAO * (0.58 + 0.42 * fbmLarge), 0.18, 1.0);
  float directLit = pow(wrapDiffuse, 1.35) * 0.62 + directSun * 0.38;
  float verticalLit = smoothstep(0.05, 0.92, crownH);
  float powder = 1.0 - exp(-selfShadow * 2.4);
  float lightTerm = clamp((directLit * 0.68 + verticalLit * 0.34) * (0.42 + 0.62 * selfShadow) * (0.75 + 0.35 * powder), 0.0, 1.0);

  // Rich 3-stop real cloud color ramp: cool underbelly -> atmospheric shadow -> sunlit cream crown
  vec3 deepBaseCol = mix(uShadowColor * 0.66, uHorizonColor * 0.58, 0.32);
  vec3 midShadowCol = mix(uShadowColor * 0.96, uHorizonColor * 0.92, 0.28);
  vec3 brightCrownCol = mix(uSunColor, vec3(1.0, 0.99, 0.96), 0.48);

  vec3 baseCol = mix(deepBaseCol, midShadowCol, smoothstep(0.04, 0.46, lightTerm));
  baseCol = mix(baseCol, brightCrownCol, smoothstep(0.36, 0.88, lightTerm));

  // Subtle upward sky-bounce tint on shadowed upper crowns (like real clouds lit by blue zenith sky)
  float skyBounce = clamp(N.y * 0.5 + 0.5, 0.0, 1.0) * (1.0 - lightTerm) * 0.16;
  baseCol += mix(uHorizonColor, uShadowColor, 0.4) * skyBounce;

  // Henyey-Greenstein forward scattering for golden-hour silver-lining rims
  float cosTheta = dot(viewDir, sunDir);
  float g = clamp(uHgG, 0.1, 0.9);
  float g2 = g * g;
  float denom = max(0.06, 1.0 + g2 - 2.0 * g * cosTheta);
  float hgPhase = (1.0 - g2) / (12.5663706 * pow(denom, 1.5));

  // Silver-lining peaks along wispy thin cloud edges facing toward the sun
  float ndotv = abs(dot(geomN, -viewDir));
  float edgeThinness = 1.0 - ndotv;
  float silverMask = clamp(hgPhase * 0.48 * (0.35 + 1.05 * edgeThinness * edgeThinness) * (0.55 + 0.65 * fbmFine), 0.0, 1.45);
  vec3 silverTint = mix(uSunColor, vec3(1.0, 0.97, 0.88), 0.45);
  vec3 cloudCol = baseCol + silverTint * (silverMask * uSilverIntensity);

  // Subtle compression flash when a shockwave shell strikes LOD 0 clouds
  cloudCol += vec3(1.0, 0.96, 0.88) * (vShockFlash * 0.38);

  // Volumetric wispy silhouette & soft flat cumulus base fading
  float baseAlphaFade = smoothstep(0.0, 0.22, crownH);
  float shapeAlpha = 1.0;
  if (uBillboardMode > 0.5) {
    // Organic FBM-sculpted multi-tower cumulus impostor silhouette for distant horizon clouds
    vec2 p = vUv * 2.0 - 1.0;
    vec2 w = p + vec2(fbmLarge - 0.5, fbmFine - 0.5) * 0.22;
    float dMain = length(vec2(w.x * 0.84, (w.y - 0.08) * 1.02));
    float dLeft = length(vec2((w.x + 0.44) * 1.12, (w.y + 0.10) * 1.28));
    float dRight = length(vec2((w.x - 0.42) * 1.08, (w.y + 0.06) * 1.24));
    float dTowerL = length(vec2((w.x + 0.16) * 1.26, (w.y - 0.34) * 1.25));
    float dTowerR = length(vec2((w.x - 0.22) * 1.32, (w.y - 0.28) * 1.32));
    float lobe = min(min(dMain, min(dLeft, dRight)), min(dTowerL, dTowerR));
    float flatBase = smoothstep(-0.56, -0.18, p.y + (fbmLarge - 0.5) * 0.14);
    shapeAlpha = (1.0 - smoothstep(0.46, 0.92, lobe)) * flatBase;
    if (shapeAlpha < 0.02) discard;

    // Enhance vertical depth shading on horizon impostors so distant cumulus towers read 3D
    float impHeight = clamp((p.y + 0.55) / 1.35 + (fbmLarge - 0.5) * 0.2, 0.0, 1.0);
    cloudCol = mix(deepBaseCol, cloudCol, smoothstep(0.05, 0.65, impHeight));
  } else {
    // 3D volumetric puff clusters: solid sunlit billowy core + soft FBM-eroded cottony rim
    float wispFactor = clamp(vCloudData.z, 0.2, 1.0);
    float edgeDensity = ndotv * 1.15 + (fbmLarge - 0.42) * 0.62 + (fbmFine - 0.5) * 0.26;
    float rimWisp = smoothstep(0.16, 0.62, edgeDensity);
    shapeAlpha = rimWisp * (0.62 + 0.38 * baseAlphaFade) * (0.78 + 0.22 * wispFactor);
  }

  // Smooth ring transitions (prevents popping between LOD 0 -> LOD 1 -> LOD 2)
  float innerFade =
    uRingFadeRange.y > uRingFadeRange.x
      ? smoothstep(uRingFadeRange.x, uRingFadeRange.y, vCamDist)
      : 1.0;
  float outerFade =
    uOuterFadeRange.y > uOuterFadeRange.x
      ? (1.0 - smoothstep(uOuterFadeRange.x, uOuterFadeRange.y, vCamDist))
      : 1.0;

  // Smooth horizon aerial perspective blending
  float fogFactor = clamp((vCamDist - uFogNear) / max(1.0, uFogFar - uFogNear), 0.0, 0.86);
  cloudCol = mix(cloudCol, uHorizonColor, fogFactor);

  float finalAlpha = clamp(uOpacity * shapeAlpha * wakeAlpha * innerFade * outerFade, 0.0, 0.98);
  // Crisp alpha cutoff on depth-writing 3D clusters keeps silhouettes soft & wispy without z-box artifacts
  float cutoff = uBillboardMode > 0.5 ? 0.015 : 0.16;
  if (finalAlpha < cutoff) discard;

  gl_FragColor = vec4(cloudCol, finalAlpha);
}
`;

export interface CloudShaderMaterialOptions {
  sunDir?: Vector3;
  sunColor?: ColorRepresentation;
  shadowColor?: ColorRepresentation;
  horizonColor?: ColorRepresentation;
  hgG?: number;
  silverIntensity?: number;
  opacity?: number;
  wakeEnabled?: boolean;
  billboardMode?: boolean;
  wakeField?: VolumeWakeField;
  ringFadeRange?: [number, number];
  outerFadeRange?: [number, number];
  fogNear?: number;
  fogFar?: number;
}

export class CloudShaderMaterial extends ShaderMaterial {
  readonly isCloudShaderMaterial = true;

  constructor(options: CloudShaderMaterialOptions = {}) {
    const wakePos = options.wakeField
      ? options.wakeField.wakePos
      : new Float32Array(VOLUME_WAKE_MAX_SLOTS * 4);
    const wakeParams = options.wakeField
      ? options.wakeField.wakeParams
      : new Float32Array(VOLUME_WAKE_MAX_SLOTS * 4);
    const activeCount = options.wakeField ? options.wakeField.activeWakeCount : 0;
    const wakeTime = options.wakeField ? options.wakeField.time : 0;
    const isBillboard = Boolean(options.billboardMode);

    super({
      name: 'CloudShaderMaterial',
      vertexColors: true,
      transparent: true,
      // 3D volumetric clusters use FrontSide + depthWrite so overlapping domes self-occlude solidly like real clouds
      depthWrite: !isBillboard,
      side: isBillboard ? DoubleSide : FrontSide,
      uniforms: {
        uSunDir: { value: (options.sunDir ?? new Vector3(0.45, 0.72, 0.35)).clone().normalize() },
        uSunColor: { value: new Color(options.sunColor ?? 0xfff4e2) },
        uShadowColor: { value: new Color(options.shadowColor ?? 0x627a9c) },
        uHorizonColor: { value: new Color(options.horizonColor ?? 0xb8daf5) },
        uTime: { value: 0 },
        uHgG: { value: options.hgG ?? 0.68 },
        uSilverIntensity: { value: options.silverIntensity ?? 0.78 },
        uOpacity: { value: options.opacity ?? 0.94 },
        uBillboardMode: { value: isBillboard ? 1.0 : 0.0 },
        uWakeEnabled: { value: options.wakeEnabled ? 1.0 : 0.0 },
        uWakePos: { value: wakePos },
        uWakeParams: { value: wakeParams },
        uActiveWakeCount: { value: activeCount },
        uWakeTime: { value: wakeTime },
        uRingFadeRange: {
          value: new Vector2(
            options.ringFadeRange ? options.ringFadeRange[0] : 0,
            options.ringFadeRange ? options.ringFadeRange[1] : 0,
          ),
        },
        uOuterFadeRange: {
          value: new Vector2(
            options.outerFadeRange ? options.outerFadeRange[0] : 900,
            options.outerFadeRange ? options.outerFadeRange[1] : 1400,
          ),
        },
        uFogNear: { value: options.fogNear ?? 220 },
        uFogFar: { value: options.fogFar ?? 2200 },
      },
      vertexShader: CLOUD_VERTEX_SHADER,
      fragmentShader: CLOUD_FRAGMENT_SHADER,
    });
  }
}

// ============================================================================
// Procedural Pre-Allocated Cloud Cluster Geometries (Zero External Assets)
// ============================================================================

interface PuffSpec {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
}

// Towering convective cumulus cluster (14 sculpted domes with broad base shelf & cauliflower peaks)
const LOD0_PUFF_CLUSTER: readonly PuffSpec[] = [
  // Broad condensation base lobes
  { x: 0.0, y: 0.28, z: 0.0, rx: 1.25, ry: 0.72, rz: 1.15 },
  { x: -1.18, y: 0.22, z: 0.22, rx: 0.98, ry: 0.64, rz: 0.92 },
  { x: 1.16, y: 0.25, z: -0.18, rx: 1.02, ry: 0.68, rz: 0.94 },
  { x: 0.24, y: 0.20, z: 1.06, rx: 0.94, ry: 0.60, rz: 0.88 },
  { x: -0.28, y: 0.22, z: -1.02, rx: 0.92, ry: 0.62, rz: 0.86 },
  // Outer trailing wispy flanks
  { x: -1.96, y: 0.14, z: -0.18, rx: 0.74, ry: 0.46, rz: 0.68 },
  { x: 1.94, y: 0.16, z: 0.28, rx: 0.76, ry: 0.48, rz: 0.70 },
  // Mid-altitude billowing shoulders
  { x: -0.72, y: 0.78, z: 0.42, rx: 0.84, ry: 0.82, rz: 0.80 },
  { x: 0.78, y: 0.82, z: -0.34, rx: 0.86, ry: 0.86, rz: 0.82 },
  { x: -0.14, y: 0.72, z: -0.68, rx: 0.78, ry: 0.76, rz: 0.76 },
  { x: 0.22, y: 0.68, z: 0.66, rx: 0.76, ry: 0.74, rz: 0.74 },
  // Towering sunlit cauliflower turrets
  { x: -0.26, y: 1.38, z: -0.08, rx: 0.88, ry: 0.98, rz: 0.84 },
  { x: 0.56, y: 1.24, z: 0.22, rx: 0.74, ry: 0.86, rz: 0.72 },
  { x: -0.08, y: 1.92, z: 0.06, rx: 0.58, ry: 0.66, rz: 0.56 },
];

// Mid-range 6-puff towering convective silhouette
const LOD1_PUFF_CLUSTER: readonly PuffSpec[] = [
  { x: 0.0, y: 0.30, z: 0.0, rx: 1.32, ry: 0.78, rz: 1.16 },
  { x: -1.24, y: 0.22, z: 0.16, rx: 1.06, ry: 0.66, rz: 0.96 },
  { x: 1.22, y: 0.26, z: -0.14, rx: 1.08, ry: 0.68, rz: 0.94 },
  { x: -0.28, y: 1.08, z: -0.10, rx: 0.92, ry: 0.98, rz: 0.88 },
  { x: 0.58, y: 0.92, z: 0.24, rx: 0.78, ry: 0.82, rz: 0.76 },
  { x: -0.04, y: 1.66, z: 0.04, rx: 0.62, ry: 0.68, rz: 0.60 },
];

function billowDisplace(x: number, y: number, z: number): number {
  const n1 = Math.sin(x * 2.7 + y * 1.9) * Math.cos(z * 2.5 - y * 1.6);
  const n2 = Math.sin(x * 5.3 - z * 4.7 + y * 3.8) * 0.45;
  return (n1 + n2) * 0.11;
}

function buildCloudClusterGeometry(
  puffs: readonly PuffSpec[],
  widthSegs: number,
  heightSegs: number,
): BufferGeometry {
  const vertsPerPuff = (widthSegs + 1) * (heightSegs + 1);
  const indicesPerPuff = widthSegs * heightSegs * 6;
  const totalVerts = puffs.length * vertsPerPuff;
  const totalIndices = puffs.length * indicesPerPuff;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices = new Uint32Array(totalIndices);

  let minY = Infinity;
  let maxY = -Infinity;
  let vCursor = 0;
  let iCursor = 0;

  for (let p = 0; p < puffs.length; p++) {
    const puff = puffs[p];
    const baseVertex = vCursor;

    for (let iy = 0; iy <= heightSegs; iy++) {
      const v = iy / heightSegs;
      const phi = v * Math.PI;
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);

      for (let ix = 0; ix <= widthSegs; ix++) {
        const u = ix / widthSegs;
        const theta = u * Math.PI * 2;
        const nx = -Math.cos(theta) * sinPhi;
        const ny = cosPhi;
        const nz = Math.sin(theta) * sinPhi;

        // Gently flatten lower hemisphere for cumulus condensation base while keeping real 3D belly volume
        const flatBottom = ny < 0 ? 0.56 : 1.0;
        let px = puff.x + nx * puff.rx;
        let py = puff.y + ny * puff.ry * flatBottom;
        let pz = puff.z + nz * puff.rz;

        // Sculpt organic cauliflower lumps into the vertex shell
        const lump = billowDisplace(px, py, pz) * (ny < -0.25 ? 0.45 : 1.0);
        px += nx * lump * puff.rx;
        py += ny * lump * puff.ry;
        pz += nz * lump * puff.rz;

        if (py < minY) minY = py;
        if (py > maxY) maxY = py;

        const v3 = vCursor * 3;
        positions[v3] = px;
        positions[v3 + 1] = py;
        positions[v3 + 2] = pz;

        // Blend crisp local puff dome normal with macro cluster silhouette normal
        const mx = px * 0.28;
        const my = (py - 0.35) * 0.42;
        const mz = pz * 0.28;
        const bx = nx * 0.72 + mx * 0.28;
        const by = ny * 0.72 + my * 0.28;
        const bz = nz * 0.72 + mz * 0.28;
        const bLen = Math.hypot(bx, by, bz) || 1;
        normals[v3] = bx / bLen;
        normals[v3 + 1] = by / bLen;
        normals[v3 + 2] = bz / bLen;

        // Bake true inter-puff volumetric self-occlusion (deep soft crevices where puffs meet + overhead mass shadow)
        let occlusion = 0;
        for (let q = 0; q < puffs.length; q++) {
          if (q === p) continue;
          const other = puffs[q];
          const dx = (px - other.x) / (other.rx * 1.25);
          const dy = (py - other.y) / (other.ry * 1.25);
          const dz = (pz - other.z) / (other.rz * 1.25);
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < 1.35) {
            const pen = 1.0 - d2 / 1.35;
            // Overhead puffs cast stronger soft shadow on lower creases
            const overheadWeight = other.y > py ? 0.42 : 0.24;
            occlusion += pen * overheadWeight;
          }
        }
        const skyExposure = 0.58 + 0.42 * Math.max(0, ny);
        const volumetricAO = Math.max(0.28, Math.min(1.0, skyExposure * (1.0 - Math.min(0.68, occlusion))));

        const distFromCenter = Math.hypot(px * 0.36, pz * 0.36);
        colors[v3 + 1] = volumetricAO;
        colors[v3 + 2] = Math.max(0.32, 1.0 - distFromCenter * 0.24);

        const v2 = vCursor * 2;
        uvs[v2] = u;
        uvs[v2 + 1] = 1 - v;
        vCursor++;
      }
    }

    const row = widthSegs + 1;
    for (let iy = 0; iy < heightSegs; iy++) {
      for (let ix = 0; ix < widthSegs; ix++) {
        const a = baseVertex + iy * row + ix;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        indices[iCursor++] = a;
        indices[iCursor++] = c;
        indices[iCursor++] = b;
        indices[iCursor++] = b;
        indices[iCursor++] = c;
        indices[iCursor++] = d;
      }
    }
  }

  const ySpan = Math.max(0.001, maxY - minY);
  for (let i = 0; i < totalVerts; i++) {
    colors[i * 3] = (positions[i * 3 + 1] - minY) / ySpan;
  }

  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setAttribute('normal', new BufferAttribute(normals, 3));
  geo.setAttribute('color', new BufferAttribute(colors, 3));
  geo.setAttribute('uv', new BufferAttribute(uvs, 2));
  geo.setIndex(new BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

function buildHorizonImpostorGeometry(): BufferGeometry {
  // Single camera-facing quad centered at origin (taller cumulus aspect ratio for horizon towers)
  const positions = new Float32Array([
    -2.4, -0.70, 0,
     2.4, -0.70, 0,
     2.4,  1.85, 0,
    -2.4,  1.85, 0,
  ]);
  const normals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const colors = new Float32Array([
    0.05, 0.72, 0.85,
    0.05, 0.72, 0.85,
    1.0,  1.0,  0.95,
    1.0,  1.0,  0.95,
  ]);
  const uvs = new Float32Array([
    0, 0,
    1, 0,
    1, 1,
    0, 1,
  ]);
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);

  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setAttribute('normal', new BufferAttribute(normals, 3));
  geo.setAttribute('color', new BufferAttribute(colors, 3));
  geo.setAttribute('uv', new BufferAttribute(uvs, 2));
  geo.setIndex(new BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

// ============================================================================
// One-Entity-Per-LOD Cloud Ring Entities (1 Draw Call Each)
// ============================================================================

export interface CloudRingEntityOptions {
  count: number;
  minRadius: number;
  maxRadius: number;
  baseY: number;
  heightSpread: number;
  minScale: number;
  maxScale: number;
  seed?: number;
  wakeField?: VolumeWakeField;
  sunDir?: Vector3;
  sunColor?: ColorRepresentation;
  shadowColor?: ColorRepresentation;
  horizonColor?: ColorRepresentation;
  fogNear?: number;
  fogFar?: number;
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0 || 1337;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// Module-level zero-allocation scratch objects for matrix recycling
const _tmpPos = new Vector3();
const _tmpQuat = new Quaternion();
const _tmpScale = new Vector3();
const _tmpMat4 = new Matrix4();
const _yAxis = new Vector3(0, 1, 0);

abstract class BaseCloudLODEntity {
  readonly lodLevel: 0 | 1 | 2;
  readonly mesh: InstancedMesh;
  readonly geometry: BufferGeometry;
  readonly material: CloudShaderMaterial;
  readonly count: number;
  readonly minRadius: number;
  readonly maxRadius: number;

  // Flat SoA instance state (zero per-frame heap allocations!)
  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;
  readonly scaleX: Float32Array;
  readonly scaleY: Float32Array;
  readonly scaleZ: Float32Array;
  readonly yaw: Float32Array;

  private readonly _wrapSpan: number;

  constructor(
    lodLevel: 0 | 1 | 2,
    geometry: BufferGeometry,
    material: CloudShaderMaterial,
    options: CloudRingEntityOptions,
  ) {
    this.lodLevel = lodLevel;
    this.geometry = geometry;
    this.material = material;
    this.count = Math.max(1, options.count);
    this.minRadius = options.minRadius;
    this.maxRadius = options.maxRadius;
    this._wrapSpan = this.maxRadius * 2;

    this.posX = new Float32Array(this.count);
    this.posY = new Float32Array(this.count);
    this.posZ = new Float32Array(this.count);
    this.scaleX = new Float32Array(this.count);
    this.scaleY = new Float32Array(this.count);
    this.scaleZ = new Float32Array(this.count);
    this.yaw = new Float32Array(this.count);

    const rand = seededRand((options.seed ?? 4207) + lodLevel * 9173);
    const minR2 = this.minRadius * this.minRadius;
    const maxR2 = this.maxRadius * this.maxRadius;

    for (let i = 0; i < this.count; i++) {
      // Uniform-area disk/annulus scatter
      const angle = rand() * Math.PI * 2;
      const r = Math.sqrt(minR2 + rand() * (maxR2 - minR2));
      this.posX[i] = Math.cos(angle) * r;
      this.posZ[i] = Math.sin(angle) * r;
      this.posY[i] = options.baseY + (rand() - 0.25) * options.heightSpread;

      const s = options.minScale + rand() * (options.maxScale - options.minScale);
      this.scaleX[i] = s * (0.88 + rand() * 0.44);
      // Real convective vertical proportions (some broad humilis, some tall towering mediocris)
      this.scaleY[i] = s * (0.95 + rand() * 0.58);
      this.scaleZ[i] = s * (0.86 + rand() * 0.44);
      this.yaw[i] = rand() * Math.PI * 2;
    }

    this.mesh = new InstancedMesh(this.geometry, this.material, this.count);
    this.mesh.name = `CloudLOD${lodLevel}Entity`;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2 - lodLevel; // Render farthest LOD2 first, then LOD1, then LOD0
    this.updateMatrices(0, 0, 0, 0, 0);
  }

  /**
   * Advances wind drift and seamlessly wraps/recycles cloud positions around `(camX, camZ)`
   * with zero per-frame allocations.
   */
  updateMatrices(
    dt: number,
    camX: number,
    camZ: number,
    windX: number,
    windZ: number,
  ): void {
    const halfSpan = this.maxRadius;
    const fullSpan = this._wrapSpan;
    const minR2 = this.minRadius * this.minRadius;
    const maxR2 = this.maxRadius * this.maxRadius;
    const dxWind = windX * dt;
    const dzWind = windZ * dt;

    for (let i = 0; i < this.count; i++) {
      let x = this.posX[i] + dxWind;
      let z = this.posZ[i] + dzWind;

      // Toroidal wrap around camera in X and Z so clouds stream endlessly
      let rx = x - camX;
      let rz = z - camZ;
      if (rx > halfSpan) {
        rx -= fullSpan;
        x = camX + rx;
      } else if (rx < -halfSpan) {
        rx += fullSpan;
        x = camX + rx;
      }
      if (rz > halfSpan) {
        rz -= fullSpan;
        z = camZ + rz;
      } else if (rz < -halfSpan) {
        rz += fullSpan;
        z = camZ + rz;
      }

      this.posX[i] = x;
      this.posZ[i] = z;

      const dist2 = rx * rx + rz * rz;
      const inBand = dist2 >= minR2 && dist2 <= maxR2;
      if (!inBand) {
        // Collapse out-of-band instances cleanly to zero scale (keeps 1 draw call, zero realloc)
        _tmpPos.set(x, this.posY[i], z);
        _tmpQuat.identity();
        _tmpScale.set(0, 0, 0);
      } else {
        _tmpPos.set(x, this.posY[i], z);
        if (this.lodLevel === 2) {
          _tmpQuat.identity();
        } else {
          _tmpQuat.setFromAxisAngle(_yAxis, this.yaw[i]);
        }
        _tmpScale.set(this.scaleX[i], this.scaleY[i], this.scaleZ[i]);
      }

      _tmpMat4.compose(_tmpPos, _tmpQuat, _tmpScale);
      this.mesh.setMatrixAt(i, _tmpMat4);
    }

    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
  }
}

/**
 * LOD 0 (< 300m): Detailed 14-puff towering 3D cumulus clusters with interactive VolumeWakeField displacement.
 */
export class CloudLOD0Entity extends BaseCloudLODEntity {
  constructor(options: Partial<CloudRingEntityOptions> = {}) {
    const minRadius = options.minRadius ?? 0;
    const maxRadius = options.maxRadius ?? 300;
    const geo = buildCloudClusterGeometry(LOD0_PUFF_CLUSTER, 10, 7);
    const mat = new CloudShaderMaterial({
      sunDir: options.sunDir,
      sunColor: options.sunColor,
      shadowColor: options.shadowColor,
      horizonColor: options.horizonColor,
      opacity: 0.96,
      wakeEnabled: true,
      billboardMode: false,
      wakeField: options.wakeField,
      ringFadeRange: [0, 0],
      outerFadeRange: [maxRadius * 0.78, maxRadius],
      fogNear: options.fogNear ?? 180,
      fogFar: options.fogFar ?? 1800,
    });
    super(0, geo, mat, {
      count: options.count ?? 28,
      minRadius,
      maxRadius,
      baseY: options.baseY ?? 95,
      heightSpread: options.heightSpread ?? 24,
      minScale: options.minScale ?? 10,
      maxScale: options.maxScale ?? 20,
      seed: options.seed,
      wakeField: options.wakeField,
    });
  }
}

/**
 * LOD 1 (300m–1.2km): Simplified 6-puff towering 3D cumulus silhouettes (1 draw call).
 */
export class CloudLOD1Entity extends BaseCloudLODEntity {
  constructor(options: Partial<CloudRingEntityOptions> = {}) {
    const minRadius = options.minRadius ?? 300;
    const maxRadius = options.maxRadius ?? 1200;
    const geo = buildCloudClusterGeometry(LOD1_PUFF_CLUSTER, 7, 5);
    const mat = new CloudShaderMaterial({
      sunDir: options.sunDir,
      sunColor: options.sunColor,
      shadowColor: options.shadowColor,
      horizonColor: options.horizonColor,
      opacity: 0.92,
      wakeEnabled: false,
      billboardMode: false,
      ringFadeRange: [minRadius * 0.92, minRadius * 1.15],
      outerFadeRange: [maxRadius * 0.84, maxRadius],
      fogNear: options.fogNear ?? 220,
      fogFar: options.fogFar ?? 2100,
    });
    super(1, geo, mat, {
      count: options.count ?? 56,
      minRadius,
      maxRadius,
      baseY: options.baseY ?? 105,
      heightSpread: options.heightSpread ?? 34,
      minScale: options.minScale ?? 18,
      maxScale: options.maxScale ?? 34,
      seed: options.seed,
    });
  }
}

/**
 * LOD 2 (1.2km+): Camera-facing FBM-sculpted cumulus horizon impostors (1 draw call).
 */
export class CloudLOD2Entity extends BaseCloudLODEntity {
  constructor(options: Partial<CloudRingEntityOptions> = {}) {
    const minRadius = options.minRadius ?? 1200;
    const maxRadius = options.maxRadius ?? 2500;
    const geo = buildHorizonImpostorGeometry();
    const mat = new CloudShaderMaterial({
      sunDir: options.sunDir,
      sunColor: options.sunColor,
      shadowColor: options.shadowColor,
      horizonColor: options.horizonColor,
      opacity: 0.78,
      wakeEnabled: false,
      billboardMode: true,
      ringFadeRange: [minRadius * 0.94, minRadius * 1.12],
      outerFadeRange: [maxRadius * 0.85, maxRadius],
      fogNear: options.fogNear ?? 300,
      fogFar: options.fogFar ?? 2600,
    });
    super(2, geo, mat, {
      count: options.count ?? 72,
      minRadius,
      maxRadius,
      baseY: options.baseY ?? 118,
      heightSpread: options.heightSpread ?? 46,
      minScale: options.minScale ?? 38,
      maxScale: options.maxScale ?? 68,
      seed: options.seed,
    });
  }
}

// ============================================================================
// Unified 3-Tier CloudLODSystem (3 Total Draw Calls for Infinite Multi-km Sky)
// ============================================================================

export interface CloudLODSystemOptions {
  wakeField?: VolumeWakeField;
  seed?: number;
  /** Cloud deck altitude in meters (default 95m). */
  cloudBaseY?: number;
  /** Horizontal wind drift in meters/sec (default [2.2, 0.8]). */
  windVelocity?: [number, number];
  /** Optional custom ring counts [lod0, lod1, lod2]. */
  counts?: [number, number, number];
  /** Optional custom scale multiplier (useful for compact demo worlds). */
  scaleMultiplier?: number;
  sunDir?: Vector3;
  sunColor?: ColorRepresentation;
  shadowColor?: ColorRepresentation;
  horizonColor?: ColorRepresentation;
  fogNear?: number;
  fogFar?: number;
}

export interface CloudAtmosphereOptions {
  sunDir?: Vector3;
  sunColor?: ColorRepresentation;
  shadowColor?: ColorRepresentation;
  horizonColor?: ColorRepresentation;
  silverIntensity?: number;
  fogNear?: number;
  fogFar?: number;
}

export class CloudLODSystem {
  readonly group = new Group();
  readonly wakeField: VolumeWakeField;
  readonly lod0: CloudLOD0Entity;
  readonly lod1: CloudLOD1Entity;
  readonly lod2: CloudLOD2Entity;
  readonly windVelocity = new Vector2(2.2, 0.8);

  constructor(options: CloudLODSystemOptions = {}) {
    this.wakeField = options.wakeField ?? new VolumeWakeField();
    const baseY = options.cloudBaseY ?? 95;
    const scaleMul = options.scaleMultiplier ?? 1.0;
    const counts = options.counts ?? [28, 56, 72];
    if (options.windVelocity) {
      this.windVelocity.set(options.windVelocity[0], options.windVelocity[1]);
    }

    this.lod0 = new CloudLOD0Entity({
      count: counts[0],
      minRadius: 0,
      maxRadius: 300,
      baseY,
      heightSpread: 22 * scaleMul,
      minScale: 10 * scaleMul,
      maxScale: 20 * scaleMul,
      seed: options.seed,
      wakeField: this.wakeField,
      sunDir: options.sunDir,
      sunColor: options.sunColor,
      shadowColor: options.shadowColor,
      horizonColor: options.horizonColor,
      fogNear: options.fogNear,
      fogFar: options.fogFar,
    });

    this.lod1 = new CloudLOD1Entity({
      count: counts[1],
      minRadius: 300,
      maxRadius: 1200,
      baseY: baseY + 10 * scaleMul,
      heightSpread: 32 * scaleMul,
      minScale: 18 * scaleMul,
      maxScale: 34 * scaleMul,
      seed: options.seed,
      sunDir: options.sunDir,
      sunColor: options.sunColor,
      shadowColor: options.shadowColor,
      horizonColor: options.horizonColor,
      fogNear: options.fogNear,
      fogFar: options.fogFar,
    });

    this.lod2 = new CloudLOD2Entity({
      count: counts[2],
      minRadius: 1200,
      maxRadius: 2500,
      baseY: baseY + 22 * scaleMul,
      heightSpread: 44 * scaleMul,
      minScale: 38 * scaleMul,
      maxScale: 68 * scaleMul,
      seed: options.seed,
      sunDir: options.sunDir,
      sunColor: options.sunColor,
      shadowColor: options.shadowColor,
      horizonColor: options.horizonColor,
      fogNear: options.fogNear,
      fogFar: options.fogFar,
    });

    this.group.name = 'CloudLODSystem';
    this.group.add(this.lod2.mesh);
    this.group.add(this.lod1.mesh);
    this.group.add(this.lod0.mesh);
  }

  /**
   * Updates wind drift, recycles cloud rings around the camera, and syncs wake uniforms (zero allocations).
   */
  update(dt: number, cameraPos: { x: number; y: number; z: number }, elapsedTime: number): void {
    const wx = this.windVelocity.x;
    const wz = this.windVelocity.y;

    this.lod0.updateMatrices(dt, cameraPos.x, cameraPos.z, wx, wz);
    this.lod1.updateMatrices(dt, cameraPos.x, cameraPos.z, wx * 0.85, wz * 0.85);
    this.lod2.updateMatrices(dt, cameraPos.x, cameraPos.z, wx * 0.65, wz * 0.65);

    this.lod0.material.uniforms.uTime.value = elapsedTime;
    this.lod1.material.uniforms.uTime.value = elapsedTime;
    this.lod2.material.uniforms.uTime.value = elapsedTime;

    this.wakeField.syncUniforms(this.lod0.material.uniforms);
  }

  /**
   * Synchronizes sun lighting, silver-lining intensity, and horizon fog across all 3 LOD tiers.
   */
  applyAtmosphere(opts: CloudAtmosphereOptions): void {
    const mats = [this.lod0.material, this.lod1.material, this.lod2.material];
    for (let i = 0; i < mats.length; i++) {
      const u = mats[i].uniforms;
      if (opts.sunDir) (u.uSunDir.value as Vector3).copy(opts.sunDir).normalize();
      if (opts.sunColor !== undefined) (u.uSunColor.value as Color).set(opts.sunColor);
      if (opts.shadowColor !== undefined) (u.uShadowColor.value as Color).set(opts.shadowColor);
      if (opts.horizonColor !== undefined) (u.uHorizonColor.value as Color).set(opts.horizonColor);
      if (opts.silverIntensity !== undefined) u.uSilverIntensity.value = opts.silverIntensity;
      if (opts.fogNear !== undefined) u.uFogNear.value = opts.fogNear;
      if (opts.fogFar !== undefined) u.uFogFar.value = opts.fogFar;
      mats[i].uniformsNeedUpdate = true;
    }
  }

  dispose(): void {
    this.lod0.dispose();
    this.lod1.dispose();
    this.lod2.dispose();
  }
}
