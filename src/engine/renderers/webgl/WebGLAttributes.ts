import type { BufferAttribute, TypedArray } from '../../core/BufferAttribute.js';

export interface GLBufferRecord {
  buffer: WebGLBuffer;
  type: number;
  bytesPerElement: number;
  version: number;
  size: number;
}

function getGLType(gl: WebGL2RenderingContext, array: TypedArray): number {
  if (array instanceof Float32Array) return gl.FLOAT;
  if (array instanceof Uint16Array) return gl.UNSIGNED_SHORT;
  if (array instanceof Int16Array) return gl.SHORT;
  if (array instanceof Uint32Array) return gl.UNSIGNED_INT;
  if (array instanceof Int32Array) return gl.INT;
  if (array instanceof Int8Array) return gl.BYTE;
  if (array instanceof Uint8Array || array instanceof Uint8ClampedArray) return gl.UNSIGNED_BYTE;
  return gl.FLOAT;
}

export interface BufferSourceLike {
  array: TypedArray;
  usage: number;
  version: number;
  updateRanges?: Array<{ start: number; count: number }>;
  onUploadCallback?: () => void;
  clearUpdateRanges?: () => void;
}

interface InterleavedLike {
  isInterleavedBufferAttribute?: boolean;
  data?: BufferSourceLike;
}

export class WebGLAttributes {
  private gl: WebGL2RenderingContext;
  private buffers = new WeakMap<object, GLBufferRecord>();
  private activeBuffers = new Set<WebGLBuffer>();

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
  }

  private resolveSource(attribute: BufferAttribute): BufferSourceLike {
    const interleaved = attribute as unknown as InterleavedLike;
    if (interleaved.isInterleavedBufferAttribute && interleaved.data) {
      return interleaved.data;
    }
    return attribute;
  }

  private createBuffer(source: BufferSourceLike, bufferType: number): GLBufferRecord {
    const gl = this.gl;
    const array = source.array;
    const usage = source.usage ?? gl.STATIC_DRAW;

    const buffer = gl.createBuffer();
    if (buffer === null) {
      throw new Error('WebGLAttributes: failed to create WebGLBuffer.');
    }

    gl.bindBuffer(bufferType, buffer);
    gl.bufferData(bufferType, array, usage);

    source.onUploadCallback?.();
    source.clearUpdateRanges?.();
    this.activeBuffers.add(buffer);

    return {
      buffer,
      type: getGLType(gl, array),
      bytesPerElement: array.BYTES_PER_ELEMENT,
      version: source.version,
      size: array.byteLength,
    };
  }

  private updateBuffer(
    record: GLBufferRecord,
    source: BufferSourceLike,
    bufferType: number,
  ): void {
    const gl = this.gl;
    const array = source.array;
    const updateRanges = source.updateRanges ?? [];

    gl.bindBuffer(bufferType, record.buffer);

    if (array.byteLength !== record.size) {
      // Backing TypedArray resized (common when re-meshing a voxel chunk): reallocate via bufferData.
      gl.bufferData(bufferType, array, source.usage ?? gl.STATIC_DRAW);
      record.size = array.byteLength;
      record.type = getGLType(gl, array);
      record.bytesPerElement = array.BYTES_PER_ELEMENT;
    } else if (updateRanges.length === 0) {
      gl.bufferSubData(bufferType, 0, array);
    } else {
      for (let i = 0; i < updateRanges.length; i++) {
        const range = updateRanges[i];
        const start = range.start;
        const count = range.count;
        if (count === 0) continue;
        const end = count < 0 ? array.length : Math.min(array.length, start + count);
        gl.bufferSubData(
          bufferType,
          start * array.BYTES_PER_ELEMENT,
          array.subarray(start, end),
        );
      }
      source.clearUpdateRanges?.();
    }

    source.onUploadCallback?.();
  }

  get(attribute: BufferAttribute): GLBufferRecord | undefined {
    return this.buffers.get(this.resolveSource(attribute));
  }

  update(attribute: BufferAttribute, bufferType: number): GLBufferRecord {
    const source = this.resolveSource(attribute);
    const existing = this.buffers.get(source);
    if (existing === undefined) {
      const created = this.createBuffer(source, bufferType);
      this.buffers.set(source, created);
      return created;
    }

    if (existing.version < source.version) {
      this.updateBuffer(existing, source, bufferType);
      existing.version = source.version;
    }

    return existing;
  }

  remove(attribute: BufferAttribute): void {
    const source = this.resolveSource(attribute);
    const data = this.buffers.get(source);
    if (data !== undefined) {
      this.gl.deleteBuffer(data.buffer);
      this.activeBuffers.delete(data.buffer);
      this.buffers.delete(source);
    }
  }

  dispose(): void {
    for (const buf of this.activeBuffers) {
      this.gl.deleteBuffer(buf);
    }
    this.activeBuffers.clear();
    this.buffers = new WeakMap<object, GLBufferRecord>();
  }
}
