import { SRGBColorSpace } from '../../math/index.js';
import { GLSL3, type GLSLVersion } from '../../core/constants.js';
import {
  ACESFilmicToneMapping,
  BasicShadowMap,
  CineonToneMapping,
  LinearToneMapping,
  NoToneMapping,
  ReinhardToneMapping,
} from './constants.js';
import { createWebGLShader, formatShaderLog } from './WebGLShader.js';
import { WebGLUniforms } from './WebGLUniforms.js';

export interface OnBeforeCompileShader {
  name: string;
  uniforms: Record<string, { value: unknown }>;
  vertexShader: string;
  fragmentShader: string;
}

export interface ProgramParameters {
  shaderID: 'basic' | 'lambert' | 'phong' | 'standard' | 'physical' | 'sprite' | 'line' | 'points' | 'custom';
  shaderName: string;
  precision: 'highp' | 'mediump' | 'lowp';
  glslVersion: GLSLVersion;
  vertexShader: string;
  fragmentShader: string;
  compiledVertexShader?: string;
  compiledFragmentShader?: string;
  defines: Record<string, unknown>;
  isRawShaderMaterial: boolean;
  instancing: boolean;
  instancingColor: boolean;
  skinning?: boolean;
  maxBones?: number;
  map: boolean;
  alphaMap: boolean;
  emissiveMap: boolean;
  normalMap?: boolean;
  bumpMap?: boolean;
  roughnessMap?: boolean;
  metalnessMap?: boolean;
  aoMap?: boolean;
  displacementMap?: boolean;
  specularMap?: boolean;
  vertexColors: boolean;
  vertexAlphas: boolean;
  vertexAo?: boolean;
  vertexSpawnPop?: boolean;
  flatShading: boolean;
  doubleSided: boolean;
  flipSided: boolean;
  fog: boolean;
  fogExp2: boolean;
  alphaTest: number;
  toneMapping: number;
  outputColorSpace: string;
  numDirLights: number;
  numHemiLights: number;
  numPointLights: number;
  numSpotLights?: number;
  numDirLightShadows?: number;
  shadowMapEnabled?: boolean;
  shadowMapType?: number;
  numClippingPlanes?: number;
  clipIntersection?: boolean;
  sizeAttenuation: boolean;
  logarithmicDepthBuffer?: boolean;
  customProgramCacheKey: string;
}

export interface AttributeLocationInfo {
  type: number;
  location: number;
  locationSize: number;
}

export interface ProgramRendererLike {
  getContext(): WebGL2RenderingContext;
}

let _programId = 0;

function generateDefines(defines: Record<string, unknown>): string {
  const chunks: string[] = [];
  for (const name of Object.keys(defines)) {
    const value = defines[name];
    if (value === false || value === undefined) continue;
    chunks.push(`#define ${name} ${value}`);
  }
  return chunks.join('\n');
}

function getToneMappingGLSL(toneMapping: number): string {
  switch (toneMapping) {
    case LinearToneMapping:
      return `vec3 toneMapping(vec3 color) { return color * toneMappingExposure; }`;
    case ReinhardToneMapping:
      return `vec3 toneMapping(vec3 color) {
  color *= toneMappingExposure;
  return clamp(color / (vec3(1.0) + color), 0.0, 1.0);
}`;
    case CineonToneMapping:
      return `vec3 toneMapping(vec3 color) {
  color *= toneMappingExposure;
  color = max(vec3(0.0), color - 0.004);
  return pow((color * (6.2 * color + 0.5)) / (color * (6.2 * color + 1.7) + 0.06), vec3(2.2));
}`;
    case ACESFilmicToneMapping:
      return `vec3 toneMapping(vec3 color) {
  color *= toneMappingExposure / 0.6;
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((color * (a * color + b)) / (color * (c * color + d) + e), 0.0, 1.0);
}`;
    case NoToneMapping:
    default:
      return `vec3 toneMapping(vec3 color) { return color; }`;
  }
}

function getOutputColorSpaceGLSL(colorSpace: string): string {
  if (colorSpace === SRGBColorSpace) {
    return `vec4 linearToOutputTexel(vec4 value) {
  vec3 c = max(value.rgb, vec3(0.0));
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return vec4(mix(hi, lo, step(c, vec3(0.0031308))), value.a);
}`;
  }
  return `vec4 linearToOutputTexel(vec4 value) { return value; }`;
}

function getFogFragmentGLSL(fog: boolean, fogExp2: boolean): string {
  if (!fog) return '';
  if (fogExp2) {
    return `float _fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, clamp(_fogFactor, 0.0, 1.0));`;
  }
  return `float _fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, _fogFactor);`;
}

function getClippingFragmentGLSL(numPlanes: number, clipIntersection: boolean): string {
  if (numPlanes <= 0) return '';
  if (clipIntersection) {
    return `bool _clipped = true;
  for (int i = 0; i < ${numPlanes}; i++) {
    vec4 _plane = clippingPlanes[i];
    _clipped = (dot(vClipPosition, _plane.xyz) > _plane.w) && _clipped;
  }
  if (_clipped) discard;`;
  }
  return `for (int i = 0; i < ${numPlanes}; i++) {
    vec4 _plane = clippingPlanes[i];
    if (dot(vClipPosition, _plane.xyz) > _plane.w) discard;
  }`;
}

function getBuiltinDefines(params: ProgramParameters): string {
  return [
    params.vertexColors ? '#define USE_COLOR' : '',
    params.vertexAo ? '#define USE_AO' : '',
    params.vertexSpawnPop ? '#define USE_SPAWN_POP' : '',
    params.instancing ? '#define USE_INSTANCING' : '',
    params.instancingColor ? '#define USE_INSTANCING_COLOR' : '',
    params.skinning ? '#define USE_SKINNING' : '',
    params.doubleSided ? '#define DOUBLE_SIDED' : '',
    params.flipSided ? '#define FLIP_SIDED' : '',
    params.flatShading ? '#define FLAT_SHADED' : '',
    params.map ? '#define USE_MAP' : '',
    params.alphaMap ? '#define USE_ALPHAMAP' : '',
    params.emissiveMap ? '#define USE_EMISSIVEMAP' : '',
    params.normalMap ? '#define USE_NORMALMAP' : '',
    params.bumpMap ? '#define USE_BUMPMAP' : '',
    params.roughnessMap ? '#define USE_ROUGHNESSMAP' : '',
    params.metalnessMap ? '#define USE_METALNESSMAP' : '',
    params.aoMap ? '#define USE_AOMAP' : '',
    params.displacementMap ? '#define USE_DISPLACEMENTMAP' : '',
    params.specularMap ? '#define USE_SPECULARMAP' : '',
    params.shadowMapEnabled ? '#define USE_SHADOWMAP' : '',
    params.fog ? '#define USE_FOG' : '',
    params.fog && params.fogExp2 ? '#define FOG_EXP2' : '',
    params.logarithmicDepthBuffer ? '#define USE_LOGARITHMIC_DEPTH_BUFFER' : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function isLitShader(shaderID: ProgramParameters['shaderID']): boolean {
  return (
    shaderID === 'lambert' ||
    shaderID === 'phong' ||
    shaderID === 'standard' ||
    shaderID === 'physical'
  );
}

export function buildBuiltinShaderChunks(params: ProgramParameters): Record<string, string> {
  const fogFrag = getFogFragmentGLSL(params.fog, params.fogExp2);
  const instancingNormal = params.instancing
    ? 'transformedNormal = mat3(instanceMatrix) * transformedNormal;'
    : '';
  const instancingPos = params.instancing ? 'mvPosition = instanceMatrix * mvPosition;' : '';
  const instancingWorldPos = params.instancing ? 'worldPosition = instanceMatrix * worldPosition;' : '';
  const lit = isLitShader(params.shaderID);
  const skinning = Boolean(params.skinning && (params.maxBones ?? 0) > 0);

  const skinNormalChunk = skinning
    ? `mat4 _boneMatX = boneMatrices[int(skinIndex.x)];
  mat4 _boneMatY = boneMatrices[int(skinIndex.y)];
  mat4 _boneMatZ = boneMatrices[int(skinIndex.z)];
  mat4 _boneMatW = boneMatrices[int(skinIndex.w)];
  mat4 _skinMatrix = skinWeight.x * _boneMatX + skinWeight.y * _boneMatY + skinWeight.z * _boneMatZ + skinWeight.w * _boneMatW;
  _skinMatrix = bindMatrixInverse * _skinMatrix * bindMatrix;
  transformedNormal = vec4(_skinMatrix * vec4(transformedNormal, 0.0)).xyz;`
    : '';

  const skinVertexChunk = skinning
    ? `vec4 _skinVertex = bindMatrix * vec4(transformed, 1.0);
  vec4 _skinned = vec4(0.0);
  _skinned += boneMatrices[int(skinIndex.x)] * _skinVertex * skinWeight.x;
  _skinned += boneMatrices[int(skinIndex.y)] * _skinVertex * skinWeight.y;
  _skinned += boneMatrices[int(skinIndex.z)] * _skinVertex * skinWeight.z;
  _skinned += boneMatrices[int(skinIndex.w)] * _skinVertex * skinWeight.w;
  transformed = (bindMatrixInverse * _skinned).xyz;`
    : '';

  const displacementChunk = params.displacementMap
    ? `transformed += normalize(objectNormal) * (texture2D(displacementMap, (uvTransform * vec3(uv, 1.0)).xy).x * displacementScale + displacementBias);`
    : '';

  const beginVertexChunk = params.vertexSpawnPop
    ? `vec3 transformed = vec3(position);
  if (spawnTime > 0.0) {
    float _popAge = max(0.0, uCurrentTime - spawnTime);
    float _popScale = mix(0.5, 1.0, clamp(_popAge / 0.1, 0.0, 1.0));
    transformed = voxelCenter + (transformed - voxelCenter) * _popScale;
  }
  ${displacementChunk}
  ${skinVertexChunk}`
    : `vec3 transformed = vec3(position);
  ${displacementChunk}
  ${skinVertexChunk}`;

  return {
    common: '',
    beginnormal_vertex: lit ? 'vec3 objectNormal = vec3(normal);' : '',
    defaultnormal_vertex: lit
      ? `vec3 transformedNormal = objectNormal;
  ${skinNormalChunk}
  ${instancingNormal}
  transformedNormal = normalMatrix * transformedNormal;
  vViewNormal = normalize(transformedNormal);`
      : '',
    begin_vertex: beginVertexChunk,
    project_vertex: lit
      ? `vec4 mvPosition = vec4(transformed, 1.0);
  ${instancingPos}
  mvPosition = modelViewMatrix * mvPosition;
  if (uPlanetCurvatureInv2R > 0.0) {
    vec3 _relW = mvPosition.xyz * mat3(viewMatrix);
    float _h2 = _relW.x * _relW.x + _relW.z * _relW.z;
    float _drop = min(_h2 * uPlanetCurvatureInv2R, 650000.0);
    mvPosition.xyz -= viewMatrix[1].xyz * _drop;
  }
  vViewPosition = -mvPosition.xyz;
  gl_Position = projectionMatrix * mvPosition;`
      : `vec4 mvPosition = vec4(transformed, 1.0);
  ${instancingPos}
  mvPosition = modelViewMatrix * mvPosition;
  if (uPlanetCurvatureInv2R > 0.0) {
    vec3 _relW = mvPosition.xyz * mat3(viewMatrix);
    float _h2 = _relW.x * _relW.x + _relW.z * _relW.z;
    float _drop = min(_h2 * uPlanetCurvatureInv2R, 650000.0);
    mvPosition.xyz -= viewMatrix[1].xyz * _drop;
  }
  gl_Position = projectionMatrix * mvPosition;`,
    worldpos_vertex: `vec4 worldPosition = vec4(transformed, 1.0);
  ${instancingWorldPos}
  worldPosition = modelMatrix * worldPosition;`,
    opaque_fragment: 'gl_FragColor = vec4(outgoingLight, diffuseColor.a);',
    output_fragment: 'gl_FragColor = vec4(outgoingLight, diffuseColor.a);',
    tonemapping_fragment: 'gl_FragColor.rgb = toneMapping(gl_FragColor.rgb);',
    colorspace_fragment: 'gl_FragColor = linearToOutputTexel(gl_FragColor);',
    encodings_fragment: 'gl_FragColor = linearToOutputTexel(gl_FragColor);',
    fog_fragment: fogFrag,
    dithering_fragment: '',
    logdepthbuf_pars_vertex: params.logarithmicDepthBuffer
      ? `#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
  varying float vFragDepth;
  varying float vIsPerspective;
#endif`
      : '',
    logdepthbuf_vertex: params.logarithmicDepthBuffer
      ? `#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
  vFragDepth = 1.0 + gl_Position.w;
  vIsPerspective = projectionMatrix[2][3] == -1.0 ? 1.0 : 0.0;
#endif`
      : '',
    logdepthbuf_pars_fragment: params.logarithmicDepthBuffer
      ? `#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
  uniform float logDepthBufFC;
  varying float vFragDepth;
  varying float vIsPerspective;
#endif`
      : '',
    logdepthbuf_fragment: params.logarithmicDepthBuffer
      ? `#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
  gl_FragDepth = vIsPerspective == 0.0 ? gl_FragCoord.z : log2(max(1e-6, vFragDepth)) * logDepthBufFC * 0.5;
#endif`
      : '',
  };
}

const INCLUDE_PATTERN = /^[ \t]*#include[ \t]+<([\w\d_]+)>/gm;

export function resolveShaderIncludes(source: string, chunks: Record<string, string>): string {
  let result = source;
  for (let pass = 0; pass < 4; pass++) {
    if (!result.includes('#include')) break;
    let replaced = false;
    result = result.replace(INCLUDE_PATTERN, (_match, name: string) => {
      replaced = true;
      return chunks[name] ?? '';
    });
    if (!replaced) break;
  }
  return result;
}

function getShadowHelperGLSL(shadowMapType: number): string {
  const isBasic = shadowMapType === BasicShadowMap;
  if (isBasic) {
    return `float getShadow(sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord) {
  vec3 sc = shadowCoord.xyz / max(shadowCoord.w, 1e-6);
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z < 0.0 || sc.z > 1.0) return 1.0;
  float depth = texture2D(shadowMap, sc.xy).r;
  float lit = (sc.z + shadowBias) <= depth ? 1.0 : 0.0;
  return mix(1.0, lit, shadowIntensity);
}`;
  }
  return `float getShadow(sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord) {
  vec3 sc = shadowCoord.xyz / max(shadowCoord.w, 1e-6);
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z < 0.0 || sc.z > 1.0) return 1.0;
  vec2 texel = (vec2(1.0) / max(shadowMapSize, vec2(1.0))) * max(shadowRadius, 0.5);
  float compareZ = sc.z + shadowBias;
  float sum = 0.0;
  sum += compareZ <= texture2D(shadowMap, sc.xy + vec2(-texel.x, -texel.y)).r ? 1.0 : 0.0;
  sum += compareZ <= texture2D(shadowMap, sc.xy + vec2(0.0, -texel.y)).r ? 1.0 : 0.0;
  sum += compareZ <= texture2D(shadowMap, sc.xy + vec2(texel.x, -texel.y)).r ? 1.0 : 0.0;
  sum += compareZ <= texture2D(shadowMap, sc.xy + vec2(-texel.x, 0.0)).r ? 1.0 : 0.0;
  sum += compareZ <= texture2D(shadowMap, sc.xy).r ? 1.0 : 0.0;
  sum += compareZ <= texture2D(shadowMap, sc.xy + vec2(texel.x, 0.0)).r ? 1.0 : 0.0;
  sum += compareZ <= texture2D(shadowMap, sc.xy + vec2(-texel.x, texel.y)).r ? 1.0 : 0.0;
  sum += compareZ <= texture2D(shadowMap, sc.xy + vec2(0.0, texel.y)).r ? 1.0 : 0.0;
  sum += compareZ <= texture2D(shadowMap, sc.xy + vec2(texel.x, texel.y)).r ? 1.0 : 0.0;
  return mix(1.0, sum / 9.0, shadowIntensity);
}`;
}

export function buildBuiltinShaderTemplates(params: ProgramParameters): { vertex: string; fragment: string } {
  const toneGLSL = getToneMappingGLSL(params.toneMapping);
  const outGLSL = getOutputColorSpaceGLSL(params.outputColorSpace);
  const definesGLSL = getBuiltinDefines(params);
  const numClip = params.numClippingPlanes ?? 0;
  const clipParsVert = numClip > 0 ? 'varying vec3 vClipPosition;' : '';
  const clipVert = numClip > 0 ? 'vClipPosition = -mvPosition.xyz;' : '';
  const clipParsFrag =
    numClip > 0 ? `uniform vec4 clippingPlanes[${numClip}];\nvarying vec3 vClipPosition;` : '';
  const clipFrag = getClippingFragmentGLSL(numClip, Boolean(params.clipIntersection));

  if (params.shaderID === 'sprite') {
    const hasUV = params.map || params.alphaMap;
    const vertex = `
precision ${params.precision} float;
precision ${params.precision} int;
${definesGLSL}
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform vec3 cameraPosition;
uniform vec2 center;
uniform float rotation;
${hasUV ? 'uniform mat3 uvTransform;\nattribute vec2 uv;\nvarying vec2 vUv;' : ''}
attribute vec3 position;
${params.fog ? 'varying float vFogDepth;' : ''}
${clipParsVert}
#include <common>
#include <logdepthbuf_pars_vertex>

void main() {
  vec4 mvPosition = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vec2 scale;
  scale.x = length(vec3(modelMatrix[0].x, modelMatrix[0].y, modelMatrix[0].z));
  scale.y = length(vec3(modelMatrix[1].x, modelMatrix[1].y, modelMatrix[1].z));
  ${
    !params.sizeAttenuation
      ? `bool isPerspective = (projectionMatrix[2][3] == -1.0);
  if (isPerspective) scale *= -mvPosition.z;`
      : ''
  }
  vec2 alignedPosition = (position.xy - (center - vec2(0.5))) * scale;
  vec2 rotatedPosition;
  rotatedPosition.x = cos(rotation) * alignedPosition.x - sin(rotation) * alignedPosition.y;
  rotatedPosition.y = sin(rotation) * alignedPosition.x + cos(rotation) * alignedPosition.y;
  mvPosition.xy += rotatedPosition;
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
  ${hasUV ? 'vUv = (uvTransform * vec3(uv, 1.0)).xy;' : ''}
  ${params.fog ? 'vFogDepth = -mvPosition.z;' : ''}
  ${clipVert}
}`;

    const fragment = `
precision ${params.precision} float;
precision ${params.precision} int;
${definesGLSL}
uniform vec3 diffuse;
uniform float opacity;
uniform float toneMappingExposure;
${params.map ? 'uniform sampler2D map;\nvarying vec2 vUv;' : ''}
${params.alphaMap ? `uniform sampler2D alphaMap;\n${params.map ? '' : 'varying vec2 vUv;'}` : ''}
${params.fog ? `uniform vec3 fogColor;\nvarying float vFogDepth;\n${params.fogExp2 ? 'uniform float fogDensity;' : 'uniform float fogNear;\nuniform float fogFar;'}` : ''}
${params.alphaTest > 0 ? 'uniform float alphaTest;' : ''}
${clipParsFrag}
${toneGLSL}
${outGLSL}
#include <common>
#include <logdepthbuf_pars_fragment>

void main() {
  ${clipFrag}
  #include <logdepthbuf_fragment>
  vec4 diffuseColor = vec4(diffuse, opacity);
  ${params.map ? 'diffuseColor *= texture2D(map, vUv);' : ''}
  ${params.alphaMap ? 'diffuseColor.a *= texture2D(alphaMap, vUv).g;' : ''}
  ${params.alphaTest > 0 ? 'if (diffuseColor.a < alphaTest) discard;' : ''}
  vec3 outgoingLight = diffuseColor.rgb;
  #include <opaque_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
  #include <dithering_fragment>
}`;
    return { vertex, fragment };
  }

  if (params.shaderID === 'basic' || params.shaderID === 'line') {
    const hasUV = params.map || params.alphaMap;
    const skinning = Boolean(params.skinning && (params.maxBones ?? 0) > 0);
    const vertex = `
precision ${params.precision} float;
precision ${params.precision} int;
${definesGLSL}
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform vec3 cameraPosition;
uniform float uPlanetCurvatureInv2R;
${hasUV ? 'uniform mat3 uvTransform;' : ''}
${skinning ? `uniform mat4 bindMatrix;\nuniform mat4 bindMatrixInverse;\nuniform mat4 boneMatrices[${params.maxBones}];\nattribute vec4 skinIndex;\nattribute vec4 skinWeight;` : ''}
attribute vec3 position;
${hasUV ? 'attribute vec2 uv;\nvarying vec2 vUv;' : ''}
${params.vertexColors ? 'attribute vec3 color;\nvarying vec3 vColor;' : ''}
${params.vertexAo ? 'attribute float ao;\nvarying float vAo;' : ''}
${params.vertexSpawnPop ? 'attribute float spawnTime;\nattribute vec3 voxelCenter;\nuniform float uCurrentTime;' : ''}
${params.instancing ? 'attribute mat4 instanceMatrix;' : ''}
${params.instancingColor ? 'attribute vec3 instanceColor;\nvarying vec3 vInstanceColor;' : ''}
${params.fog ? 'varying float vFogDepth;' : ''}
${clipParsVert}
#include <common>
#include <logdepthbuf_pars_vertex>

void main() {
  #include <begin_vertex>
  #include <project_vertex>
  #include <logdepthbuf_vertex>
  #include <worldpos_vertex>
  ${hasUV ? 'vUv = (uvTransform * vec3(uv, 1.0)).xy;' : ''}
  ${params.vertexColors ? 'vColor = color;' : ''}
  ${params.vertexAo ? 'vAo = ao;' : ''}
  ${params.instancingColor ? 'vInstanceColor = instanceColor;' : ''}
  ${params.fog ? 'vFogDepth = -mvPosition.z;' : ''}
  ${clipVert}
}`;

    const fragment = `
precision ${params.precision} float;
precision ${params.precision} int;
${definesGLSL}
uniform mat4 viewMatrix;
uniform vec3 cameraPosition;
uniform vec3 diffuse;
uniform float opacity;
uniform float toneMappingExposure;
${params.map ? 'uniform sampler2D map;\nvarying vec2 vUv;' : ''}
${params.alphaMap ? `uniform sampler2D alphaMap;\n${params.map ? '' : 'varying vec2 vUv;'}` : ''}
${params.vertexColors ? 'varying vec3 vColor;' : ''}
${params.vertexAo ? 'varying float vAo;' : ''}
${params.instancingColor ? 'varying vec3 vInstanceColor;' : ''}
${params.fog ? `uniform vec3 fogColor;\nvarying float vFogDepth;\n${params.fogExp2 ? 'uniform float fogDensity;' : 'uniform float fogNear;\nuniform float fogFar;'}` : ''}
${params.alphaTest > 0 ? 'uniform float alphaTest;' : ''}
${clipParsFrag}
${toneGLSL}
${outGLSL}
#include <common>
#include <logdepthbuf_pars_fragment>

void main() {
  ${clipFrag}
  #include <logdepthbuf_fragment>
  vec4 diffuseColor = vec4(diffuse, opacity);
  ${params.map ? 'diffuseColor *= texture2D(map, vUv);' : ''}
  ${params.alphaMap ? 'diffuseColor.a *= texture2D(alphaMap, vUv).g;' : ''}
  ${params.vertexColors ? 'diffuseColor.rgb *= vColor;' : ''}
  ${params.vertexAo ? 'diffuseColor.rgb *= vAo;' : ''}
  ${params.instancingColor ? 'diffuseColor.rgb *= vInstanceColor;' : ''}
  ${params.alphaTest > 0 ? 'if (diffuseColor.a < alphaTest) discard;' : ''}
  vec3 outgoingLight = diffuseColor.rgb;
  #include <opaque_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
  #include <dithering_fragment>
}`;
    return { vertex, fragment };
  }

  if (params.shaderID === 'points') {
    const vertex = `
precision ${params.precision} float;
precision ${params.precision} int;
${definesGLSL}
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform vec3 cameraPosition;
uniform float uPlanetCurvatureInv2R;
uniform float size;
uniform float scale;
attribute vec3 position;
${params.vertexColors ? 'attribute vec3 color;\nvarying vec3 vColor;' : ''}
${params.fog ? 'varying float vFogDepth;' : ''}
${clipParsVert}
#include <common>
#include <logdepthbuf_pars_vertex>

void main() {
  #include <begin_vertex>
  #include <project_vertex>
  #include <logdepthbuf_vertex>
  #include <worldpos_vertex>
  gl_PointSize = size${params.sizeAttenuation ? ' * (scale / max(-mvPosition.z, 0.001))' : ''};
  ${params.vertexColors ? 'vColor = color;' : ''}
  ${params.fog ? 'vFogDepth = -mvPosition.z;' : ''}
  ${clipVert}
}`;

    const fragment = `
precision ${params.precision} float;
precision ${params.precision} int;
${definesGLSL}
uniform mat4 viewMatrix;
uniform vec3 cameraPosition;
uniform vec3 diffuse;
uniform float opacity;
uniform float toneMappingExposure;
${params.map ? 'uniform sampler2D map;' : ''}
${params.alphaMap ? 'uniform sampler2D alphaMap;' : ''}
${params.vertexColors ? 'varying vec3 vColor;' : ''}
${params.fog ? `uniform vec3 fogColor;\nvarying float vFogDepth;\n${params.fogExp2 ? 'uniform float fogDensity;' : 'uniform float fogNear;\nuniform float fogFar;'}` : ''}
${params.alphaTest > 0 ? 'uniform float alphaTest;' : ''}
${clipParsFrag}
${toneGLSL}
${outGLSL}
#include <common>
#include <logdepthbuf_pars_fragment>

void main() {
  ${clipFrag}
  #include <logdepthbuf_fragment>
  vec4 diffuseColor = vec4(diffuse, opacity);
  ${params.map ? 'diffuseColor *= texture2D(map, gl_PointCoord);' : ''}
  ${params.alphaMap ? 'diffuseColor.a *= texture2D(alphaMap, gl_PointCoord).g;' : ''}
  ${params.vertexColors ? 'diffuseColor.rgb *= vColor;' : ''}
  ${params.alphaTest > 0 ? 'if (diffuseColor.a < alphaTest) discard;' : ''}
  vec3 outgoingLight = diffuseColor.rgb;
  #include <opaque_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
  #include <dithering_fragment>
}`;
    return { vertex, fragment };
  }

  // Lit Shaders: lambert / phong / standard / physical
  const isPhong = params.shaderID === 'phong';
  const isStandard = params.shaderID === 'standard' || params.shaderID === 'physical';
  const isPhysical = params.shaderID === 'physical';
  const dirCount = params.numDirLights;
  const hemiCount = params.numHemiLights;
  const pointCount = params.numPointLights;
  const spotCount = params.numSpotLights ?? 0;
  const dirShadowCount = params.shadowMapEnabled ? (params.numDirLightShadows ?? 0) : 0;
  const skinning = Boolean(params.skinning && (params.maxBones ?? 0) > 0);
  const needsUV = Boolean(
    params.map ||
    params.alphaMap ||
    params.emissiveMap ||
    params.normalMap ||
    params.bumpMap ||
    params.roughnessMap ||
    params.metalnessMap ||
    params.aoMap ||
    params.displacementMap ||
    params.specularMap,
  );

  const vertex = `
precision ${params.precision} float;
precision ${params.precision} int;
${definesGLSL}
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat3 normalMatrix;
uniform vec3 cameraPosition;
uniform float uPlanetCurvatureInv2R;
${needsUV ? 'uniform mat3 uvTransform;' : ''}
${params.displacementMap ? 'uniform sampler2D displacementMap;\nuniform float displacementScale;\nuniform float displacementBias;' : ''}
${skinning ? `uniform mat4 bindMatrix;\nuniform mat4 bindMatrixInverse;\nuniform mat4 boneMatrices[${params.maxBones}];\nattribute vec4 skinIndex;\nattribute vec4 skinWeight;` : ''}
${dirShadowCount > 0 ? `uniform mat4 directionalShadowMatrix[${dirShadowCount}];\nvarying vec4 vDirectionalShadowCoord[${dirShadowCount}];` : ''}
attribute vec3 position;
attribute vec3 normal;
${needsUV ? 'attribute vec2 uv;\nvarying vec2 vUv;' : ''}
${params.vertexColors ? 'attribute vec3 color;\nvarying vec3 vColor;' : ''}
${params.vertexAo ? 'attribute float ao;\nvarying float vAo;' : ''}
${params.vertexSpawnPop ? 'attribute float spawnTime;\nattribute vec3 voxelCenter;\nuniform float uCurrentTime;' : ''}
${params.instancing ? 'attribute mat4 instanceMatrix;' : ''}
${params.instancingColor ? 'attribute vec3 instanceColor;\nvarying vec3 vInstanceColor;' : ''}
varying vec3 vViewNormal;
varying vec3 vViewPosition;
${params.fog ? 'varying float vFogDepth;' : ''}
${clipParsVert}
#include <common>
#include <logdepthbuf_pars_vertex>

void main() {
  #include <beginnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  #include <project_vertex>
  #include <logdepthbuf_vertex>
  #include <worldpos_vertex>
  ${needsUV ? 'vUv = (uvTransform * vec3(uv, 1.0)).xy;' : ''}
  ${params.vertexColors ? 'vColor = color;' : ''}
  ${params.vertexAo ? 'vAo = ao;' : ''}
  ${params.instancingColor ? 'vInstanceColor = instanceColor;' : ''}
  ${params.fog ? 'vFogDepth = -mvPosition.z;' : ''}
  ${clipVert}
  ${
    dirShadowCount > 0
      ? `for (int i = 0; i < ${dirShadowCount}; i++) {
    vDirectionalShadowCoord[i] = directionalShadowMatrix[i] * worldPosition;
  }`
      : ''
  }
}`;

  const dirStruct =
    dirCount > 0
      ? `struct DirectionalLight { vec3 direction; vec3 color; };
uniform DirectionalLight directionalLights[${dirCount}];`
      : '';

  const hemiStruct =
    hemiCount > 0
      ? `struct HemisphereLight { vec3 direction; vec3 skyColor; vec3 groundColor; };
uniform HemisphereLight hemisphereLights[${hemiCount}];`
      : '';

  const pointStruct =
    pointCount > 0
      ? `struct PointLight { vec3 position; vec3 color; float distance; float decay; };
uniform PointLight pointLights[${pointCount}];`
      : '';

  const spotStruct =
    spotCount > 0
      ? `struct SpotLight { vec3 position; vec3 direction; vec3 color; float distance; float decay; float coneCos; float penumbraCos; };
uniform SpotLight spotLights[${spotCount}];`
      : '';

  const dirShadowStruct =
    dirShadowCount > 0
      ? `struct DirectionalLightShadow { float shadowBias; float shadowNormalBias; float shadowRadius; float shadowIntensity; vec2 shadowMapSize; };
uniform DirectionalLightShadow directionalLightShadows[${dirShadowCount}];
uniform sampler2D directionalShadowMap[${dirShadowCount}];
varying vec4 vDirectionalShadowCoord[${dirShadowCount}];
${getShadowHelperGLSL(params.shadowMapType ?? 1)}`
      : '';

  const pbrHelpers = isStandard
    ? `const float PI = 3.14159265359;
float D_GGX(float NdotH, float alpha) {
  float a2 = alpha * alpha;
  float denom = (NdotH * NdotH) * (a2 - 1.0) + 1.0;
  return a2 / max(PI * denom * denom, 0.0001);
}
float G_SchlickGGX(float NdotV, float k) {
  return NdotV / max(NdotV * (1.0 - k) + k, 0.0001);
}
float G_Smith(float NdotV, float NdotL, float roughness) {
  float r = roughness + 1.0;
  float k = (r * r) / 8.0;
  return G_SchlickGGX(NdotV, k) * G_SchlickGGX(NdotL, k);
}
vec3 F_Schlick(float cosTheta, vec3 F0) {
  return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}
vec3 evalDirectBRDF(vec3 N, vec3 V, vec3 L, vec3 lightColor, vec3 albedo, float roughness, float metalness, vec3 F0${isPhysical ? ', float clearcoat, float clearcoatRoughness, float sheen, vec3 sheenColor, float sheenRoughness' : ''}) {
  float NdotL = max(dot(N, L), 0.0);
  if (NdotL <= 0.0) return vec3(0.0);
  float NdotV = max(dot(N, V), 0.001);
  vec3 H = normalize(V + L);
  float NdotH = max(dot(N, H), 0.0);
  float HdotV = max(dot(H, V), 0.0);
  float alpha = max(roughness * roughness, 0.002);
  float D = D_GGX(NdotH, alpha);
  float G = G_Smith(NdotV, NdotL, roughness);
  vec3 F = F_Schlick(HdotV, F0);
  vec3 spec = (D * G * F) / max(4.0 * NdotV * NdotL, 0.001);
  vec3 kD = (vec3(1.0) - F) * (1.0 - metalness);
  vec3 res = (kD * albedo + spec) * lightColor * NdotL;
  ${
    isPhysical
      ? `if (clearcoat > 0.001) {
    float ccAlpha = max(clearcoatRoughness * clearcoatRoughness, 0.002);
    float ccD = D_GGX(NdotH, ccAlpha);
    float ccG = G_Smith(NdotV, NdotL, clearcoatRoughness);
    vec3 ccF = F_Schlick(HdotV, vec3(0.04)) * clearcoat;
    res = res * (1.0 - ccF) + ((ccD * ccG * ccF) / max(4.0 * NdotV * NdotL, 0.001)) * lightColor * NdotL;
  }
  if (sheen > 0.001) {
    float invR = 1.0 / max(sheenRoughness, 0.07);
    float sin2h = max(1.0 - NdotH * NdotH, 0.001);
    float sheenD = (2.0 + invR) * pow(sin2h, invR * 0.5) / (2.0 * PI);
    res += sheenColor * sheen * sheenD * lightColor * NdotL * 0.25;
  }`
      : ''
  }
  return res;
}`
    : isPhong
      ? `vec3 evalDirectPhong(vec3 N, vec3 V, vec3 L, vec3 lightColor, vec3 albedo, vec3 specColor, float shininess) {
  float NdotL = max(dot(N, L), 0.0);
  if (NdotL <= 0.0) return vec3(0.0);
  vec3 H = normalize(V + L);
  float specFactor = pow(max(dot(N, H), 0.0), max(shininess, 1.0));
  return (albedo * NdotL + specColor * specFactor) * lightColor;
}`
      : '';

  const normalPerturbHelpers =
    params.normalMap || params.bumpMap
      ? `mat3 computeCotangentFrame(vec3 N, vec3 p, vec2 uv) {
  vec3 dp1 = dFdx(p);
  vec3 dp2 = dFdy(p);
  vec2 duv1 = dFdx(uv);
  vec2 duv2 = dFdy(uv);
  vec3 dp2perp = cross(dp2, N);
  vec3 dp1perp = cross(N, dp1);
  vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
  vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
  float invmax = inversesqrt(max(dot(T, T), dot(B, B)) + 1e-8);
  return mat3(T * invmax, B * invmax, N);
}`
      : '';

  const evalLightCall = (lDirExpr: string, lColorExpr: string): string => {
    if (isStandard) {
      return isPhysical
        ? `directLight += evalDirectBRDF(_surfNormal, _viewDir, ${lDirExpr}, ${lColorExpr}, diffuseColor.rgb, _roughness, _metalness, _F0, clearcoat, clearcoatRoughness, sheen, sheenColor, sheenRoughness);`
        : `directLight += evalDirectBRDF(_surfNormal, _viewDir, ${lDirExpr}, ${lColorExpr}, diffuseColor.rgb, _roughness, _metalness, _F0);`;
    }
    if (isPhong) {
      return `directLight += evalDirectPhong(_surfNormal, _viewDir, ${lDirExpr}, ${lColorExpr}, diffuseColor.rgb, _specular, shininess);`;
    }
    return `_irradiance += ${lColorExpr} * max(dot(_surfNormal, ${lDirExpr}), 0.0);`;
  };

  const fragment = `
precision ${params.precision} float;
precision ${params.precision} int;
${definesGLSL}
uniform mat4 viewMatrix;
uniform vec3 cameraPosition;
uniform vec3 diffuse;
uniform vec3 emissive;
uniform float opacity;
uniform vec3 ambientLightColor;
uniform float toneMappingExposure;
${isPhong ? 'uniform vec3 specular;\nuniform float shininess;' : ''}
${isStandard ? 'uniform float roughness;\nuniform float metalness;\nuniform float envMapIntensity;' : ''}
${
  isPhysical
    ? 'uniform float clearcoat;\nuniform float clearcoatRoughness;\nuniform float sheen;\nuniform vec3 sheenColor;\nuniform float sheenRoughness;\nuniform float ior;\nuniform float reflectivity;\nuniform float specularIntensity;\nuniform vec3 specularColor;\nuniform float transmission;'
    : ''
}
${params.normalMap ? 'uniform sampler2D normalMap;\nuniform vec2 normalScale;' : ''}
${params.bumpMap ? 'uniform sampler2D bumpMap;\nuniform float bumpScale;' : ''}
${params.roughnessMap ? 'uniform sampler2D roughnessMap;' : ''}
${params.metalnessMap ? 'uniform sampler2D metalnessMap;' : ''}
${params.aoMap ? 'uniform sampler2D aoMap;\nuniform float aoMapIntensity;' : ''}
${params.specularMap ? 'uniform sampler2D specularMap;' : ''}
${dirStruct}
${hemiStruct}
${pointStruct}
${spotStruct}
${dirShadowStruct}
${params.map ? 'uniform sampler2D map;' : ''}
${params.alphaMap ? 'uniform sampler2D alphaMap;' : ''}
${params.emissiveMap ? 'uniform sampler2D emissiveMap;' : ''}
${needsUV ? 'varying vec2 vUv;' : ''}
${params.vertexColors ? 'varying vec3 vColor;' : ''}
${params.vertexAo ? 'varying float vAo;' : ''}
${params.instancingColor ? 'varying vec3 vInstanceColor;' : ''}
varying vec3 vViewNormal;
varying vec3 vViewPosition;
${params.fog ? `uniform vec3 fogColor;\nvarying float vFogDepth;\n${params.fogExp2 ? 'uniform float fogDensity;' : 'uniform float fogNear;\nuniform float fogFar;'}` : ''}
${params.alphaTest > 0 ? 'uniform float alphaTest;' : ''}
${clipParsFrag}
${toneGLSL}
${outGLSL}
${normalPerturbHelpers}
${pbrHelpers}
#include <common>
#include <logdepthbuf_pars_fragment>

void main() {
  ${clipFrag}
  #include <logdepthbuf_fragment>
  vec4 diffuseColor = vec4(diffuse, opacity);
  ${params.map ? 'diffuseColor *= texture2D(map, vUv);' : ''}
  ${params.alphaMap ? 'diffuseColor.a *= texture2D(alphaMap, vUv).g;' : ''}
  ${params.vertexColors ? 'diffuseColor.rgb *= vColor;' : ''}
  ${params.vertexAo ? 'diffuseColor.rgb *= vAo;' : ''}
  ${params.instancingColor ? 'diffuseColor.rgb *= vInstanceColor;' : ''}
  ${params.alphaTest > 0 ? 'if (diffuseColor.a < alphaTest) discard;' : ''}

  vec3 _surfNormal = ${
    params.flatShading
      ? 'normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)))'
      : 'normalize(vViewNormal)'
  };
  ${params.doubleSided ? '_surfNormal *= (float(gl_FrontFacing) * 2.0 - 1.0);' : ''}
  ${
    params.normalMap
      ? `{
    vec3 _mapN = texture2D(normalMap, vUv).xyz * 2.0 - 1.0;
    _mapN.xy *= normalScale;
    mat3 _tbn = computeCotangentFrame(_surfNormal, -vViewPosition, vUv);
    _surfNormal = normalize(_tbn * _mapN);
  }`
      : ''
  }
  ${
    params.bumpMap && !params.normalMap
      ? `{
    float _hC = texture2D(bumpMap, vUv).r;
    float _dHdX = dFdx(_hC) * bumpScale;
    float _dHdY = dFdy(_hC) * bumpScale;
    mat3 _tbn = computeCotangentFrame(_surfNormal, -vViewPosition, vUv);
    _surfNormal = normalize(_tbn * normalize(vec3(-_dHdX, -_dHdY, 1.0)));
  }`
      : ''
  }

  vec3 _viewDir = normalize(vViewPosition);
  float _aoFactor = 1.0;
  ${params.aoMap ? '_aoFactor = (texture2D(aoMap, vUv).r - 1.0) * aoMapIntensity + 1.0;' : ''}
  ${
    isStandard
      ? `float _roughness = clamp(roughness${params.roughnessMap ? ' * texture2D(roughnessMap, vUv).g' : ''}, 0.04, 1.0);
  float _metalness = clamp(metalness${params.metalnessMap ? ' * texture2D(metalnessMap, vUv).b' : ''}, 0.0, 1.0);
  ${
    isPhysical
      ? `float _dielectricF0 = pow((ior - 1.0) / max(ior + 1.0, 0.001), 2.0);
  vec3 _F0 = mix(vec3(_dielectricF0) * specularColor * specularIntensity, diffuseColor.rgb, _metalness);`
      : `vec3 _F0 = mix(vec3(0.04), diffuseColor.rgb, _metalness);`
  }`
      : ''
  }
  ${isPhong ? `vec3 _specular = specular${params.specularMap ? ' * texture2D(specularMap, vUv).rgb' : ''};` : ''}

  vec3 _irradiance = ambientLightColor;
  ${isStandard || isPhong ? 'vec3 directLight = vec3(0.0);' : ''}
  ${
    hemiCount > 0
      ? `for (int i = 0; i < ${hemiCount}; i++) {
    float dotNL = dot(_surfNormal, hemisphereLights[i].direction);
    float hemiWeight = 0.5 * dotNL + 0.5;
    _irradiance += mix(hemisphereLights[i].groundColor, hemisphereLights[i].skyColor, hemiWeight);
  }`
      : ''
  }
  ${
    dirCount > 0
      ? `for (int i = 0; i < ${dirCount}; i++) {
    float _shadow = 1.0;
    ${
      dirShadowCount > 0
        ? `if (i < ${dirShadowCount}) {
      _shadow = getShadow(
        directionalShadowMap[i],
        directionalLightShadows[i].shadowMapSize,
        directionalLightShadows[i].shadowIntensity,
        directionalLightShadows[i].shadowBias,
        directionalLightShadows[i].shadowRadius,
        vDirectionalShadowCoord[i]
      );
    }`
        : ''
    }
    vec3 _dirCol = directionalLights[i].color * _shadow;
    ${evalLightCall('directionalLights[i].direction', '_dirCol')}
  }`
      : ''
  }
  ${
    pointCount > 0
      ? `for (int i = 0; i < ${pointCount}; i++) {
    vec3 lVec = pointLights[i].position + vViewPosition;
    float dist = length(lVec);
    vec3 lDir = lVec / max(dist, 0.0001);
    float decayFactor = pointLights[i].decay > 0.0 ? 1.0 / (pow(dist, pointLights[i].decay) + 1.0) : 1.0;
    float atten = decayFactor;
    if (pointLights[i].distance > 0.0) {
      atten *= pow(clamp(1.0 - pow(dist / pointLights[i].distance, 4.0), 0.0, 1.0), 2.0);
    }
    vec3 _ptCol = pointLights[i].color * atten;
    ${evalLightCall('lDir', '_ptCol')}
  }`
      : ''
  }
  ${
    spotCount > 0
      ? `for (int i = 0; i < ${spotCount}; i++) {
    vec3 lVec = spotLights[i].position + vViewPosition;
    float dist = length(lVec);
    vec3 lDir = lVec / max(dist, 0.0001);
    float angleCos = dot(lDir, normalize(spotLights[i].direction));
    float spotAtten = smoothstep(spotLights[i].coneCos, spotLights[i].penumbraCos, angleCos);
    float decayFactor = spotLights[i].decay > 0.0 ? 1.0 / (pow(dist, spotLights[i].decay) + 1.0) : 1.0;
    float atten = spotAtten * decayFactor;
    if (spotLights[i].distance > 0.0) {
      atten *= pow(clamp(1.0 - pow(dist / spotLights[i].distance, 4.0), 0.0, 1.0), 2.0);
    }
    vec3 _spCol = spotLights[i].color * atten;
    ${evalLightCall('lDir', '_spCol')}
  }`
      : ''
  }

  vec3 _totalEmissive = emissive;
  ${params.emissiveMap ? '_totalEmissive *= texture2D(emissiveMap, vUv).rgb;' : ''}

  ${
    isStandard
      ? `vec3 _ambientSpec = _irradiance * _F0 * (1.0 - _roughness * 0.7) * envMapIntensity * 0.35;
  vec3 outgoingLight = (diffuseColor.rgb * (1.0 - _metalness) * _irradiance + _ambientSpec) * _aoFactor + directLight + _totalEmissive;
  ${isPhysical ? 'diffuseColor.a *= clamp(1.0 - transmission * 0.85, 0.05, 1.0);' : ''}`
      : isPhong
        ? `vec3 outgoingLight = diffuseColor.rgb * _irradiance * _aoFactor + directLight + _totalEmissive;`
        : `vec3 outgoingLight = diffuseColor.rgb * _irradiance * _aoFactor + _totalEmissive;`
  }
  #include <opaque_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
  #include <dithering_fragment>
}`;

  return { vertex, fragment };
}

export function buildBuiltinShaders(params: ProgramParameters): { vertex: string; fragment: string } {
  const templates = buildBuiltinShaderTemplates(params);
  const chunks = buildBuiltinShaderChunks(params);
  return {
    vertex: resolveShaderIncludes(templates.vertex, chunks),
    fragment: resolveShaderIncludes(templates.fragment, chunks),
  };
}

export function buildCustomShaderSources(params: ProgramParameters): { vertex: string; fragment: string } {
  const isGLSL3 = params.glslVersion === GLSL3;
  const versionLine = isGLSL3 ? '#version 300 es\n' : '';
  const definesBlock = generateDefines(params.defines);
  const attrKeyword = isGLSL3 ? 'in' : 'attribute';

  if (params.isRawShaderMaterial) {
    const prefix = `${versionLine}${definesBlock ? `${definesBlock}\n` : ''}`;
    return {
      vertex: `${prefix}${params.vertexShader}`,
      fragment: `${prefix}${params.fragmentShader}`,
    };
  }

  const sharedDefines = [
    params.vertexColors ? '#define USE_COLOR' : '',
    params.vertexAo ? '#define USE_AO' : '',
    params.vertexSpawnPop ? '#define USE_SPAWN_POP' : '',
    params.instancing ? '#define USE_INSTANCING' : '',
    params.instancingColor ? '#define USE_INSTANCING_COLOR' : '',
    params.skinning ? '#define USE_SKINNING' : '',
    params.doubleSided ? '#define DOUBLE_SIDED' : '',
    params.flipSided ? '#define FLIP_SIDED' : '',
    params.flatShading ? '#define FLAT_SHADED' : '',
    params.fog ? '#define USE_FOG' : '',
    params.fog && params.fogExp2 ? '#define FOG_EXP2' : '',
    params.logarithmicDepthBuffer ? '#define USE_LOGARITHMIC_DEPTH_BUFFER' : '',
  ].filter(Boolean);

  const vertexPrefix = [
    versionLine.trim(),
    `precision ${params.precision} float;`,
    `precision ${params.precision} int;`,
    '#define SHADER_TYPE ShaderMaterial',
    ...sharedDefines,
    definesBlock,
    'uniform mat4 modelMatrix;',
    'uniform mat4 modelViewMatrix;',
    'uniform mat4 projectionMatrix;',
    'uniform mat4 viewMatrix;',
    'uniform mat3 normalMatrix;',
    'uniform vec3 cameraPosition;',
    'uniform float uPlanetCurvatureInv2R;',
    params.vertexSpawnPop ? 'uniform float uCurrentTime;' : '',
    params.instancing ? `${attrKeyword} mat4 instanceMatrix;` : '',
    params.instancingColor ? `${attrKeyword} vec3 instanceColor;` : '',
    `${attrKeyword} vec3 position;`,
    `${attrKeyword} vec3 normal;`,
    `${attrKeyword} vec2 uv;`,
    params.vertexColors ? `${attrKeyword} vec3 color;` : '',
    params.vertexAo ? `${attrKeyword} float ao;` : '',
    params.vertexSpawnPop ? `${attrKeyword} float spawnTime;` : '',
    params.vertexSpawnPop ? `${attrKeyword} vec3 voxelCenter;` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const fragmentPrefix = [
    versionLine.trim(),
    `precision ${params.precision} float;`,
    `precision ${params.precision} int;`,
    '#define SHADER_TYPE ShaderMaterial',
    ...sharedDefines,
    definesBlock,
    'uniform mat4 viewMatrix;',
    'uniform vec3 cameraPosition;',
  ]
    .filter(Boolean)
    .join('\n');

  const chunks = buildBuiltinShaderChunks(params);
  return {
    vertex: resolveShaderIncludes(`${vertexPrefix}\n${params.vertexShader}`, chunks),
    fragment: resolveShaderIncludes(`${fragmentPrefix}\n${params.fragmentShader}`, chunks),
  };
}

/**
 * Upgrades a GLSL ES 1.00 shader pair to GLSL ES 3.00 (`#version 300 es`) so WebGL2
 * shaders can write native `gl_FragDepth` for logarithmic depth buffer precision.
 */
function upgradeShaderPairToGLSL3(
  vertexSource: string,
  fragmentSource: string,
): { vertex: string; fragment: string } {
  const vTrim = vertexSource.trimStart();
  const fTrim = fragmentSource.trimStart();
  if (vTrim.startsWith('#version') || fTrim.startsWith('#version')) {
    return { vertex: vertexSource, fragment: fragmentSource };
  }

  const vertex =
    '#version 300 es\n' +
    vTrim
      .replace(/\battribute\s+/g, 'in ')
      .replace(/\bvarying\s+/g, 'out ')
      .replace(/\btexture2D\s*\(/g, 'texture(');

  const fragment =
    '#version 300 es\n' +
    'precision highp float;\n' +
    'precision highp int;\n' +
    'out vec4 _engineFragColor;\n' +
    '#define gl_FragColor _engineFragColor\n' +
    fTrim
      .replace(/\bvarying\s+/g, 'in ')
      .replace(/\btexture2D\s*\(/g, 'texture(');

  return { vertex, fragment };
}

export interface ParallelShaderCompileExt {
  COMPLETION_STATUS_KHR: number;
}

export class WebGLProgram {
  readonly id: number;
  readonly name: string;
  readonly cacheKey: string;
  usedTimes = 1;

  program: globalThis.WebGLProgram;
  vertexShader: WebGLShader;
  fragmentShader: WebGLShader;

  private gl: WebGL2RenderingContext;
  private parallelCompileExt: ParallelShaderCompileExt | null = null;
  private cachedUniforms: WebGLUniforms | null = null;
  private cachedAttributes: Record<string, AttributeLocationInfo> | null = null;

  constructor(renderer: ProgramRendererLike, cacheKey: string, parameters: ProgramParameters) {
    const gl = renderer.getContext();
    this.gl = gl;
    this.id = _programId++;
    this.name = parameters.shaderName;
    this.cacheKey = cacheKey;
    this.parallelCompileExt =
      typeof gl.getExtension === 'function'
        ? (gl.getExtension('KHR_parallel_shader_compile') as ParallelShaderCompileExt | null)
        : null;

    let sources =
      parameters.compiledVertexShader !== undefined && parameters.compiledFragmentShader !== undefined
        ? { vertex: parameters.compiledVertexShader, fragment: parameters.compiledFragmentShader }
        : parameters.shaderID === 'custom'
          ? buildCustomShaderSources(parameters)
          : buildBuiltinShaders(parameters);

    if (parameters.logarithmicDepthBuffer && sources.fragment.includes('gl_FragDepth')) {
      sources = upgradeShaderPairToGLSL3(sources.vertex, sources.fragment);
    }

    const glVertexShader = createWebGLShader(gl, gl.VERTEX_SHADER, sources.vertex);
    const glFragmentShader = createWebGLShader(gl, gl.FRAGMENT_SHADER, sources.fragment);

    const program = gl.createProgram();
    if (program === null) {
      throw new Error('WebGLProgram: failed to allocate WebGLProgram.');
    }

    gl.attachShader(program, glVertexShader);
    gl.attachShader(program, glFragmentShader);
    gl.linkProgram(program);

    const linkOk = gl.getProgramParameter(program, gl.LINK_STATUS);
    if (!linkOk) {
      const vsOk = gl.getShaderParameter(glVertexShader, gl.COMPILE_STATUS);
      const fsOk = gl.getShaderParameter(glFragmentShader, gl.COMPILE_STATUS);
      const vsLog = !vsOk ? formatShaderLog(sources.vertex, gl.getShaderInfoLog(glVertexShader) ?? '') : '';
      const fsLog = !fsOk ? formatShaderLog(sources.fragment, gl.getShaderInfoLog(glFragmentShader) ?? '') : '';
      const progLog = gl.getProgramInfoLog(program) ?? '';
      console.error(`WebGLProgram link error (${this.name}): ${progLog}`, { vsLog, fsLog });
    }

    gl.deleteShader(glVertexShader);
    gl.deleteShader(glFragmentShader);

    this.program = program;
    this.vertexShader = glVertexShader;
    this.fragmentShader = glFragmentShader;
  }

  /**
   * Returns true when shader linking has finished (non-blocking when
   * KHR_parallel_shader_compile is supported by the browser).
   */
  isReady(): boolean {
    if (!this.parallelCompileExt) return true;
    const done = this.gl.getProgramParameter(
      this.program,
      this.parallelCompileExt.COMPLETION_STATUS_KHR,
    );
    return done !== false;
  }

  getUniforms(): WebGLUniforms {
    if (this.cachedUniforms === null) {
      this.cachedUniforms = new WebGLUniforms(this.gl, this.program);
    }
    return this.cachedUniforms;
  }

  private cachedAttributeKeys: string[] | null = null;

  getAttributes(): Record<string, AttributeLocationInfo> {
    if (this.cachedAttributes === null) {
      const attrs: Record<string, AttributeLocationInfo> = {};
      const keys: string[] = [];
      const gl = this.gl;
      const count = gl.getProgramParameter(this.program, gl.ACTIVE_ATTRIBUTES) as number;

      for (let i = 0; i < count; i++) {
        const info = gl.getActiveAttrib(this.program, i);
        if (!info) continue;

        const location = gl.getAttribLocation(this.program, info.name);
        let locationSize = 1;
        if (info.type === gl.FLOAT_MAT2) locationSize = 2;
        else if (info.type === gl.FLOAT_MAT3) locationSize = 3;
        else if (info.type === gl.FLOAT_MAT4) locationSize = 4;

        attrs[info.name] = {
          type: info.type,
          location,
          locationSize,
        };
        keys.push(info.name);
      }

      this.cachedAttributes = attrs;
      this.cachedAttributeKeys = keys;
    }
    return this.cachedAttributes;
  }

  getAttributeKeys(): string[] {
    if (this.cachedAttributeKeys === null) {
      this.getAttributes();
    }
    return this.cachedAttributeKeys!;
  }

  destroy(): void {
    this.gl.deleteProgram(this.program);
    this.cachedUniforms = null;
    this.cachedAttributes = null;
    this.cachedAttributeKeys = null;
  }
}
