import { Color, Matrix4, Vector3 } from '../../math/index.js';
import type { Object3D } from '../../core/Object3D.js';

export interface LightShadowLike {
  camera: Object3D & {
    matrixWorldInverse: Matrix4;
    projectionMatrix: Matrix4;
    updateProjectionMatrix?: () => void;
    isPerspectiveCamera?: boolean;
    isOrthographicCamera?: boolean;
    fov?: number;
    far?: number;
  };
  intensity: number;
  bias: number;
  normalBias: number;
  radius: number;
  mapSize: { x: number; y: number };
  map: unknown;
  matrix: Matrix4;
  autoUpdate: boolean;
  needsUpdate: boolean;
}

export interface LightLike extends Object3D {
  isLight?: boolean;
  isAmbientLight?: boolean;
  isHemisphereLight?: boolean;
  isDirectionalLight?: boolean;
  isPointLight?: boolean;
  isSpotLight?: boolean;
  color: Color;
  groundColor?: Color;
  intensity: number;
  distance?: number;
  decay?: number;
  angle?: number;
  penumbra?: number;
  target?: Object3D;
  shadow?: LightShadowLike;
}

export interface DirectionalLightUniform {
  direction: Vector3;
  color: Color;
}

export interface HemisphereLightUniform {
  direction: Vector3;
  skyColor: Color;
  groundColor: Color;
}

export interface PointLightUniform {
  position: Vector3;
  color: Color;
  distance: number;
  decay: number;
}

export interface SpotLightUniform {
  position: Vector3;
  direction: Vector3;
  color: Color;
  distance: number;
  decay: number;
  coneCos: number;
  penumbraCos: number;
}

export interface DirectionalShadowUniform {
  shadowBias: number;
  shadowNormalBias: number;
  shadowRadius: number;
  shadowIntensity: number;
  shadowMapSize: { x: number; y: number };
}

export interface LightsState {
  ambient: Color;
  directional: DirectionalLightUniform[];
  hemisphere: HemisphereLightUniform[];
  point: PointLightUniform[];
  spot: SpotLightUniform[];
  directionalShadow: DirectionalShadowUniform[];
  directionalShadowMap: unknown[];
  directionalShadowMatrix: Matrix4[];
  numDirLights: number;
  numHemiLights: number;
  numPointLights: number;
  numSpotLights: number;
  numDirLightShadows: number;
}

const _vec = new Vector3();
const _targetPos = new Vector3();

export class WebGLRenderState {
  readonly lightsArray: LightLike[] = [];
  readonly shadowsArray: LightLike[] = [];

  readonly lightsState: LightsState = {
    ambient: new Color(0, 0, 0),
    directional: [],
    hemisphere: [],
    point: [],
    spot: [],
    directionalShadow: [],
    directionalShadowMap: [],
    directionalShadowMatrix: [],
    numDirLights: 0,
    numHemiLights: 0,
    numPointLights: 0,
    numSpotLights: 0,
    numDirLightShadows: 0,
  };

  init(): void {
    this.lightsArray.length = 0;
    this.shadowsArray.length = 0;
  }

  pushLight(light: LightLike): void {
    this.lightsArray.push(light);
    if (light.castShadow && light.shadow) {
      this.shadowsArray.push(light);
    }
  }

  setupLights(cameraMatrixWorldInverse: Matrix4, shadowMapEnabled = false): void {
    const state = this.lightsState;
    let r = 0;
    let g = 0;
    let b = 0;

    let dirIdx = 0;
    let hemiIdx = 0;
    let pointIdx = 0;
    let spotIdx = 0;
    let dirShadowIdx = 0;

    for (let i = 0; i < this.lightsArray.length; i++) {
      const light = this.lightsArray[i];
      const color = light.color;
      const intensity = light.intensity;

      if (light.isAmbientLight) {
        r += color.r * intensity;
        g += color.g * intensity;
        b += color.b * intensity;
      } else if (light.isHemisphereLight) {
        let entry = state.hemisphere[hemiIdx];
        if (!entry) {
          entry = {
            direction: new Vector3(),
            skyColor: new Color(),
            groundColor: new Color(),
          };
          state.hemisphere[hemiIdx] = entry;
        }

        entry.direction.setFromMatrixPosition(light.matrixWorld);
        entry.direction.transformDirection(cameraMatrixWorldInverse);
        entry.skyColor.copy(color).multiplyScalar(intensity);
        if (light.groundColor) {
          entry.groundColor.copy(light.groundColor).multiplyScalar(intensity);
        } else {
          entry.groundColor.setRGB(0, 0, 0);
        }
        hemiIdx++;
      } else if (light.isDirectionalLight) {
        let entry = state.directional[dirIdx];
        if (!entry) {
          entry = { direction: new Vector3(), color: new Color() };
          state.directional[dirIdx] = entry;
        }

        _vec.setFromMatrixPosition(light.matrixWorld);
        if (light.target) {
          _targetPos.setFromMatrixPosition(light.target.matrixWorld);
          _vec.sub(_targetPos);
        }
        _vec.transformDirection(cameraMatrixWorldInverse);
        entry.direction.copy(_vec);
        entry.color.copy(color).multiplyScalar(intensity);

        if (shadowMapEnabled && light.castShadow && light.shadow) {
          const shadow = light.shadow;
          let sEntry = state.directionalShadow[dirShadowIdx];
          if (!sEntry) {
            sEntry = {
              shadowBias: 0,
              shadowNormalBias: 0,
              shadowRadius: 1,
              shadowIntensity: 1,
              shadowMapSize: { x: 512, y: 512 },
            };
            state.directionalShadow[dirShadowIdx] = sEntry;
          }
          sEntry.shadowBias = shadow.bias;
          sEntry.shadowNormalBias = shadow.normalBias;
          sEntry.shadowRadius = shadow.radius;
          sEntry.shadowIntensity = shadow.intensity;
          sEntry.shadowMapSize.x = shadow.mapSize.x;
          sEntry.shadowMapSize.y = shadow.mapSize.y;
          const rt = shadow.map as { depthTexture?: unknown; texture?: unknown } | null;
          state.directionalShadowMap[dirShadowIdx] = rt?.depthTexture ?? rt?.texture ?? null;
          state.directionalShadowMatrix[dirShadowIdx] = shadow.matrix;
          dirShadowIdx++;
        }

        dirIdx++;
      } else if (light.isPointLight) {
        let entry = state.point[pointIdx];
        if (!entry) {
          entry = {
            position: new Vector3(),
            color: new Color(),
            distance: 0,
            decay: 2,
          };
          state.point[pointIdx] = entry;
        }

        entry.position.setFromMatrixPosition(light.matrixWorld);
        entry.position.applyMatrix4(cameraMatrixWorldInverse);
        entry.color.copy(color).multiplyScalar(intensity);
        entry.distance = light.distance ?? 0;
        entry.decay = light.decay ?? 2;
        pointIdx++;
      } else if (light.isSpotLight) {
        let entry = state.spot[spotIdx];
        if (!entry) {
          entry = {
            position: new Vector3(),
            direction: new Vector3(),
            color: new Color(),
            distance: 0,
            decay: 2,
            coneCos: 0.5,
            penumbraCos: 0.5,
          };
          state.spot[spotIdx] = entry;
        }

        _vec.setFromMatrixPosition(light.matrixWorld);
        entry.position.copy(_vec).applyMatrix4(cameraMatrixWorldInverse);

        if (light.target) {
          _targetPos.setFromMatrixPosition(light.target.matrixWorld);
          _vec.sub(_targetPos);
        }
        _vec.transformDirection(cameraMatrixWorldInverse);
        entry.direction.copy(_vec);
        entry.color.copy(color).multiplyScalar(intensity);
        entry.distance = light.distance ?? 0;
        entry.decay = light.decay ?? 2;
        const angle = light.angle ?? Math.PI / 3;
        const penumbra = light.penumbra ?? 0;
        entry.coneCos = Math.cos(angle);
        entry.penumbraCos = Math.cos(angle * (1 - Math.max(0, Math.min(1, penumbra))));
        spotIdx++;
      }
    }

    state.ambient.setRGB(r, g, b);
    state.directional.length = dirIdx;
    state.hemisphere.length = hemiIdx;
    state.point.length = pointIdx;
    state.spot.length = spotIdx;
    state.directionalShadow.length = dirShadowIdx;
    state.directionalShadowMap.length = dirShadowIdx;
    state.directionalShadowMatrix.length = dirShadowIdx;
    state.numDirLights = dirIdx;
    state.numHemiLights = hemiIdx;
    state.numPointLights = pointIdx;
    state.numSpotLights = spotIdx;
    state.numDirLightShadows = dirShadowIdx;
  }
}

export class WebGLRenderStates {
  private states = new WeakMap<object, WebGLRenderState>();

  get(scene: object): WebGLRenderState {
    let state = this.states.get(scene);
    if (state === undefined) {
      state = new WebGLRenderState();
      this.states.set(scene, state);
    }
    return state;
  }

  dispose(): void {
    this.states = new WeakMap<object, WebGLRenderState>();
  }
}
