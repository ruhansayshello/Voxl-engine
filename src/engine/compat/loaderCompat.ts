/**
 * Lightweight Three.js loader, skeleton, interleaved buffer, and animation compatibility
 * primitives so `three/examples/jsm/loaders/GLTFLoader.js` and `DRACOLoader.js` execute
 * cleanly against our custom engine without pulling `three` core into the bundle.
 */

import { Color, Matrix4, Quaternion, Vector3 } from '../math/index.js';
import { BufferAttribute, Float32BufferAttribute, type TypedArray } from '../core/BufferAttribute.js';
import { BufferGeometry } from '../core/BufferGeometry.js';
import { Mesh } from '../core/Mesh.js';
import { Object3D } from '../core/Object3D.js';
import { LineBasicMaterial } from '../materials/LineBasicMaterial.js';
import { LineSegments } from '../objects/LineSegments.js';
import { Texture } from '../textures/Texture.js';
import {
  AttachedBindMode,
  InterpolateDiscrete,
  InterpolateLinear,
  LoopOnce,
  LoopPingPong,
  LoopRepeat,
} from '../constants.js';

const _offsetMatrix = new Matrix4();
const _identityMatrix = new Matrix4();
const _q0 = new Quaternion();
const _q1 = new Quaternion();
const _qOut = new Quaternion();
const _invRootMatrix = new Matrix4();
const _boneMatrix = new Matrix4();
const _bonePos = new Vector3();

export class InterleavedBuffer {
  readonly isInterleavedBuffer = true;
  array: TypedArray;
  stride: number;
  count: number;
  usage = 35044;
  version = 0;

  constructor(array: TypedArray, stride: number) {
    this.array = array;
    this.stride = stride;
    this.count = array !== undefined ? array.length / stride : 0;
  }

  set needsUpdate(value: boolean) {
    if (value) this.version++;
  }

  clone(): InterleavedBuffer {
    const ClonedCtor = this.array.constructor as new (arr: TypedArray) => TypedArray;
    return new InterleavedBuffer(new ClonedCtor(this.array), this.stride);
  }
}

export class InterleavedBufferAttribute {
  readonly isInterleavedBufferAttribute = true;
  name = '';
  data: InterleavedBuffer;
  itemSize: number;
  offset: number;
  normalized: boolean;

  constructor(interleavedBuffer: InterleavedBuffer, itemSize: number, offset: number, normalized = false) {
    this.data = interleavedBuffer;
    this.itemSize = itemSize;
    this.offset = offset;
    this.normalized = normalized;
  }

  get count(): number {
    return this.data.count;
  }

  get array(): TypedArray {
    return this.data.array;
  }

  getX(index: number): number {
    return this.data.array[index * this.data.stride + this.offset];
  }

  getY(index: number): number {
    return this.data.array[index * this.data.stride + this.offset + 1];
  }

  getZ(index: number): number {
    return this.data.array[index * this.data.stride + this.offset + 2];
  }

  getW(index: number): number {
    return this.data.array[index * this.data.stride + this.offset + 3];
  }

  clone(): BufferAttribute {
    const out = new Float32Array(this.count * this.itemSize);
    for (let i = 0; i < this.count; i++) {
      const base = i * this.data.stride + this.offset;
      for (let k = 0; k < this.itemSize; k++) {
        out[i * this.itemSize + k] = this.data.array[base + k];
      }
    }
    return new BufferAttribute(out, this.itemSize, this.normalized);
  }
}

export class Bone extends Object3D {
  readonly isBone = true;
  override type = 'Bone';
}

export class Skeleton {
  bones: Bone[];
  boneInverses: Matrix4[];
  boneMatrices: Float32Array;
  boneTexture: Texture | null = null;
  frame = -1;

  constructor(bones: Bone[] = [], boneInverses: Matrix4[] = []) {
    this.bones = bones.slice();
    this.boneInverses = boneInverses.slice();
    this.boneMatrices = new Float32Array(this.bones.length * 16);
    if (this.boneInverses.length === 0 && this.bones.length > 0) {
      this.calculateInverses();
    }
  }

  calculateInverses(): void {
    this.boneInverses.length = 0;
    for (let i = 0; i < this.bones.length; i++) {
      const inv = new Matrix4();
      if (this.bones[i]) inv.copy(this.bones[i].matrixWorld).invert();
      this.boneInverses.push(inv);
    }
  }

  pose(): void {
    for (let i = 0; i < this.bones.length; i++) {
      const bone = this.bones[i];
      if (bone && this.boneInverses[i]) {
        bone.matrixWorld.copy(this.boneInverses[i]).invert();
      }
    }
    for (let i = 0; i < this.bones.length; i++) {
      const bone = this.bones[i];
      if (!bone) continue;
      if (bone.parent && (bone.parent as Bone).isBone) {
        bone.matrix.copy(bone.parent.matrixWorld).invert().multiply(bone.matrixWorld);
      } else {
        bone.matrix.copy(bone.matrixWorld);
      }
      bone.matrix.decompose(bone.position, bone.quaternion, bone.scale);
    }
  }

  update(): void {
    const bones = this.bones;
    const boneInverses = this.boneInverses;
    const needed = bones.length * 16;
    if (this.boneMatrices.length < needed) {
      this.boneMatrices = new Float32Array(needed);
    }

    for (let i = 0; i < bones.length; i++) {
      const matrix = bones[i] ? bones[i].matrixWorld : _identityMatrix;
      const inverse = boneInverses[i] ?? _identityMatrix;
      _offsetMatrix.multiplyMatrices(matrix, inverse);
      _offsetMatrix.toArray(this.boneMatrices, i * 16);
    }

    if (this.boneTexture !== null) {
      this.boneTexture.needsUpdate = true;
    }
  }

  dispose(): void {
    if (this.boneTexture !== null) {
      this.boneTexture.dispose();
      this.boneTexture = null;
    }
  }
}

export class SkinnedMesh extends Mesh {
  readonly isSkinnedMesh = true;
  override type = 'SkinnedMesh';

  bindMode: string = AttachedBindMode;
  bindMatrix = new Matrix4();
  bindMatrixInverse = new Matrix4();
  skeleton: Skeleton | null = null;

  bind(skeleton: Skeleton, bindMatrix?: Matrix4): void {
    this.skeleton = skeleton;
    if (bindMatrix === undefined) {
      this.updateMatrixWorld(true);
      this.skeleton.calculateInverses();
      bindMatrix = this.matrixWorld;
    }
    this.bindMatrix.copy(bindMatrix);
    this.bindMatrixInverse.copy(bindMatrix).invert();
  }
}

export class Interpolant {
  parameterPositions: ArrayLike<number>;
  resultBuffer: Float32Array;
  sampleValues: ArrayLike<number>;
  valueSize: number;
  settings: unknown = null;
  DefaultSettings_: Record<string, unknown> = {};
  protected _cachedIndex = 0;

  constructor(
    parameterPositions: ArrayLike<number>,
    sampleValues: ArrayLike<number>,
    sampleSize: number,
    resultBuffer?: Float32Array,
  ) {
    this.parameterPositions = parameterPositions;
    this.sampleValues = sampleValues;
    this.valueSize = sampleSize;
    this.resultBuffer = resultBuffer ?? new Float32Array(sampleSize);
  }

  protected copySampleValue_(index: number): Float32Array {
    const result = this.resultBuffer;
    const values = this.sampleValues;
    const stride = this.valueSize;
    const offset = index * stride;
    for (let i = 0; i < stride; i++) {
      result[i] = values[offset + i];
    }
    return result;
  }

  protected interpolate_(i1: number, t0: number, t: number, t1: number): Float32Array {
    const result = this.resultBuffer;
    const values = this.sampleValues;
    const stride = this.valueSize;
    const offset1 = i1 * stride;
    const offset0 = offset1 - stride;
    const weight1 = t1 !== t0 ? (t - t0) / (t1 - t0) : 0;
    const weight0 = 1 - weight1;
    for (let i = 0; i < stride; i++) {
      result[i] = values[offset0 + i] * weight0 + values[offset1 + i] * weight1;
    }
    return result;
  }

  evaluate(t: number): Float32Array {
    const pp = this.parameterPositions;
    const len = pp.length;
    if (len === 0) return this.resultBuffer;
    if (len === 1 || t <= pp[0]) return this.copySampleValue_(0);
    if (t >= pp[len - 1]) return this.copySampleValue_(len - 1);

    // Binary search for interval [i1 - 1, i1] where pp[i1 - 1] <= t <= pp[i1]
    let lo = 1;
    let hi = len - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (pp[mid] < t) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    this._cachedIndex = lo;
    return this.interpolate_(lo, pp[lo - 1], t, pp[lo]);
  }
}

export class DiscreteInterpolant extends Interpolant {
  protected override interpolate_(i1: number, _t0: number, _t: number, _t1: number): Float32Array {
    return this.copySampleValue_(i1 - 1);
  }
}

export class LinearInterpolant extends Interpolant {}

export class QuaternionLinearInterpolant extends Interpolant {
  protected override interpolate_(i1: number, t0: number, t: number, t1: number): Float32Array {
    const result = this.resultBuffer;
    const values = this.sampleValues;
    const stride = this.valueSize;
    const alpha = t1 !== t0 ? (t - t0) / (t1 - t0) : 0;
    const offset1 = i1 * stride;
    const offset0 = offset1 - stride;

    for (let offset = 0; offset < stride; offset += 4) {
      _q0.set(
        values[offset0 + offset],
        values[offset0 + offset + 1],
        values[offset0 + offset + 2],
        values[offset0 + offset + 3],
      );
      _q1.set(
        values[offset1 + offset],
        values[offset1 + offset + 1],
        values[offset1 + offset + 2],
        values[offset1 + offset + 3],
      );
      _qOut.slerpQuaternions(_q0, _q1, alpha);
      result[offset] = _qOut.x;
      result[offset + 1] = _qOut.y;
      result[offset + 2] = _qOut.z;
      result[offset + 3] = _qOut.w;
    }
    return result;
  }
}

export class KeyframeTrack {
  name: string;
  times: Float32Array;
  values: Float32Array;
  interpolation: number;
  ValueTypeName = 'number';

  constructor(
    name: string,
    times: ArrayLike<number>,
    values: ArrayLike<number>,
    interpolation = InterpolateLinear,
  ) {
    this.name = name;
    this.times = new Float32Array(times);
    this.values = new Float32Array(values);
    this.interpolation = interpolation;
  }

  getValueSize(): number {
    return this.times.length > 0 ? Math.max(1, Math.floor(this.values.length / this.times.length)) : 1;
  }

  createInterpolant(result?: Float32Array): Interpolant {
    const size = this.getValueSize();
    if (this.interpolation === InterpolateDiscrete) {
      return new DiscreteInterpolant(this.times, this.values, size, result);
    }
    return new LinearInterpolant(this.times, this.values, size, result);
  }
}

export class NumberKeyframeTrack extends KeyframeTrack {
  override ValueTypeName = 'number';
}

export class VectorKeyframeTrack extends KeyframeTrack {
  override ValueTypeName = 'vector';
}

export class QuaternionKeyframeTrack extends KeyframeTrack {
  override ValueTypeName = 'quaternion';

  override createInterpolant(result?: Float32Array): Interpolant {
    const size = this.getValueSize();
    if (this.interpolation === InterpolateDiscrete) {
      return new DiscreteInterpolant(this.times, this.values, size, result);
    }
    return new QuaternionLinearInterpolant(this.times, this.values, size, result);
  }
}

export class AnimationClip {
  name: string;
  tracks: KeyframeTrack[];
  duration: number;
  uuid = '';

  constructor(name = '', duration = -1, tracks: KeyframeTrack[] = []) {
    this.name = name;
    this.tracks = tracks;
    this.duration = duration;
    if (this.duration < 0) {
      this.resetDuration();
    }
  }

  resetDuration(): this {
    let maxTime = 0;
    for (let i = 0; i < this.tracks.length; i++) {
      const times = this.tracks[i].times;
      if (times.length > 0) {
        const last = times[times.length - 1];
        if (last > maxTime) maxTime = last;
      }
    }
    this.duration = maxTime;
    return this;
  }

  static findByName(clips: AnimationClip[], name: string): AnimationClip | null {
    for (let i = 0; i < clips.length; i++) {
      if (clips[i].name === name) return clips[i];
    }
    return null;
  }
}

interface ParsedTrackBinding {
  nodeName: string;
  propertyName: string;
  propertyIndex: string | null;
  interpolant: Interpolant;
  track: KeyframeTrack;
}

function parseTrackName(trackName: string): {
  nodeName: string;
  propertyName: string;
  propertyIndex: string | null;
} {
  // Supports "NodeName.position", "NodeName.quaternion", "NodeName.morphTargetInfluences[0]", ".position"
  const lastDot = trackName.lastIndexOf('.');
  let nodeName = '';
  let propPart = trackName;
  if (lastDot !== -1) {
    nodeName = trackName.slice(0, lastDot);
    propPart = trackName.slice(lastDot + 1);
  }
  const bracketMatch = /^([^\[]+)\[([^\]]+)\]$/.exec(propPart);
  if (bracketMatch) {
    return { nodeName, propertyName: bracketMatch[1], propertyIndex: bracketMatch[2] };
  }
  return { nodeName, propertyName: propPart, propertyIndex: null };
}

export class AnimationAction {
  readonly clip: AnimationClip;
  readonly localRoot: Object3D | null;
  time = 0;
  timeScale = 1;
  weight = 1;
  loop: number = LoopRepeat;
  repetitions = Infinity;
  paused = false;
  enabled = true;
  clampWhenFinished = false;

  /** @internal */
  _running = false;
  /** @internal */
  _bindings: ParsedTrackBinding[];

  constructor(clip: AnimationClip, localRoot: Object3D | null = null) {
    this.clip = clip;
    this.localRoot = localRoot;
    this._bindings = clip.tracks.map((track) => {
      const parsed = parseTrackName(track.name);
      return {
        ...parsed,
        track,
        interpolant: track.createInterpolant(),
      };
    });
  }

  play(): this {
    this._running = true;
    this.paused = false;
    this.enabled = true;
    return this;
  }

  stop(): this {
    this._running = false;
    this.time = 0;
    return this;
  }

  reset(): this {
    this.paused = false;
    this.enabled = true;
    this.time = 0;
    return this;
  }

  setLoop(mode: number, repetitions: number): this {
    this.loop = mode;
    this.repetitions = repetitions;
    return this;
  }

  setEffectiveTimeScale(timeScale: number): this {
    this.timeScale = timeScale;
    return this;
  }

  setEffectiveWeight(weight: number): this {
    this.weight = weight;
    return this;
  }

  isRunning(): boolean {
    return this._running && this.enabled && !this.paused && this.timeScale !== 0;
  }
}

export class AnimationMixer {
  private _root: Object3D;
  private _actions: AnimationAction[] = [];
  time = 0;
  timeScale = 1;

  constructor(root: Object3D) {
    this._root = root;
  }

  clipAction(clip: AnimationClip, optionalRoot?: Object3D): AnimationAction {
    const localRoot = optionalRoot ?? null;
    for (let i = 0; i < this._actions.length; i++) {
      const a = this._actions[i];
      if (a.clip === clip && a.localRoot === localRoot) {
        return a;
      }
    }
    const action = new AnimationAction(clip, localRoot);
    this._actions.push(action);
    return action;
  }

  stopAllAction(): this {
    for (let i = 0; i < this._actions.length; i++) {
      this._actions[i].stop();
    }
    return this;
  }

  uncacheClip(clip: AnimationClip): void {
    this._actions = this._actions.filter((a) => a.clip !== clip);
  }

  getRoot(): Object3D {
    return this._root;
  }

  private _applyBinding(root: Object3D, binding: ParsedTrackBinding, sampleTime: number): void {
    let target: Object3D | undefined = root;
    if (binding.nodeName) {
      if (root.name === binding.nodeName) {
        target = root;
      } else {
        target = root.getObjectByName(binding.nodeName);
      }
    }
    if (!target) return;

    const val = binding.interpolant.evaluate(sampleTime);
    const prop = binding.propertyName;

    if (prop === 'position' && val.length >= 3) {
      target.position.set(val[0], val[1], val[2]);
    } else if (prop === 'scale' && val.length >= 3) {
      target.scale.set(val[0], val[1], val[2]);
    } else if (prop === 'quaternion' && val.length >= 4) {
      target.quaternion.set(val[0], val[1], val[2], val[3]).normalize();
    } else if (prop === 'rotation' && val.length >= 3) {
      target.rotation.set(val[0], val[1], val[2]);
    } else if (prop === 'visible') {
      target.visible = val[0] !== 0;
    } else if (binding.propertyIndex !== null) {
      const container = (target as unknown as Record<string, Record<string | number, unknown>>)[prop];
      if (container && typeof container === 'object') {
        container[binding.propertyIndex] = val[0];
      }
    } else {
      const obj = target as unknown as Record<string, unknown>;
      if (val.length === 1) {
        obj[prop] = val[0];
      }
    }
  }

  update(deltaTime: number): this {
    const dt = deltaTime * this.timeScale;
    this.time += dt;

    for (let i = 0; i < this._actions.length; i++) {
      const action = this._actions[i];
      if (!action._running || !action.enabled) continue;

      const duration = action.clip.duration;
      if (!action.paused) {
        action.time += dt * action.timeScale;
      }

      let sampleTime = action.time;
      if (duration > 0) {
        if (action.loop === LoopOnce) {
          if (sampleTime >= duration) {
            sampleTime = duration;
            action.time = duration;
            if (!action.clampWhenFinished) {
              action._running = false;
            } else {
              action.paused = true;
            }
          } else if (sampleTime < 0) {
            sampleTime = 0;
            action.time = 0;
          }
        } else if (action.loop === LoopPingPong) {
          const cycle = duration * 2;
          const mod = ((sampleTime % cycle) + cycle) % cycle;
          sampleTime = mod <= duration ? mod : cycle - mod;
        } else {
          // LoopRepeat
          sampleTime = ((sampleTime % duration) + duration) % duration;
        }
      } else {
        sampleTime = 0;
      }

      const root = action.localRoot ?? this._root;
      for (let b = 0; b < action._bindings.length; b++) {
        this._applyBinding(root, action._bindings[b], sampleTime);
      }
    }

    return this;
  }
}

function collectBones(object: Object3D, out: Bone[]): void {
  if ((object as Bone).isBone) {
    out.push(object as Bone);
  }
  for (let i = 0; i < object.children.length; i++) {
    collectBones(object.children[i], out);
  }
}

export class SkeletonHelper extends LineSegments {
  readonly isSkeletonHelper = true;
  override type = 'SkeletonHelper';
  root: Object3D;
  bones: Bone[] = [];

  constructor(object: Object3D) {
    const bones: Bone[] = [];
    collectBones(object, bones);

    const vertices: number[] = [];
    const colors: number[] = [];
    const color1 = new Color(0, 0, 1);
    const color2 = new Color(0, 1, 0);

    for (let i = 0; i < bones.length; i++) {
      const bone = bones[i];
      if (bone.parent && (bone.parent as Bone).isBone) {
        vertices.push(0, 0, 0, 0, 0, 0);
        colors.push(color1.r, color1.g, color1.b, color2.r, color2.g, color2.b);
      }
    }

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));

    const material = new LineBasicMaterial({
      vertexColors: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      transparent: true,
    });

    super(geometry, material);

    this.root = object;
    this.bones = bones;
    this.matrix = object.matrixWorld;
    this.matrixAutoUpdate = false;
    this.updateMatrixWorld(true);
  }

  override updateMatrixWorld(force?: boolean): void {
    const bones = this.bones;
    const position = this.geometry.attributes.position as BufferAttribute | undefined;

    if (position && position.count > 0) {
      this.root.updateMatrixWorld(true);
      _invRootMatrix.copy(this.root.matrixWorld).invert();

      let j = 0;
      for (let i = 0; i < bones.length; i++) {
        const bone = bones[i];
        if (bone.parent && (bone.parent as Bone).isBone) {
          _boneMatrix.multiplyMatrices(_invRootMatrix, bone.matrixWorld);
          _bonePos.setFromMatrixPosition(_boneMatrix);
          position.setXYZ(j, _bonePos.x, _bonePos.y, _bonePos.z);

          _boneMatrix.multiplyMatrices(_invRootMatrix, bone.parent.matrixWorld);
          _bonePos.setFromMatrixPosition(_boneMatrix);
          position.setXYZ(j + 1, _bonePos.x, _bonePos.y, _bonePos.z);
          j += 2;
        }
      }
      position.needsUpdate = true;
    }

    super.updateMatrixWorld(force);
  }

  dispose(): void {
    (this.geometry as BufferGeometry).dispose?.();
    if (!Array.isArray(this.material)) {
      (this.material as LineBasicMaterial).dispose?.();
    }
  }
}

export const PropertyBinding = {
  sanitizeNodeName(name: string): string {
    return name.replace(/\s/g, '_').replace(/[\[\].:/]/g, '');
  },
};

export class LoadingManager {
  isLoading = false;
  itemsLoaded = 0;
  itemsTotal = 0;
  onStart?: (url: string, itemsLoaded: number, itemsTotal: number) => void;
  onLoad?: () => void;
  onProgress?: (url: string, itemsLoaded: number, itemsTotal: number) => void;
  onError?: (url: string) => void;

  private _urlModifier: ((url: string) => string) | null = null;
  private _handlers: Array<{ regex: RegExp; loader: unknown }> = [];

  constructor(
    onLoad?: () => void,
    onProgress?: (url: string, itemsLoaded: number, itemsTotal: number) => void,
    onError?: (url: string) => void,
  ) {
    this.onLoad = onLoad;
    this.onProgress = onProgress;
    this.onError = onError;
  }

  itemStart(url: string): void {
    this.itemsTotal++;
    if (!this.isLoading) {
      this.onStart?.(url, this.itemsLoaded, this.itemsTotal);
    }
    this.isLoading = true;
  }

  itemEnd(url: string): void {
    this.itemsLoaded++;
    this.onProgress?.(url, this.itemsLoaded, this.itemsTotal);
    if (this.itemsLoaded >= this.itemsTotal) {
      this.isLoading = false;
      this.onLoad?.();
    }
  }

  itemError(url: string): void {
    this.onError?.(url);
  }

  setURLModifier(transform: ((url: string) => string) | null): this {
    this._urlModifier = transform;
    return this;
  }

  resolveURL(url: string): string {
    return this._urlModifier ? this._urlModifier(url) : url;
  }

  addHandler(regex: RegExp, loader: unknown): this {
    this._handlers.push({ regex, loader });
    return this;
  }

  getHandler(file: string): unknown {
    for (let i = 0; i < this._handlers.length; i++) {
      const h = this._handlers[i];
      if (h.regex.test(file)) return h.loader;
    }
    return null;
  }
}

export const DefaultLoadingManager = new LoadingManager();

export class Loader {
  manager: LoadingManager;
  crossOrigin = 'anonymous';
  withCredentials = false;
  path = '';
  resourcePath = '';
  requestHeader: Record<string, string> = {};

  constructor(manager?: LoadingManager) {
    this.manager = manager ?? DefaultLoadingManager;
  }

  setCrossOrigin(crossOrigin: string): this {
    this.crossOrigin = crossOrigin;
    return this;
  }

  setWithCredentials(value: boolean): this {
    this.withCredentials = value;
    return this;
  }

  setPath(path: string): this {
    this.path = path;
    return this;
  }

  setResourcePath(resourcePath: string): this {
    this.resourcePath = resourcePath;
    return this;
  }

  setRequestHeader(requestHeader: Record<string, string>): this {
    this.requestHeader = requestHeader;
    return this;
  }
}

export class FileLoader extends Loader {
  responseType = '';

  setResponseType(value: string): this {
    this.responseType = value;
    return this;
  }

  load(
    url: string,
    onLoad?: (data: string | ArrayBuffer) => void,
    _onProgress?: (event: ProgressEvent) => void,
    onError?: (err: unknown) => void,
  ): void {
    const fullUrl = this.path ? this.path + url : url;
    const resolved = this.manager.resolveURL(fullUrl);
    this.manager.itemStart(resolved);

    const init: RequestInit = {
      headers: this.requestHeader,
      credentials: this.withCredentials ? 'include' : 'same-origin',
    };

    fetch(resolved, init)
      .then((res): Promise<string | ArrayBuffer> => {
        if (!res.ok) throw new Error(`HTTP ${res.status} loading ${resolved}`);
        return this.responseType === 'arraybuffer' ? res.arrayBuffer() : res.text();
      })
      .then((data) => {
        this.manager.itemEnd(resolved);
        onLoad?.(data);
      })
      .catch((err) => {
        this.manager.itemError(resolved);
        this.manager.itemEnd(resolved);
        onError?.(err);
      });
  }

  loadAsync(url: string, onProgress?: (event: ProgressEvent) => void): Promise<string | ArrayBuffer> {
    return new Promise((resolve, reject) => {
      this.load(url, resolve, onProgress, reject);
    });
  }
}

export class ImageBitmapLoader extends Loader {
  options: ImageBitmapOptions = { premultiplyAlpha: 'none' };

  setOptions(options: ImageBitmapOptions): this {
    this.options = options;
    return this;
  }

  load(
    url: string,
    onLoad?: (bitmap: ImageBitmap) => void,
    _onProgress?: (event: ProgressEvent) => void,
    onError?: (err: unknown) => void,
  ): void {
    const fullUrl = this.path ? this.path + url : url;
    const resolved = this.manager.resolveURL(fullUrl);
    this.manager.itemStart(resolved);

    const init: RequestInit = {
      headers: this.requestHeader,
      credentials: this.withCredentials ? 'include' : 'same-origin',
    };

    fetch(resolved, init)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} loading ${resolved}`);
        return res.blob();
      })
      .then((blob) => createImageBitmap(blob, this.options))
      .then((bitmap) => {
        this.manager.itemEnd(resolved);
        onLoad?.(bitmap);
      })
      .catch((err) => {
        this.manager.itemError(resolved);
        this.manager.itemEnd(resolved);
        onError?.(err);
      });
  }

  loadAsync(url: string, onProgress?: (event: ProgressEvent) => void): Promise<ImageBitmap> {
    return new Promise((resolve, reject) => {
      this.load(url, resolve, onProgress, reject);
    });
  }
}

export class TextureLoader extends Loader {
  load(
    url: string,
    onLoad?: (texture: Texture) => void,
    _onProgress?: (event: ProgressEvent) => void,
    onError?: (err: unknown) => void,
  ): Texture {
    const texture = new Texture();
    const fullUrl = this.path ? this.path + url : url;
    const resolved = this.manager.resolveURL(fullUrl);
    this.manager.itemStart(resolved);

    const img = new Image();
    img.crossOrigin = this.crossOrigin;
    img.onload = () => {
      texture.image = img;
      texture.needsUpdate = true;
      this.manager.itemEnd(resolved);
      onLoad?.(texture);
    };
    img.onerror = (err) => {
      this.manager.itemError(resolved);
      this.manager.itemEnd(resolved);
      onError?.(err);
    };
    img.src = resolved;
    return texture;
  }

  loadAsync(url: string, onProgress?: (event: ProgressEvent) => void): Promise<Texture> {
    return new Promise((resolve, reject) => {
      this.load(url, resolve, onProgress, reject);
    });
  }
}

export const LoaderUtils = {
  extractUrlBase(url: string): string {
    const index = url.lastIndexOf('/');
    return index === -1 ? './' : url.slice(0, index + 1);
  },
  resolveURL(url: string, path: string): string {
    if (!url) return '';
    if (/^https?:\/\//i.test(url) || /^data:.*,.*$/i.test(url) || /^blob:.*$/i.test(url)) {
      return url;
    }
    return path + url;
  },
};
