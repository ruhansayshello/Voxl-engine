import { Box3, BufferAttribute, BufferGeometry, Sphere, Vector3 } from '../engine';

// ============================================================================
// Zero-Copy Transferable Geometry Protocol (Shared by Main Thread & Web Worker)
// ============================================================================

export interface TransferableVoxelMesh {
  positions: ArrayBuffer;
  normals: ArrayBuffer;
  colors: ArrayBuffer;
  uvs: ArrayBuffer;
  voxelMaterial: ArrayBuffer;
  lodLevel: ArrayBuffer;
  indices: ArrayBuffer;
  vertexCount: number;
  indexCount: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export type WorldMesherWorkerRequest =
  | {
      type: 'init';
      generation: number;
      seed: number;
      includeStarterClearing: boolean;
      edits?: Int32Array;
    }
  | {
      type: 'edits';
      generation: number;
      edits: Int32Array;
    }
  | {
      type: 'clearEdits';
      generation: number;
    }
  | {
      type: 'meshLod0';
      id: number;
      generation: number;
      key: string;
      cx: number;
      cz: number;
    }
  | {
      type: 'meshLodTile';
      id: number;
      generation: number;
      key: string;
      level: number;
      tx: number;
      tz: number;
      innerSeamMask: number;
    };

export type WorldMesherWorkerResponse =
  | {
      type: 'stale';
      id: number;
      generation: number;
      key: string;
    }
  | {
      type: 'lod0Result';
      id: number;
      generation: number;
      key: string;
      cx: number;
      cz: number;
      originY: number;
      minRidgeY: number;
      mesh: TransferableVoxelMesh;
    }
  | {
      type: 'lodTileResult';
      id: number;
      generation: number;
      key: string;
      level: number;
      tx: number;
      tz: number;
      minY: number;
      maxY: number;
      minRidgeY: number;
      mesh: TransferableVoxelMesh;
    };

function extractTightBuffer(attr: BufferAttribute | undefined, empty: ArrayBufferView): ArrayBuffer {
  if (!attr || attr.array.byteLength === 0) {
    return empty.buffer as ArrayBuffer;
  }
  const arr = attr.array;
  if (arr.byteOffset === 0 && arr.byteLength === arr.buffer.byteLength) {
    return arr.buffer as ArrayBuffer;
  }
  return arr.buffer.slice(arr.byteOffset, arr.byteOffset + arr.byteLength) as ArrayBuffer;
}

/**
 * Extracts raw attribute ArrayBuffers from a BufferGeometry for zero-copy
 * Worker postMessage transfer (caller should dispose the source geometry afterward).
 */
export function packGeometryToTransfer(geo: BufferGeometry): {
  mesh: TransferableVoxelMesh;
  transfer: Transferable[];
} {
  const posAttr = geo.getAttribute('position');
  const normAttr = geo.getAttribute('normal');
  const colAttr = geo.getAttribute('color');
  const uvAttr = geo.getAttribute('uv');
  const matAttr = geo.getAttribute('voxelMaterial');
  const lodAttr = geo.getAttribute('lodLevel');
  const idxAttr = geo.getIndex() ?? undefined;

  const vertexCount = posAttr ? posAttr.count : 0;
  const indexCount = idxAttr ? idxAttr.count : 0;

  if (!geo.boundingBox) {
    geo.computeBoundingBox();
  }
  const box = geo.boundingBox;

  const positions = extractTightBuffer(posAttr, new Float32Array(0));
  const normals = extractTightBuffer(normAttr, new Float32Array(0));
  const colors = extractTightBuffer(colAttr, new Float32Array(0));
  const uvs = extractTightBuffer(uvAttr, new Float32Array(0));
  const voxelMaterial = extractTightBuffer(matAttr, new Int8Array(0));
  const lodLevel = extractTightBuffer(lodAttr, new Int8Array(0));
  const indices = extractTightBuffer(idxAttr, new Uint32Array(0));

  const mesh: TransferableVoxelMesh = {
    positions,
    normals,
    colors,
    uvs,
    voxelMaterial,
    lodLevel,
    indices,
    vertexCount,
    indexCount,
    minX: box && Number.isFinite(box.min.x) ? box.min.x : 0,
    minY: box && Number.isFinite(box.min.y) ? box.min.y : 0,
    minZ: box && Number.isFinite(box.min.z) ? box.min.z : 0,
    maxX: box && Number.isFinite(box.max.x) ? box.max.x : 0,
    maxY: box && Number.isFinite(box.max.y) ? box.max.y : 0,
    maxZ: box && Number.isFinite(box.max.z) ? box.max.z : 0,
  };

  return {
    mesh,
    transfer: [positions, normals, colors, uvs, voxelMaterial, lodLevel, indices],
  };
}

/**
 * Reconstructs a render-ready BufferGeometry on the main thread directly from
 * transferred ArrayBuffers with zero copies and precomputed bounds.
 */
export function unpackTransferToGeometry(mesh: TransferableVoxelMesh): BufferGeometry {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(mesh.positions), 3));
  geo.setAttribute('normal', new BufferAttribute(new Float32Array(mesh.normals), 3));
  geo.setAttribute('color', new BufferAttribute(new Float32Array(mesh.colors), 3));
  geo.setAttribute('uv', new BufferAttribute(new Float32Array(mesh.uvs), 2));
  geo.setAttribute('voxelMaterial', new BufferAttribute(new Int8Array(mesh.voxelMaterial), 1));
  geo.setAttribute('lodLevel', new BufferAttribute(new Int8Array(mesh.lodLevel), 1));
  geo.setIndex(new BufferAttribute(new Uint32Array(mesh.indices), 1));

  if (mesh.vertexCount > 0) {
    geo.boundingBox = new Box3(
      new Vector3(mesh.minX, mesh.minY, mesh.minZ),
      new Vector3(mesh.maxX, mesh.maxY, mesh.maxZ)
    );
    const cx = (mesh.minX + mesh.maxX) * 0.5;
    const cy = (mesh.minY + mesh.maxY) * 0.5;
    const cz = (mesh.minZ + mesh.maxZ) * 0.5;
    const rx = (mesh.maxX - mesh.minX) * 0.5;
    const ry = (mesh.maxY - mesh.minY) * 0.5;
    const rz = (mesh.maxZ - mesh.minZ) * 0.5;
    geo.boundingSphere = new Sphere(new Vector3(cx, cy, cz), Math.hypot(rx, ry, rz));
  } else {
    geo.boundingBox = new Box3(new Vector3(0, 0, 0), new Vector3(0, 0, 0));
    geo.boundingSphere = new Sphere(new Vector3(0, 0, 0), 0);
  }

  return geo;
}
