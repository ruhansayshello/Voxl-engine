import { Color, Sphere, Vector2, Vector3, type ColorRepresentation } from '../math/index.js';
import { Float32BufferAttribute } from '../core/BufferAttribute.js';
import { BufferGeometry } from '../core/BufferGeometry.js';
import type { RaycasterLike } from '../core/Mesh.js';
import { Object3D } from '../core/Object3D.js';
import { LineBasicMaterial } from '../materials/LineBasicMaterial.js';
import { PointsMaterial } from '../materials/PointsMaterial.js';
import { SpriteMaterial } from '../materials/ExtendedMaterials.js';
import type { Material } from '../materials/Material.js';
import { Line } from './Line.js';
import { LineSegments } from './LineSegments.js';

let _spriteGeometry: BufferGeometry | null = null;

function getSharedSpriteGeometry(): BufferGeometry {
  if (_spriteGeometry === null) {
    _spriteGeometry = new BufferGeometry();
    _spriteGeometry.setIndex([0, 1, 2, 0, 2, 3]);
    _spriteGeometry.setAttribute(
      'position',
      new Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3),
    );
    _spriteGeometry.setAttribute(
      'uv',
      new Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2),
    );
  }
  return _spriteGeometry;
}

const _worldPos = new Vector3();
const _worldScale = new Vector3();
const _camRight = new Vector3();
const _camUp = new Vector3();
const _vA = new Vector3();
const _vB = new Vector3();
const _vC = new Vector3();
const _vD = new Vector3();
const _hitPoint = new Vector3();
const _ptWorld = new Vector3();
const _ptOnRay = new Vector3();
const _worldSphere = new Sphere();

export class Sprite extends Object3D {
  readonly isSprite = true;
  readonly isMesh = true;
  override type = 'Sprite';

  geometry: BufferGeometry;
  material: SpriteMaterial;
  center = new Vector2(0.5, 0.5);

  constructor(material: SpriteMaterial = new SpriteMaterial()) {
    super();
    this.geometry = getSharedSpriteGeometry();
    this.material = material;
  }

  override raycast(raycaster: unknown, intersects: unknown[]): void {
    const rc = raycaster as RaycasterLike & {
      camera?: Object3D | null;
    };

    _worldPos.setFromMatrixPosition(this.matrixWorld);
    _worldScale.setFromMatrixScale(this.matrixWorld);

    if (rc.camera) {
      const ce = rc.camera.matrixWorld.elements;
      _camRight.set(ce[0], ce[1], ce[2]).normalize();
      _camUp.set(ce[4], ce[5], ce[6]).normalize();
    } else {
      // Fallback billboard basis orthogonal to ray direction
      const d = rc.ray.direction;
      const upRef = Math.abs(d.y) < 0.99 ? _vA.set(0, 1, 0) : _vA.set(1, 0, 0);
      _camRight.crossVectors(upRef, d).normalize();
      _camUp.crossVectors(d, _camRight).normalize();
    }

    const rot = this.material?.rotation ?? 0;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const cx = this.center.x;
    const cy = this.center.y;
    const sx = _worldScale.x;
    const sy = _worldScale.y;

    const placeCorner = (lx: number, ly: number, out: Vector3) => {
      const ax = (lx - cx) * sx;
      const ay = (ly - cy) * sy;
      const rx = cos * ax - sin * ay;
      const ry = sin * ax + cos * ay;
      out
        .copy(_worldPos)
        .addScaledVector(_camRight, rx)
        .addScaledVector(_camUp, ry);
    };

    placeCorner(0, 0, _vA);
    placeCorner(1, 0, _vB);
    placeCorner(1, 1, _vC);
    placeCorner(0, 1, _vD);

    let hit = rc.ray.intersectTriangle(_vA, _vB, _vC, false, _hitPoint);
    if (hit === null) {
      hit = rc.ray.intersectTriangle(_vA, _vC, _vD, false, _hitPoint);
    }
    if (hit === null) return;

    const distance = rc.ray.origin.distanceTo(hit);
    if (distance < rc.near || distance > rc.far) return;

    intersects.push({
      distance,
      point: hit.clone(),
      face: null,
      object: this,
    });
  }

  override copy(source: this, recursive = true): this {
    super.copy(source, recursive);
    this.center.copy(source.center);
    this.material = source.material;
    return this;
  }
}

export class Points extends Object3D {
  readonly isPoints = true;
  override type = 'Points';

  geometry: BufferGeometry;
  material: Material | Material[];

  constructor(
    geometry: BufferGeometry = new BufferGeometry(),
    material: Material | Material[] = new PointsMaterial(),
  ) {
    super();
    this.geometry = geometry;
    this.material = material;
  }

  override raycast(raycaster: unknown, intersects: unknown[]): void {
    const rc = raycaster as RaycasterLike & {
      params?: { Points?: { threshold?: number } };
    };
    const geometry = this.geometry;
    const position = geometry.attributes.position;
    if (!position || position.count === 0) return;

    const threshold = rc.params?.Points?.threshold ?? 1;
    const thresholdSq = threshold * threshold;

    if (geometry.boundingSphere === null) {
      geometry.computeBoundingSphere();
    }
    if (geometry.boundingSphere !== null) {
      _worldSphere.copy(geometry.boundingSphere).applyMatrix4(this.matrixWorld);
      _worldSphere.radius += threshold;
      if (!rc.ray.intersectsSphere(_worldSphere)) return;
    }

    const index = geometry.index;
    const drawRange = geometry.drawRange;
    const totalCount = index ? index.count : position.count;
    const start = Math.max(0, drawRange.start);
    const end = Math.min(totalCount, drawRange.start + drawRange.count);

    const testPoint = (vertIndex: number) => {
      _ptWorld.fromBufferAttribute(position, vertIndex).applyMatrix4(this.matrixWorld);
      const distSq = rc.ray.distanceSqToPoint(_ptWorld);
      if (distSq >= thresholdSq) return;

      rc.ray.closestPointToPoint(_ptWorld, _ptOnRay);
      const distance = rc.ray.origin.distanceTo(_ptOnRay);
      if (distance < rc.near || distance > rc.far) return;

      intersects.push({
        distance,
        distanceToRay: Math.sqrt(distSq),
        point: _ptWorld.clone(),
        index: vertIndex,
        face: null,
        object: this,
      });
    };

    if (index !== null) {
      const arr = index.array;
      for (let i = start; i < end; i++) {
        testPoint(arr[i]);
      }
    } else {
      for (let i = start; i < end; i++) {
        testPoint(i);
      }
    }
  }

  override copy(source: this, recursive = true): this {
    super.copy(source, recursive);
    this.material = Array.isArray(source.material) ? source.material.slice() : source.material;
    this.geometry = source.geometry;
    return this;
  }
}

export class LineLoop extends Line {
  override readonly isLineLoop = true;
  override type = 'LineLoop';
}

export class GridHelper extends LineSegments {
  override type = 'GridHelper';

  constructor(
    size = 10,
    divisions = 10,
    color1: ColorRepresentation = 0x444444,
    color2: ColorRepresentation = 0x888888,
  ) {
    const c1 = new Color(color1);
    const c2 = new Color(color2);
    const center = divisions / 2;
    const step = size / divisions;
    const halfSize = size / 2;

    const vertices: number[] = [];
    const colors: number[] = [];

    for (let i = 0, j = 0, k = -halfSize; i <= divisions; i++, k += step) {
      vertices.push(-halfSize, 0, k, halfSize, 0, k);
      vertices.push(k, 0, -halfSize, k, 0, halfSize);

      const color = i === center ? c1 : c2;
      color.toArray(colors, j); j += 3;
      color.toArray(colors, j); j += 3;
      color.toArray(colors, j); j += 3;
      color.toArray(colors, j); j += 3;
    }

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));

    const material = new LineBasicMaterial({ vertexColors: true, toneMapped: false });
    super(geometry, material);
  }

  dispose(): void {
    (this.geometry as BufferGeometry).dispose?.();
    if (!Array.isArray(this.material)) {
      (this.material as Material).dispose?.();
    }
  }
}
