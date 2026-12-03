import { LinearSRGBColorSpace, SRGBColorSpace } from '../../math/index.js';
import { BackSide, DoubleSide } from '../../core/constants.js';
import type { Material } from '../../materials/Material.js';
import type { LineBasicMaterial } from '../../materials/LineBasicMaterial.js';
import type { MeshBasicMaterial } from '../../materials/MeshBasicMaterial.js';
import type { MeshLambertMaterial } from '../../materials/MeshLambertMaterial.js';
import type {
  MeshPhongMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  SpriteMaterial,
} from '../../materials/ExtendedMaterials.js';
import type { PointsMaterial } from '../../materials/PointsMaterial.js';
import type { ShaderMaterial } from '../../materials/ShaderMaterial.js';
import type { Fog } from '../../scenes/Fog.js';
import type { FogExp2 } from '../../scenes/FogExp2.js';
import {
  WebGLProgram,
  type ProgramParameters,
  type ProgramRendererLike,
} from './WebGLProgram.js';

export interface LightsSummary {
  numDirLights: number;
  numHemiLights: number;
  numPointLights: number;
  numSpotLights?: number;
  numDirLightShadows?: number;
}

export interface RenderObjectLike {
  isInstancedMesh?: boolean;
  isSkinnedMesh?: boolean;
  isSprite?: boolean;
  instanceColor?: unknown;
  receiveShadow?: boolean;
  skeleton?: { bones: unknown[] } | null;
}

export interface ProgramRendererContext extends ProgramRendererLike {
  toneMapping: number;
  outputColorSpace: string;
  localClippingEnabled?: boolean;
  shadowMap?: { enabled: boolean; type: number };
  getRenderTarget?: () => { texture?: { colorSpace?: string } } | null;
  capabilities?: { logarithmicDepthBuffer?: boolean };
}

export class WebGLPrograms {
  readonly programs: WebGLProgram[] = [];
  private programMap = new Map<string, WebGLProgram>();
  private renderer: ProgramRendererContext;
  private defaultPrecision: 'highp' | 'mediump' | 'lowp';

  constructor(renderer: ProgramRendererContext, defaultPrecision: 'highp' | 'mediump' | 'lowp' = 'highp') {
    this.renderer = renderer;
    this.defaultPrecision = defaultPrecision;
  }

  private resolveOutputEncoding(material: Material): { toneMapping: number; outputColorSpace: string } {
    const rt = typeof this.renderer.getRenderTarget === 'function' ? this.renderer.getRenderTarget() : null;
    if (rt !== null) {
      const rtColorSpace = rt.texture?.colorSpace;
      return {
        toneMapping: 0,
        outputColorSpace: rtColorSpace === SRGBColorSpace ? SRGBColorSpace : LinearSRGBColorSpace,
      };
    }
    return {
      toneMapping: material.toneMapped ? this.renderer.toneMapping : 0,
      outputColorSpace: this.renderer.outputColorSpace,
    };
  }

  private resolveShaderID(material: Material): ProgramParameters['shaderID'] {
    if ((material as ShaderMaterial).isShaderMaterial === true) return 'custom';
    if ((material as SpriteMaterial).isSpriteMaterial === true) return 'sprite';
    if ((material as LineBasicMaterial).isLineBasicMaterial === true) return 'line';
    if ((material as PointsMaterial).isPointsMaterial === true) return 'points';
    if ((material as MeshPhysicalMaterial).isMeshPhysicalMaterial === true) return 'physical';
    if ((material as MeshStandardMaterial).isMeshStandardMaterial === true) return 'standard';
    if ((material as MeshPhongMaterial).isMeshPhongMaterial === true) return 'phong';
    if ((material as MeshLambertMaterial).isMeshLambertMaterial === true) return 'lambert';
    return 'basic';
  }

  /**
   * Computes a fast cache hash for the common zero-allocation render path.
   * Returns -1 to fall back to full string cache key whenever advanced features
   * (spot lights, shadows, skinning, clipping, PBR/normal/bump/ao/displacement maps) are active.
   */
  computeMaterialStateHash(
    material: Material,
    lights: LightsSummary,
    fog: Fog | FogExp2 | null,
    object: RenderObjectLike,
    geometry?: { attributes?: Record<string, unknown> } | null,
  ): number {
    const shaderID = this.resolveShaderID(material);
    const stdLike = material as MeshStandardMaterial;
    const phongLike = material as MeshPhongMaterial;

    const numSpot = lights.numSpotLights ?? 0;
    const numDirShadows =
      this.renderer.shadowMap?.enabled && object.receiveShadow !== false
        ? (lights.numDirLightShadows ?? 0)
        : 0;
    const numClipping =
      this.renderer.localClippingEnabled && Array.isArray(material.clippingPlanes)
        ? material.clippingPlanes.length
        : 0;
    const isSkinned = object.isSkinnedMesh === true && Boolean(object.skeleton?.bones?.length);

    if (
      shaderID === 'phong' ||
      shaderID === 'standard' ||
      shaderID === 'physical' ||
      shaderID === 'sprite' ||
      numSpot > 0 ||
      numDirShadows > 0 ||
      numClipping > 0 ||
      isSkinned ||
      stdLike.normalMap ||
      stdLike.bumpMap ||
      stdLike.roughnessMap ||
      stdLike.metalnessMap ||
      stdLike.aoMap ||
      stdLike.displacementMap ||
      phongLike.specularMap
    ) {
      return -1;
    }

    const isLit = shaderID === 'lambert';
    const isPoints = shaderID === 'points';
    const basicLike = material as MeshBasicMaterial;
    const lambertLike = material as MeshLambertMaterial;
    const attrs = geometry?.attributes;
    const enc = this.resolveOutputEncoding(material);

    const instancing = object.isInstancedMesh === true ? 1 : 0;
    const instancingColor = instancing && object.instanceColor != null ? 1 : 0;
    const vertexAo = attrs !== undefined && attrs.ao !== undefined ? 1 : 0;
    const vertexSpawnPop = attrs !== undefined && attrs.spawnTime !== undefined && attrs.voxelCenter !== undefined ? 1 : 0;
    const hasFog = fog !== null && material.fog === true ? 1 : 0;
    const fogExp2 = hasFog && (fog as FogExp2).isFogExp2 === true ? 1 : 0;
    const vertexColors = material.vertexColors === true ? 1 : 0;
    const alphaTestOn = material.alphaTest > 0 ? 1 : 0;
    const hasMap = basicLike.map ? 1 : 0;
    const hasAlphaMap = basicLike.alphaMap ? 1 : 0;
    const hasEmissiveMap = lambertLike.emissiveMap ? 1 : 0;
    const flatShading = lambertLike.flatShading ? 1 : 0;
    const side = material.side & 3;
    const toneMapping = enc.toneMapping & 7;
    const srgbOut = enc.outputColorSpace === SRGBColorSpace ? 1 : 0;
    const sizeAttenOff = isPoints && (material as PointsMaterial).sizeAttenuation === false ? 1 : 0;
    const dirLights = isLit ? (lights.numDirLights > 15 ? 15 : lights.numDirLights) : 0;
    const hemiLights = isLit ? (lights.numHemiLights > 7 ? 7 : lights.numHemiLights) : 0;
    const pointLights = isLit ? (lights.numPointLights > 15 ? 15 : lights.numPointLights) : 0;

    return (
      instancing |
      (instancingColor << 1) |
      (vertexAo << 2) |
      (vertexSpawnPop << 3) |
      (hasFog << 4) |
      (fogExp2 << 5) |
      (vertexColors << 6) |
      (alphaTestOn << 7) |
      (hasMap << 8) |
      (hasAlphaMap << 9) |
      (hasEmissiveMap << 10) |
      (flatShading << 11) |
      (side << 12) |
      (toneMapping << 14) |
      (srgbOut << 17) |
      (sizeAttenOff << 18) |
      (dirLights << 19) |
      (hemiLights << 23) |
      (pointLights << 26)
    );
  }

  getParameters(
    material: Material,
    lights: LightsSummary,
    fog: Fog | FogExp2 | null,
    object: RenderObjectLike,
    geometry?: { attributes?: Record<string, unknown> } | null,
  ): ProgramParameters {
    const shaderID = this.resolveShaderID(material);
    const isLit =
      shaderID === 'lambert' ||
      shaderID === 'phong' ||
      shaderID === 'standard' ||
      shaderID === 'physical';
    const isPoints = shaderID === 'points';
    const isSprite = shaderID === 'sprite';
    const isShader = shaderID === 'custom';

    const shaderMat = material as ShaderMaterial;
    const basicLike = material as MeshBasicMaterial;
    const lambertLike = material as MeshLambertMaterial;
    const stdLike = material as MeshStandardMaterial;
    const phongLike = material as MeshPhongMaterial;
    const pointsLike = material as PointsMaterial;
    const spriteLike = material as SpriteMaterial;

    const hasFog = fog !== null && material.fog === true;
    const fogExp2 = hasFog && (fog as FogExp2).isFogExp2 === true;
    const enc = this.resolveOutputEncoding(material);

    const numBones =
      object.isSkinnedMesh === true && object.skeleton?.bones
        ? Math.min(64, object.skeleton.bones.length)
        : 0;
    const shadowEnabled =
      isLit &&
      Boolean(this.renderer.shadowMap?.enabled) &&
      object.receiveShadow !== false &&
      (lights.numDirLightShadows ?? 0) > 0;
    const numClippingPlanes =
      this.renderer.localClippingEnabled && Array.isArray(material.clippingPlanes)
        ? Math.min(8, material.clippingPlanes.length)
        : 0;

    return {
      shaderID,
      shaderName: material.type,
      precision: material.precision ?? this.defaultPrecision,
      glslVersion: isShader ? shaderMat.glslVersion : null,
      vertexShader: isShader ? shaderMat.vertexShader : '',
      fragmentShader: isShader ? shaderMat.fragmentShader : '',
      defines: isShader ? { ...shaderMat.defines } : {},
      isRawShaderMaterial: Boolean((material as unknown as { isRawShaderMaterial?: boolean }).isRawShaderMaterial),
      instancing: object.isInstancedMesh === true,
      instancingColor: object.isInstancedMesh === true && object.instanceColor !== null && object.instanceColor !== undefined,
      skinning: numBones > 0,
      maxBones: numBones,
      map: Boolean(basicLike.map),
      alphaMap: Boolean(basicLike.alphaMap),
      emissiveMap: Boolean(lambertLike.emissiveMap),
      normalMap: Boolean(stdLike.normalMap),
      bumpMap: Boolean(stdLike.bumpMap),
      roughnessMap: Boolean(stdLike.roughnessMap),
      metalnessMap: Boolean(stdLike.metalnessMap),
      aoMap: Boolean(stdLike.aoMap),
      displacementMap: Boolean(stdLike.displacementMap),
      specularMap: Boolean(phongLike.specularMap),
      vertexColors: material.vertexColors === true,
      vertexAlphas: false,
      vertexAo: Boolean(geometry?.attributes?.ao),
      vertexSpawnPop: Boolean(geometry?.attributes?.spawnTime && geometry?.attributes?.voxelCenter),
      flatShading: Boolean(lambertLike.flatShading),
      doubleSided: material.side === DoubleSide,
      flipSided: material.side === BackSide,
      fog: hasFog,
      fogExp2,
      alphaTest: material.alphaTest,
      toneMapping: enc.toneMapping,
      outputColorSpace: enc.outputColorSpace,
      numDirLights: isLit ? lights.numDirLights : 0,
      numHemiLights: isLit ? lights.numHemiLights : 0,
      numPointLights: isLit ? lights.numPointLights : 0,
      numSpotLights: isLit ? (lights.numSpotLights ?? 0) : 0,
      numDirLightShadows: shadowEnabled ? (lights.numDirLightShadows ?? 0) : 0,
      shadowMapEnabled: shadowEnabled,
      shadowMapType: this.renderer.shadowMap?.type ?? 1,
      numClippingPlanes,
      clipIntersection: Boolean(material.clipIntersection),
      sizeAttenuation: isPoints ? pointsLike.sizeAttenuation : isSprite ? spriteLike.sizeAttenuation : true,
      logarithmicDepthBuffer: Boolean(this.renderer.capabilities?.logarithmicDepthBuffer),
      customProgramCacheKey: material.customProgramCacheKey(),
    };
  }

  getProgramCacheKey(parameters: ProgramParameters): string {
    const parts: Array<string | number | boolean> = [
      parameters.shaderID,
      parameters.precision,
      parameters.glslVersion ?? '',
      parameters.isRawShaderMaterial,
      parameters.instancing,
      parameters.instancingColor,
      Boolean(parameters.skinning),
      parameters.maxBones ?? 0,
      parameters.map,
      parameters.alphaMap,
      parameters.emissiveMap,
      Boolean(parameters.normalMap),
      Boolean(parameters.bumpMap),
      Boolean(parameters.roughnessMap),
      Boolean(parameters.metalnessMap),
      Boolean(parameters.aoMap),
      Boolean(parameters.displacementMap),
      Boolean(parameters.specularMap),
      parameters.vertexColors,
      Boolean(parameters.vertexAo),
      Boolean(parameters.vertexSpawnPop),
      parameters.flatShading,
      parameters.doubleSided,
      parameters.flipSided,
      parameters.fog,
      parameters.fogExp2,
      parameters.alphaTest > 0,
      parameters.toneMapping,
      parameters.outputColorSpace,
      parameters.numDirLights,
      parameters.numHemiLights,
      parameters.numPointLights,
      parameters.numSpotLights ?? 0,
      parameters.numDirLightShadows ?? 0,
      Boolean(parameters.shadowMapEnabled),
      parameters.shadowMapType ?? 1,
      parameters.numClippingPlanes ?? 0,
      Boolean(parameters.clipIntersection),
      parameters.sizeAttenuation,
      Boolean(parameters.logarithmicDepthBuffer),
      parameters.customProgramCacheKey,
    ];

    if (parameters.shaderID === 'custom') {
      parts.push(parameters.vertexShader, parameters.fragmentShader);
      const defKeys = Object.keys(parameters.defines).sort();
      for (let i = 0; i < defKeys.length; i++) {
        const k = defKeys[i];
        parts.push(k, String(parameters.defines[k]));
      }
    }

    return parts.join('|');
  }

  acquireProgram(parameters: ProgramParameters, cacheKey: string): WebGLProgram {
    const existing = this.programMap.get(cacheKey);
    if (existing !== undefined) {
      existing.usedTimes++;
      return existing;
    }

    const program = new WebGLProgram(this.renderer, cacheKey, parameters);
    this.programs.push(program);
    this.programMap.set(cacheKey, program);
    return program;
  }

  releaseProgram(program: WebGLProgram): void {
    if (--program.usedTimes === 0) {
      const idx = this.programs.indexOf(program);
      if (idx !== -1) {
        this.programs[idx] = this.programs[this.programs.length - 1];
        this.programs.pop();
      }
      this.programMap.delete(program.cacheKey);
      program.destroy();
    }
  }

  dispose(): void {
    for (let i = 0; i < this.programs.length; i++) {
      this.programs[i].destroy();
    }
    this.programs.length = 0;
    this.programMap.clear();
  }
}
