import { Matrix4, Ray, Sphere, Vector3 } from '../math/index.js';
import { BufferGeometry } from '../core/BufferGeometry.js';
import { Float32BufferAttribute } from '../core/BufferAttribute.js';
import { Mesh, type BufferGeometryLike, type MaterialLike, type RaycasterLike } from '../core/Mesh.js';
import { LineBasicMaterial } from '../materials/LineBasicMaterial.js';

const _start = new Vector3();
const _end = new Vector3();
const _worldSphere = new Sphere();
const _interRay = new Vector3();
const _interSegment = new Vector3();
const _segDir = new Vector3();
const _diff = new Vector3();
const _invMatrix = new Matrix4();
const _localRay = new Ray();

/**
 * Computes minimum squared distance between a ray (origin, dir) and a finite
 * line segment [v0, v1], writing closest points to optionalOutRay / optionalOutSeg.
 */
function rayDistanceSqToSegment(
  ray: Ray,
  v0: Vector3,
  v1: Vector3,
  outRay: Vector3,
  outSeg: Vector3,
): number {
  const segCenterX = (v0.x + v1.x) * 0.5;
  const segCenterY = (v0.y + v1.y) * 0.5;
  const segCenterZ = (v0.z + v1.z) * 0.5;

  _segDir.subVectors(v1, v0);
  const segExtent = _segDir.length() * 0.5;
  if (segExtent < 1e-10) {
    outSeg.copy(v0);
    ray.closestPointToPoint(v0, outRay);
    return outRay.distanceToSquared(outSeg);
  }
  _segDir.multiplyScalar(1 / (2 * segExtent));

  _diff.set(
    ray.origin.x - segCenterX,
    ray.origin.y - segCenterY,
    ray.origin.z - segCenterZ,
  );

  const a01 = -ray.direction.dot(_segDir);
  const b0 = _diff.dot(ray.direction);
  const b1 = -_diff.dot(_segDir);
  const det = Math.abs(1 - a01 * a01);

  let s0: number;
  let s1: number;

  if (det > 1e-8) {
    s0 = a01 * b1 - b0;
    s1 = a01 * b0 - b1;
    const extDet = segExtent * det;

    if (s0 >= 0) {
      if (s1 >= -extDet) {
        if (s1 <= extDet) {
          // Interior of ray and segment
          const invDet = 1 / det;
          s0 *= invDet;
          s1 *= invDet;
        } else {
          // Endpoint v1
          s1 = segExtent;
          s0 = Math.max(0, -(a01 * s1 + b0));
        }
      } else {
        // Endpoint v0
        s1 = -segExtent;
        s0 = Math.max(0, -(a01 * s1 + b0));
      }
    } else {
      if (s1 <= -extDet) {
        s0 = Math.max(0, -(-a01 * segExtent + b0));
        s1 = s0 > 0 ? -segExtent : Math.min(Math.max(-segExtent, -b1), segExtent);
      } else if (s1 <= extDet) {
        s0 = 0;
        s1 = Math.min(Math.max(-segExtent, -b1), segExtent);
      } else {
        s0 = Math.max(0, -(a01 * segExtent + b0));
        s1 = s0 > 0 ? segExtent : Math.min(Math.max(-segExtent, -b1), segExtent);
      }
    }
  } else {
    // Ray and segment are parallel
    s1 = a01 > 0 ? -segExtent : segExtent;
    s0 = Math.max(0, -(a01 * s1 + b0));
  }

  outRay.copy(ray.direction).multiplyScalar(s0).add(ray.origin);
  outSeg
    .copy(_segDir)
    .multiplyScalar(s1)
    .add(new Vector3(segCenterX, segCenterY, segCenterZ));
  return outRay.distanceToSquared(outSeg);
}

export class Line extends Mesh {
  override isMesh = false;
  readonly isLine = true;
  isLineSegments = false;
  isLineLoop?: boolean;

  constructor(
    geometry: BufferGeometryLike = new BufferGeometry(),
    material: MaterialLike | MaterialLike[] = new LineBasicMaterial(),
  ) {
    super(geometry, material);
    this.type = 'Line';
  }

  computeLineDistances(): this {
    const geometry = this.geometry;
    if (geometry.index !== null) {
      return this;
    }

    const position = geometry.attributes.position;
    if (position === undefined) return this;

    const distances = new Float32Array(position.count);
    if (position.count > 0) {
      distances[0] = 0;
      for (let i = 1; i < position.count; i++) {
        _start.fromBufferAttribute(position, i - 1);
        _end.fromBufferAttribute(position, i);
        distances[i] = distances[i - 1] + _start.distanceTo(_end);
      }
    }

    if (geometry instanceof BufferGeometry) {
      geometry.setAttribute('lineDistance', new Float32BufferAttribute(distances, 1));
    } else {
      geometry.attributes.lineDistance = new Float32BufferAttribute(distances, 1);
    }

    return this;
  }

  override raycast(raycaster: unknown, intersects: unknown[]): void {
    const rc = raycaster as RaycasterLike & {
      params?: { Line?: { threshold?: number } };
    };
    const geometry = this.geometry;
    const position = geometry.attributes.position;
    if (!position || position.count < 2) return;

    const threshold = rc.params?.Line?.threshold ?? 1;
    const thresholdSq = threshold * threshold;

    // Broad-phase sphere check expanded by threshold
    if (geometry.boundingSphere === null) {
      geometry.computeBoundingSphere();
    }
    if (geometry.boundingSphere !== null) {
      _worldSphere.copy(geometry.boundingSphere).applyMatrix4(this.matrixWorld);
      _worldSphere.radius += threshold;
      if (!rc.ray.intersectsSphere(_worldSphere)) return;
    }

    const step = this.isLineSegments ? 2 : 1;
    const drawRange = geometry.drawRange;
    const index = geometry.index;
    const totalCount = index ? index.count : position.count;
    const start = Math.max(0, drawRange.start);
    const end = Math.min(totalCount, drawRange.start + drawRange.count);

    const testSegment = (iA: number, iB: number, segIndex: number) => {
      _start.fromBufferAttribute(position, iA).applyMatrix4(this.matrixWorld);
      _end.fromBufferAttribute(position, iB).applyMatrix4(this.matrixWorld);

      const distSq = rayDistanceSqToSegment(rc.ray, _start, _end, _interRay, _interSegment);
      if (distSq > thresholdSq) return;

      const distance = rc.ray.origin.distanceTo(_interRay);
      if (distance < rc.near || distance > rc.far) return;

      intersects.push({
        distance,
        distanceToRay: Math.sqrt(distSq),
        point: _interSegment.clone(),
        index: segIndex,
        face: null,
        faceIndex: null,
        object: this,
      });
    };

    if (index !== null) {
      for (let i = start; i + 1 < end; i += step) {
        testSegment(index.getX(i), index.getX(i + 1), i);
      }
      if (this.isLineLoop && end - start >= 2) {
        testSegment(index.getX(end - 1), index.getX(start), end - 1);
      }
    } else {
      for (let i = start; i + 1 < end; i += step) {
        testSegment(i, i + 1, i);
      }
      if (this.isLineLoop && end - start >= 2) {
        testSegment(end - 1, start, end - 1);
      }
    }

    // Keep unused local vars referenced for potential local-space extensions
    void _invMatrix;
    void _localRay;
  }

  override copy(source: this, recursive = true): this {
    super.copy(source, recursive);
    return this;
  }

  override clone(recursive = true): this {
    const cloned = new Line(this.geometry, this.material) as this;
    return cloned.copy(this, recursive);
  }
}
