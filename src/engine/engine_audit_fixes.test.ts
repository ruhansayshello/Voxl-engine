import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ACESFilmicToneMapping,
  AmbientLight,
  AnimationClip,
  AnimationMixer,
  Bone,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  ChunkBatchRenderer,
  Color,
  DataTexture,
  DepthTexture,
  DirectionalLight,
  DiscreteInterpolant,
  DoubleSide,
  DynamicResolutionScaler,
  EffectComposer,
  FileLoader,
  Float32BufferAttribute,
  FogExp2,
  GPUChunkCuller,
  Group,
  HemisphereLight,
  HorizonOcclusionCuller,
  InGameHud,
  InstancedMesh,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Line,
  LineBasicMaterial,
  LineLoop,
  LineSegments,
  LinearInterpolant,
  LoadingManager,
  LoopOnce,
  LoopPingPong,
  LoopRepeat,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshPhongMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Object3D,
  OutputPass,
  Pass,
  PerspectiveCamera,
  Plane,
  PointLight,
  Points,
  PointsMaterial,
  Quaternion,
  QuaternionKeyframeTrack,
  QuaternionLinearInterpolant,
  Raycaster,
  RenderPass,
  SRGBColorSpace,
  Scene,
  Skeleton,
  SkeletonHelper,
  SkinnedMesh,
  Sphere,
  SpotLight,
  Sprite,
  SpriteMaterial,
  UnsignedIntType,
  VOXEL_RAYMARCH_WGSL,
  Vector3,
  VectorKeyframeTrack,
  VoxelWorld,
  WebGLRenderTarget,
  WebGLRenderer,
  WebGPURenderer,
  type GPUDeviceLike,
  type GPUBufferLike,
} from './index';

// ============================================================================
// Shared Rich WebGL2 Mock (supports shaders, uniforms, textures, FBOs, VAOs, TF)
// ============================================================================

interface GLCall {
  fn: string;
  args: unknown[];
}

function createRichMockWebGL2() {
  const calls: GLCall[] = [];
  let nextId = 1;
  const compiledPrograms: Array<{
    program: object;
    vertexSource: string;
    fragmentSource: string;
  }> = [];
  const programUniforms = new Map<object, Array<{ name: string; type: number; size: number }>>();
  const programAttribs = new Map<object, Array<{ name: string; type: number; size: number }>>();
  const uniformUploads = new Map<string, unknown>();

  // Track GL state for getParameter queries (used by GPUChunkCuller restore test)
  let currentProgram: object | null = null;
  let currentVao: object | null = null;
  let currentArrayBuffer: object | null = null;
  let rasterizerDiscard = false;

  const record = (fn: string, ...args: unknown[]) => {
    calls.push({ fn, args });
  };

  function parseUniformsAndAttribs(combined: string) {
    const uniforms: Array<{ name: string; type: number; size: number }> = [];
    const seenU = new Set<string>();
    const pushU = (name: string, type: number, size = 1) => {
      if (seenU.has(name)) return;
      seenU.add(name);
      uniforms.push({ name, type, size });
    };

    const typeMap: Record<string, number> = {
      float: 0x1406,
      int: 0x1404,
      bool: 0x8b56,
      vec2: 0x8b50,
      vec3: 0x8b51,
      vec4: 0x8b52,
      mat2: 0x8b5a,
      mat3: 0x8b5b,
      mat4: 0x8b5c,
      sampler2D: 0x8b5e,
    };

    // Match simple uniforms & uniform arrays: uniform <type> <name>[N];
    const uRegex = /\buniform\s+(?:highp\s+|mediump\s+|lowp\s+)?(\w+)\s+(\w+)(?:\s*\[\s*(\d+)\s*\])?\s*;/g;
    let m: RegExpExecArray | null;
    while ((m = uRegex.exec(combined)) !== null) {
      const [, glslType, name, countStr] = m;
      const count = countStr ? Number(countStr) : 1;
      if (typeMap[glslType] !== undefined) {
        if (countStr !== undefined) {
          pushU(`${name}[0]`, typeMap[glslType], count);
        } else {
          pushU(name, typeMap[glslType], 1);
        }
      } else if (glslType === 'DirectionalLight') {
        for (let i = 0; i < count; i++) {
          pushU(`${name}[${i}].direction`, 0x8b51, 1);
          pushU(`${name}[${i}].color`, 0x8b51, 1);
        }
      } else if (glslType === 'PointLight') {
        for (let i = 0; i < count; i++) {
          pushU(`${name}[${i}].position`, 0x8b51, 1);
          pushU(`${name}[${i}].color`, 0x8b51, 1);
          pushU(`${name}[${i}].distance`, 0x1406, 1);
          pushU(`${name}[${i}].decay`, 0x1406, 1);
        }
      } else if (glslType === 'SpotLight') {
        for (let i = 0; i < count; i++) {
          pushU(`${name}[${i}].position`, 0x8b51, 1);
          pushU(`${name}[${i}].direction`, 0x8b51, 1);
          pushU(`${name}[${i}].color`, 0x8b51, 1);
          pushU(`${name}[${i}].distance`, 0x1406, 1);
          pushU(`${name}[${i}].decay`, 0x1406, 1);
          pushU(`${name}[${i}].coneCos`, 0x1406, 1);
          pushU(`${name}[${i}].penumbraCos`, 0x1406, 1);
        }
      } else if (glslType === 'HemisphereLight') {
        for (let i = 0; i < count; i++) {
          pushU(`${name}[${i}].direction`, 0x8b51, 1);
          pushU(`${name}[${i}].skyColor`, 0x8b51, 1);
          pushU(`${name}[${i}].groundColor`, 0x8b51, 1);
        }
      } else if (glslType === 'DirectionalLightShadow') {
        for (let i = 0; i < count; i++) {
          pushU(`${name}[${i}].shadowIntensity`, 0x1406, 1);
          pushU(`${name}[${i}].shadowBias`, 0x1406, 1);
          pushU(`${name}[${i}].shadowNormalBias`, 0x1406, 1);
          pushU(`${name}[${i}].shadowRadius`, 0x1406, 1);
          pushU(`${name}[${i}].shadowMapSize`, 0x8b50, 1);
        }
      }
    }

    const attribs: Array<{ name: string; type: number; size: number }> = [];
    const seenA = new Set<string>();
    const aRegex = /\b(?:attribute|in)\s+(?:highp\s+|mediump\s+|lowp\s+)?(\w+)\s+(\w+)\s*;/g;
    while ((m = aRegex.exec(combined)) !== null) {
      const [, glslType, name] = m;
      if (seenA.has(name)) continue;
      if (name.startsWith('v') && name.length > 1 && name[1] === name[1].toUpperCase()) continue;
      seenA.add(name);
      attribs.push({ name, type: typeMap[glslType] ?? 0x8b51, size: 1 });
    }
    if (!seenA.has('position')) {
      attribs.unshift({ name: 'position', type: 0x8b51, size: 1 });
    }
    return { uniforms, attribs };
  }

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ACTIVE_UNIFORMS: 0x8b86,
    ACTIVE_ATTRIBUTES: 0x8b89,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    TRANSFORM_FEEDBACK: 0x8e22,
    TRANSFORM_FEEDBACK_BUFFER: 0x8c8e,
    INTERLEAVED_ATTRIBS: 0x8c8c,
    SEPARATE_ATTRIBS: 0x8c8d,
    RASTERIZER_DISCARD: 0x8c89,
    CURRENT_PROGRAM: 0x8b8d,
    VERTEX_ARRAY_BINDING: 0x85b5,
    ARRAY_BUFFER_BINDING: 0x8894,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    DYNAMIC_READ: 0x88e9,
    FLOAT: 0x1406,
    UNSIGNED_SHORT: 0x1403,
    SHORT: 0x1402,
    UNSIGNED_INT: 0x1405,
    INT: 0x1404,
    BYTE: 0x1400,
    UNSIGNED_BYTE: 0x1401,
    HALF_FLOAT: 0x140b,
    FLOAT_VEC2: 0x8b50,
    FLOAT_VEC3: 0x8b51,
    FLOAT_VEC4: 0x8b52,
    FLOAT_MAT2: 0x8b5a,
    FLOAT_MAT3: 0x8b5b,
    FLOAT_MAT4: 0x8b5c,
    SAMPLER_2D: 0x8b5e,
    TRIANGLES: 0x0004,
    LINES: 0x0001,
    LINE_LOOP: 0x0002,
    LINE_STRIP: 0x0003,
    POINTS: 0x0000,
    BLEND: 0x0be2,
    DEPTH_TEST: 0x0b71,
    CULL_FACE: 0x0b44,
    SCISSOR_TEST: 0x0c11,
    POLYGON_OFFSET_FILL: 0x8037,
    BACK: 0x0405,
    FRONT: 0x0404,
    FRONT_AND_BACK: 0x0408,
    CW: 0x0900,
    CCW: 0x0901,
    NEVER: 0x0200,
    LESS: 0x0201,
    EQUAL: 0x0202,
    LEQUAL: 0x0203,
    GREATER: 0x0204,
    NOTEQUAL: 0x0205,
    GEQUAL: 0x0206,
    ALWAYS: 0x0207,
    FUNC_ADD: 0x8006,
    FUNC_SUBTRACT: 0x800a,
    FUNC_REVERSE_SUBTRACT: 0x800b,
    MIN: 0x8007,
    MAX: 0x8008,
    ZERO: 0,
    ONE: 1,
    SRC_COLOR: 0x0300,
    ONE_MINUS_SRC_COLOR: 0x0301,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    DST_ALPHA: 0x0304,
    ONE_MINUS_DST_ALPHA: 0x0305,
    DST_COLOR: 0x0306,
    ONE_MINUS_DST_COLOR: 0x0307,
    SRC_ALPHA_SATURATE: 0x0308,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x0100,
    STENCIL_BUFFER_BIT: 0x0400,
    TEXTURE0: 0x84c0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_3D: 0x806f,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_WRAP_R: 0x8072,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_MIN_FILTER: 0x2801,
    REPEAT: 0x2901,
    CLAMP_TO_EDGE: 0x812f,
    MIRRORED_REPEAT: 0x8370,
    NEAREST: 0x2600,
    LINEAR: 0x2601,
    NEAREST_MIPMAP_NEAREST: 0x2700,
    LINEAR_MIPMAP_NEAREST: 0x2701,
    NEAREST_MIPMAP_LINEAR: 0x2702,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    RGBA: 0x1908,
    RGBA8: 0x8058,
    SRGB8_ALPHA8: 0x8c43,
    RGBA16F: 0x881a,
    RGBA32F: 0x8814,
    RED: 0x1903,
    R8: 0x8229,
    DEPTH_COMPONENT: 0x1902,
    DEPTH_COMPONENT16: 0x81a5,
    DEPTH_COMPONENT24: 0x81a6,
    DEPTH_COMPONENT32F: 0x8cac,
    DEPTH_STENCIL: 0x84f9,
    DEPTH24_STENCIL8: 0x88f0,
    UNSIGNED_INT_24_8: 0x84fa,
    FRAMEBUFFER: 0x8d40,
    READ_FRAMEBUFFER: 0x8ca8,
    DRAW_FRAMEBUFFER: 0x8ca9,
    RENDERBUFFER: 0x8d41,
    COLOR_ATTACHMENT0: 0x8ce0,
    DEPTH_ATTACHMENT: 0x8d00,
    DEPTH_STENCIL_ATTACHMENT: 0x821a,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_ALIGNMENT: 0x0cf5,
    MAX_TEXTURE_IMAGE_UNITS: 0x8872,
    MAX_VERTEX_TEXTURE_IMAGE_UNITS: 0x8b4c,
    MAX_TEXTURE_SIZE: 0x0d33,
    MAX_CUBE_MAP_TEXTURE_SIZE: 0x851c,
    MAX_VERTEX_ATTRIBS: 0x8869,
    MAX_VERTEX_UNIFORM_VECTORS: 0x8dfb,
    MAX_VARYING_VECTORS: 0x8dfc,
    MAX_FRAGMENT_UNIFORM_VECTORS: 0x8dfd,
    MAX_SAMPLES: 0x8d57,

    getParameter(pname: number) {
      if (pname === 0x0d33) return 8192;
      if (pname === 0x8869) return 16;
      if (pname === 0x8872) return 16;
      if (pname === 0x84ff) return 16; // MAX_TEXTURE_MAX_ANISOTROPY_EXT
      if (pname === 0x8b8d) return currentProgram;
      if (pname === 0x85b5) return currentVao;
      if (pname === 0x8894) return currentArrayBuffer;
      return 32;
    },
    isEnabled(cap: number) {
      if (cap === 0x8c89) return rasterizerDiscard;
      return false;
    },
    getExtension(name: string) {
      if (name === 'EXT_texture_filter_anisotropic') {
        return {
          TEXTURE_MAX_ANISOTROPY_EXT: 0x84fe,
          MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84ff,
        };
      }
      if (name === 'EXT_color_buffer_float') return {};
      if (name === 'WEBGL_lose_context') {
        return {
          loseContext: () => record('loseContext'),
          restoreContext: () => record('restoreContext'),
        };
      }
      return null;
    },
    getContextAttributes() {
      return { alpha: false, depth: true, stencil: true, antialias: false };
    },
    createShader(type: number) {
      const s = { _id: nextId++, type, source: '' };
      record('createShader', type);
      return s;
    },
    shaderSource(shader: { source: string }, source: string) {
      shader.source = source;
      record('shaderSource');
    },
    compileShader(shader: object) {
      record('compileShader', shader);
    },
    getShaderParameter(_s: object, pname: number) {
      return pname === 0x8b81 ? true : null;
    },
    getShaderInfoLog() {
      return '';
    },
    deleteShader(shader: object) {
      record('deleteShader', shader);
    },
    createProgram() {
      const p = { _id: nextId++, shaders: [] as Array<{ type: number; source: string }> };
      record('createProgram');
      return p;
    },
    attachShader(program: { shaders: Array<{ type: number; source: string }> }, shader: { type: number; source: string }) {
      program.shaders.push(shader);
      record('attachShader');
    },
    transformFeedbackVaryings(_p: object, varyings: string[], mode: number) {
      record('transformFeedbackVaryings', varyings, mode);
    },
    linkProgram(program: { shaders: Array<{ type: number; source: string }> }) {
      record('linkProgram');
      const vs = program.shaders.find((s) => s.type === 0x8b31)?.source ?? '';
      const fs = program.shaders.find((s) => s.type === 0x8b30)?.source ?? '';
      compiledPrograms.push({ program, vertexSource: vs, fragmentSource: fs });
      const { uniforms, attribs } = parseUniformsAndAttribs(`${vs}\n${fs}`);
      programUniforms.set(program, uniforms);
      programAttribs.set(program, attribs);
    },
    getProgramParameter(program: object, pname: number) {
      if (pname === 0x8b82) return true;
      if (pname === 0x8b86) return (programUniforms.get(program) ?? []).length;
      if (pname === 0x8b89) return (programAttribs.get(program) ?? []).length;
      return 0;
    },
    getProgramInfoLog() {
      return '';
    },
    getActiveUniform(program: object, idx: number) {
      return (programUniforms.get(program) ?? [])[idx] ?? null;
    },
    getUniformLocation(_program: object, name: string) {
      return { name };
    },
    getActiveAttrib(program: object, idx: number) {
      return (programAttribs.get(program) ?? [])[idx] ?? null;
    },
    getAttribLocation(program: object, name: string) {
      const list = programAttribs.get(program) ?? [];
      return list.findIndex((a) => a.name === name);
    },
    deleteProgram(program: object) {
      record('deleteProgram', program);
    },
    useProgram(program: object | null) {
      currentProgram = program;
      record('useProgram', program);
    },
    enable(cap: number) {
      if (cap === 0x8c89) rasterizerDiscard = true;
      record('enable', cap);
    },
    disable(cap: number) {
      if (cap === 0x8c89) rasterizerDiscard = false;
      record('disable', cap);
    },
    blendEquation(mode: number) {
      record('blendEquation', mode);
    },
    blendEquationSeparate(rgb: number, a: number) {
      record('blendEquationSeparate', rgb, a);
    },
    blendFunc(s: number, d: number) {
      record('blendFunc', s, d);
    },
    blendFuncSeparate(sr: number, dr: number, sa: number, da: number) {
      record('blendFuncSeparate', sr, dr, sa, da);
    },
    depthMask(flag: boolean) {
      record('depthMask', flag);
    },
    depthFunc(func: number) {
      record('depthFunc', func);
    },
    colorMask(r: boolean, g: boolean, b: boolean, a: boolean) {
      record('colorMask', r, g, b, a);
    },
    cullFace(mode: number) {
      record('cullFace', mode);
    },
    frontFace(mode: number) {
      record('frontFace', mode);
    },
    polygonOffset(f: number, u: number) {
      record('polygonOffset', f, u);
    },
    lineWidth(w: number) {
      record('lineWidth', w);
    },
    viewport(x: number, y: number, w: number, h: number) {
      record('viewport', x, y, w, h);
    },
    scissor(x: number, y: number, w: number, h: number) {
      record('scissor', x, y, w, h);
    },
    clearColor(r: number, g: number, b: number, a: number) {
      record('clearColor', r, g, b, a);
    },
    clearDepth(d: number) {
      record('clearDepth', d);
    },
    clearStencil(s: number) {
      record('clearStencil', s);
    },
    clear(bits: number) {
      record('clear', bits);
    },
    activeTexture(slot: number) {
      record('activeTexture', slot);
    },
    createTexture() {
      const t = { _id: nextId++ };
      record('createTexture');
      return t;
    },
    bindTexture(target: number, tex: object | null) {
      record('bindTexture', target, tex);
    },
    deleteTexture(tex: object) {
      record('deleteTexture', tex);
    },
    pixelStorei(pname: number, param: number) {
      record('pixelStorei', pname, param);
    },
    texParameteri(target: number, pname: number, param: number) {
      record('texParameteri', target, pname, param);
    },
    texParameterf(target: number, pname: number, param: number) {
      record('texParameterf', target, pname, param);
    },
    texImage2D(...args: unknown[]) {
      record('texImage2D', ...args);
    },
    texSubImage2D(...args: unknown[]) {
      record('texSubImage2D', ...args);
    },
    copyTexSubImage2D(...args: unknown[]) {
      record('copyTexSubImage2D', ...args);
    },
    generateMipmap(target: number) {
      record('generateMipmap', target);
    },
    createFramebuffer() {
      const fb = { _id: nextId++ };
      record('createFramebuffer');
      return fb;
    },
    bindFramebuffer(target: number, fb: object | null) {
      record('bindFramebuffer', target, fb);
    },
    framebufferTexture2D(...args: unknown[]) {
      record('framebufferTexture2D', ...args);
    },
    deleteFramebuffer(fb: object) {
      record('deleteFramebuffer', fb);
    },
    blitFramebuffer(...args: unknown[]) {
      record('blitFramebuffer', ...args);
    },
    createRenderbuffer() {
      const rb = { _id: nextId++ };
      record('createRenderbuffer');
      return rb;
    },
    bindRenderbuffer(target: number, rb: object | null) {
      record('bindRenderbuffer', target, rb);
    },
    renderbufferStorage(...args: unknown[]) {
      record('renderbufferStorage', ...args);
    },
    framebufferRenderbuffer(...args: unknown[]) {
      record('framebufferRenderbuffer', ...args);
    },
    deleteRenderbuffer(rb: object) {
      record('deleteRenderbuffer', rb);
    },
    readPixels(...args: unknown[]) {
      record('readPixels', ...args);
    },
    createBuffer() {
      const b = { _id: nextId++ };
      record('createBuffer');
      return b;
    },
    bindBuffer(target: number, buf: object | null) {
      if (target === 0x8892) currentArrayBuffer = buf;
      record('bindBuffer', target, buf);
    },
    bindBufferBase(target: number, idx: number, buf: object | null) {
      record('bindBufferBase', target, idx, buf);
    },
    bufferData(target: number, data: unknown, usage: number) {
      record('bufferData', target, data, usage);
    },
    bufferSubData(target: number, offset: number, data: unknown) {
      record('bufferSubData', target, offset, data);
    },
    getBufferSubData(_target: number, _srcOffset: number, dst: ArrayBufferView) {
      if (dst instanceof Float32Array) dst.fill(1);
      record('getBufferSubData');
    },
    deleteBuffer(buf: object) {
      record('deleteBuffer', buf);
    },
    createVertexArray() {
      const vao = { _id: nextId++ };
      record('createVertexArray');
      return vao;
    },
    bindVertexArray(vao: object | null) {
      currentVao = vao;
      record('bindVertexArray', vao);
    },
    deleteVertexArray(vao: object) {
      record('deleteVertexArray', vao);
    },
    createTransformFeedback() {
      const tf = { _id: nextId++ };
      record('createTransformFeedback');
      return tf;
    },
    bindTransformFeedback(target: number, tf: object | null) {
      record('bindTransformFeedback', target, tf);
    },
    beginTransformFeedback(mode: number) {
      record('beginTransformFeedback', mode);
    },
    endTransformFeedback() {
      record('endTransformFeedback');
    },
    deleteTransformFeedback(tf: object) {
      record('deleteTransformFeedback', tf);
    },
    enableVertexAttribArray(idx: number) {
      record('enableVertexAttribArray', idx);
    },
    disableVertexAttribArray(idx: number) {
      record('disableVertexAttribArray', idx);
    },
    vertexAttribPointer(idx: number, size: number, type: number, norm: boolean, stride: number, offset: number) {
      record('vertexAttribPointer', idx, size, type, norm, stride, offset);
    },
    vertexAttribIPointer(idx: number, size: number, type: number, stride: number, offset: number) {
      record('vertexAttribIPointer', idx, size, type, stride, offset);
    },
    vertexAttribDivisor(idx: number, div: number) {
      record('vertexAttribDivisor', idx, div);
    },
    drawArrays(mode: number, first: number, count: number) {
      record('drawArrays', mode, first, count);
    },
    drawArraysInstanced(mode: number, first: number, count: number, primcount: number) {
      record('drawArraysInstanced', mode, first, count, primcount);
    },
    drawElements(mode: number, count: number, type: number, offset: number) {
      record('drawElements', mode, count, type, offset);
    },
    drawElementsInstanced(mode: number, count: number, type: number, offset: number, primcount: number) {
      record('drawElementsInstanced', mode, count, type, offset, primcount);
    },
    uniform1f(loc: { name: string } | null, v: number) {
      if (loc) uniformUploads.set(loc.name, v);
      record('uniform1f', loc?.name, v);
    },
    uniform1fv(loc: { name: string } | null, v: Float32Array | number[]) {
      if (loc) uniformUploads.set(loc.name, Array.from(v));
      record('uniform1fv', loc?.name, v);
    },
    uniform1i(loc: { name: string } | null, v: number) {
      if (loc) uniformUploads.set(loc.name, v);
      record('uniform1i', loc?.name, v);
    },
    uniform1iv(loc: { name: string } | null, v: Int32Array | number[]) {
      if (loc) uniformUploads.set(loc.name, Array.from(v));
      record('uniform1iv', loc?.name, v);
    },
    uniform2f(loc: { name: string } | null, x: number, y: number) {
      if (loc) uniformUploads.set(loc.name, [x, y]);
      record('uniform2f', loc?.name, x, y);
    },
    uniform2fv(loc: { name: string } | null, v: Float32Array | number[]) {
      if (loc) uniformUploads.set(loc.name, Array.from(v));
      record('uniform2fv', loc?.name, v);
    },
    uniform3f(loc: { name: string } | null, x: number, y: number, z: number) {
      if (loc) uniformUploads.set(loc.name, [x, y, z]);
      record('uniform3f', loc?.name, x, y, z);
    },
    uniform3fv(loc: { name: string } | null, v: Float32Array | number[]) {
      if (loc) uniformUploads.set(loc.name, Array.from(v));
      record('uniform3fv', loc?.name, v);
    },
    uniform4f(loc: { name: string } | null, x: number, y: number, z: number, w: number) {
      if (loc) uniformUploads.set(loc.name, [x, y, z, w]);
      record('uniform4f', loc?.name, x, y, z, w);
    },
    uniform4fv(loc: { name: string } | null, v: Float32Array | number[]) {
      if (loc) uniformUploads.set(loc.name, Array.from(v));
      record('uniform4fv', loc?.name, v);
    },
    uniformMatrix2fv(loc: { name: string } | null, _t: boolean, v: Float32Array) {
      if (loc) uniformUploads.set(loc.name, Array.from(v));
      record('uniformMatrix2fv', loc?.name);
    },
    uniformMatrix3fv(loc: { name: string } | null, _t: boolean, v: Float32Array) {
      if (loc) uniformUploads.set(loc.name, Array.from(v));
      record('uniformMatrix3fv', loc?.name);
    },
    uniformMatrix4fv(loc: { name: string } | null, _t: boolean, v: Float32Array) {
      if (loc) uniformUploads.set(loc.name, Array.from(v));
      record('uniformMatrix4fv', loc?.name);
    },
  };

  const canvas = {
    width: 640,
    height: 480,
    style: { width: '', height: '' },
    getContext: () => gl,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  return {
    gl: gl as unknown as WebGL2RenderingContext,
    canvas: canvas as unknown as HTMLCanvasElement,
    calls,
    compiledPrograms,
    uniformUploads,
    getState: () => ({ currentProgram, currentVao, currentArrayBuffer, rasterizerDiscard }),
  };
}

// ============================================================================
// PHASE 1: WebGL2 Materials, Lights, Shadows, Textures, Interleaved, Skinning,
//          Clipping, Wireframe drawRange, EffectComposer, State, Scaler/Culler
// ============================================================================

test('Phase 1.1: MeshPhong, MeshStandard, MeshPhysical & Sprite compile distinct shaders and upload uniforms', () => {
  const mock = createRichMockWebGL2();
  const renderer = new WebGLRenderer({ canvas: mock.canvas, context: mock.gl });
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 4 / 3, 0.1, 100);
  camera.position.set(0, 2, 8);
  camera.lookAt(0, 0, 0);

  const dirLight = new DirectionalLight(0xffffff, 1.5);
  dirLight.position.set(5, 10, 5);
  scene.add(dirLight);

  const boxGeo = new BoxGeometry(1, 1, 1);

  const phongMat = new MeshPhongMaterial({ color: 0xff4444, specular: 0x88ccff, shininess: 64 });
  const stdMat = new MeshStandardMaterial({ color: 0x44ff44, roughness: 0.35, metalness: 0.8 });
  const physMat = new MeshPhysicalMaterial({
    color: 0x4488ff,
    roughness: 0.2,
    metalness: 0.1,
    clearcoat: 0.9,
    clearcoatRoughness: 0.15,
    sheen: 0.5,
    transmission: 0.4,
  });

  const phongMesh = new Mesh(boxGeo, phongMat);
  phongMesh.position.set(-2, 0, 0);
  const stdMesh = new Mesh(boxGeo, stdMat);
  stdMesh.position.set(0, 0, 0);
  const physMesh = new Mesh(boxGeo, physMat);
  physMesh.position.set(2, 0, 0);

  const spriteMat = new SpriteMaterial({ color: 0xffff00, rotation: 0.5 });
  const sprite = new Sprite(spriteMat);
  sprite.center.set(0.25, 0.75);
  sprite.position.set(0, 2, 0);

  scene.add(phongMesh, stdMesh, physMesh, sprite);

  renderer.render(scene, camera);

  // All 4 distinct material classes must compile 4 distinct GLSL programs
  assert.equal(mock.compiledPrograms.length, 4);

  const sources = mock.compiledPrograms.map((p) => p.fragmentSource);
  assert.ok(sources.some((s) => s.includes('uniform float shininess') && s.includes('uniform vec3 specular')));
  assert.ok(sources.some((s) => s.includes('D_GGX') && s.includes('uniform float metalness')));
  assert.ok(sources.some((s) => s.includes('uniform float clearcoat') && s.includes('uniform float sheen')));
  assert.ok(mock.compiledPrograms.some((p) => p.vertexSource.includes('uniform vec2 center') && p.vertexSource.includes('uniform float rotation')));

  // Verify material uniforms were uploaded
  assert.equal(mock.uniformUploads.get('shininess'), 64);
  assert.ok(Math.abs((mock.uniformUploads.get('metalness') as number) - 0.1) < 1e-5 || Math.abs((mock.uniformUploads.get('metalness') as number) - 0.8) < 1e-5);
  assert.ok(Math.abs((mock.uniformUploads.get('clearcoat') as number) - 0.9) < 1e-5);
  assert.ok(Math.abs((mock.uniformUploads.get('sheen') as number) - 0.5) < 1e-5);
  assert.ok(Math.abs((mock.uniformUploads.get('transmission') as number) - 0.4) < 1e-5);
  assert.deepEqual(mock.uniformUploads.get('center'), [0.25, 0.75]);
  assert.ok(Math.abs((mock.uniformUploads.get('rotation') as number) - 0.5) < 1e-5);
});

test('Phase 1.2: SpotLight & PointLight (distance=0 decay) compile into GLSL and upload uniforms', () => {
  const mock = createRichMockWebGL2();
  const renderer = new WebGLRenderer({ canvas: mock.canvas, context: mock.gl });
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);

  const spot = new SpotLight(0xffaa33, 2.0, 40, Math.PI / 4, 0.3, 2);
  spot.position.set(0, 5, 5);
  spot.target.position.set(0, 0, 0);
  scene.add(spot, spot.target);

  const point = new PointLight(0x33aaff, 1.5, 0, 2); // distance === 0 -> inverse-power decay
  point.position.set(-3, 2, 2);
  scene.add(point);

  const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: 0xffffff }));
  scene.add(mesh);

  renderer.render(scene, camera);

  assert.equal(mock.compiledPrograms.length, 1);
  const fs = mock.compiledPrograms[0].fragmentSource;
  assert.ok(fs.includes('uniform SpotLight spotLights[1]'));
  assert.ok(fs.includes('uniform PointLight pointLights[1]'));
  // Ensure inverse-power decay runs even when pointLights[i].distance == 0.0
  assert.ok(fs.includes('1.0 / (pow(dist, pointLights[i].decay) + 1.0)'));

  assert.ok(mock.uniformUploads.has('spotLights[0].coneCos'));
  assert.ok(mock.uniformUploads.has('spotLights[0].penumbraCos'));
  assert.ok(Math.abs((mock.uniformUploads.get('spotLights[0].coneCos') as number) - Math.cos(Math.PI / 4)) < 1e-4);
  assert.equal(mock.uniformUploads.get('pointLights[0].distance'), 0);
  assert.equal(mock.uniformUploads.get('pointLights[0].decay'), 2);
});

test('Phase 1.3: DirectionalLight shadow mapping allocates DepthTexture RT, renders depth pass, and binds shadow uniforms', () => {
  const mock = createRichMockWebGL2();
  const renderer = new WebGLRenderer({ canvas: mock.canvas, context: mock.gl });
  renderer.shadowMap.enabled = true;

  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(0, 4, 10);
  camera.lookAt(0, 0, 0);

  const sun = new DirectionalLight(0xffffff, 2);
  sun.position.set(5, 12, 6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(512, 512);
  scene.add(sun);

  const caster = new Mesh(new BoxGeometry(1, 1, 1), new MeshLambertMaterial({ color: 0xdddddd }));
  caster.castShadow = true;
  caster.receiveShadow = true;
  scene.add(caster);

  renderer.render(scene, camera);

  assert.ok(sun.shadow.map !== null, 'DirectionalLight shadow.map must be allocated');
  // Depth-only pass disables color writes (`colorMask(false, false, false, false)`)
  const colorMaskOff = mock.calls.some(
    (c) => c.fn === 'colorMask' && c.args[0] === false && c.args[1] === false && c.args[2] === false && c.args[3] === false
  );
  assert.ok(colorMaskOff, 'Shadow depth pass must disable colorMask');

  // Main mesh shader must compile USE_SHADOWMAP & directionalLightShadows[1]
  const mainProg = mock.compiledPrograms.find((p) => p.fragmentSource.includes('USE_SHADOWMAP'));
  assert.ok(mainProg, 'Main material must compile USE_SHADOWMAP');
  assert.ok(mainProg!.fragmentSource.includes('uniform DirectionalLightShadow directionalLightShadows[1]'));
  assert.ok(mock.uniformUploads.has('directionalShadowMatrix[0]'));
  assert.ok(mock.uniformUploads.has('directionalShadowMap[0]'));
});

test('Phase 1.4: WebGLRenderTarget resize reallocates DepthTexture & Texture anisotropy/sRGB/uvTransform upload', () => {
  const mock = createRichMockWebGL2();
  const renderer = new WebGLRenderer({ canvas: mock.canvas, context: mock.gl });
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(0, 0, 5);

  // DepthTexture render target resize
  const depthTex = new DepthTexture(128, 128, UnsignedIntType);
  const rt = new WebGLRenderTarget(128, 128, { depthTexture: depthTex });
  renderer.setRenderTarget(rt);
  rt.setSize(256, 512);
  renderer.setRenderTarget(rt);

  const resizedDepthUpload = mock.calls.some(
    (c) => c.fn === 'texImage2D' && c.args[3] === 256 && c.args[4] === 512 && c.args[6] === mock.gl.DEPTH_COMPONENT
  );
  assert.ok(resizedDepthUpload, 'DepthTexture must be reallocated on WebGLRenderTarget resize');

  // Texture with anisotropy, sRGB colorSpace, and uvTransform
  renderer.setRenderTarget(null);
  const dataTex = new DataTexture(new Uint8Array(4 * 4 * 4).fill(200), 4, 4);
  dataTex.anisotropy = 8;
  dataTex.colorSpace = SRGBColorSpace;
  dataTex.repeat.set(2, 3);
  dataTex.offset.set(0.25, 0.5);
  dataTex.updateMatrix();

  const mat = new MeshBasicMaterial({ map: dataTex });
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), mat);
  scene.add(mesh);

  renderer.render(scene, camera);

  // Check anisotropy call
  const anisoCall = mock.calls.find((c) => c.fn === 'texParameterf' && c.args[1] === 0x84fe);
  assert.ok(anisoCall, 'EXT_texture_filter_anisotropic texParameterf must be invoked');
  assert.equal(anisoCall!.args[2], 8);

  // Check SRGB8_ALPHA8 internal format
  const srgbUpload = mock.calls.some((c) => c.fn === 'texImage2D' && c.args[2] === mock.gl.SRGB8_ALPHA8);
  assert.ok(srgbUpload, 'SRGBColorSpace texture must upload with SRGB8_ALPHA8');

  // Check uvTransform uniform uploaded
  assert.ok(mock.uniformUploads.has('uvTransform'), 'uvTransform matrix must be uploaded');
});

test('Phase 1.5: InterleavedBufferAttribute shares one VBO with correct byte stride and offset', () => {
  const mock = createRichMockWebGL2();
  const renderer = new WebGLRenderer({ canvas: mock.canvas, context: mock.gl });
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(0, 0, 5);

  // 3 vertices, stride = 6 floats (3 position + 3 normal = 24 bytes)
  const interleavedData = new Float32Array([
    0, 0, 0, 0, 0, 1,
    1, 0, 0, 0, 0, 1,
    0, 1, 0, 0, 0, 1,
  ]);
  const interleaved = new InterleavedBuffer(interleavedData, 6);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new InterleavedBufferAttribute(interleaved, 3, 0) as unknown as BufferAttribute);
  geo.setAttribute('normal', new InterleavedBufferAttribute(interleaved, 3, 3) as unknown as BufferAttribute);

  const mesh = new Mesh(geo, new MeshLambertMaterial({ color: 0xffffff }));
  scene.add(mesh);

  renderer.render(scene, camera);

  const createBufCount = mock.calls.filter((c) => c.fn === 'createBuffer').length;
  assert.equal(createBufCount, 1, 'Interleaved position + normal must share a single GPU buffer');

  const attribPointers = mock.calls.filter((c) => c.fn === 'vertexAttribPointer');
  const posPtr = attribPointers.find((c) => c.args[4] === 24 && c.args[5] === 0);
  const normPtr = attribPointers.find((c) => c.args[4] === 24 && c.args[5] === 12);
  assert.ok(posPtr, 'Position attribute must use stride=24, offset=0');
  assert.ok(normPtr, 'Normal attribute must use stride=24, offset=12');
});

test('Phase 1.6: SkinnedMesh, local clipping planes, wireframe drawRange, EffectComposer masking & linear RT, WebGLState.reset, scaler & culler', () => {
  const mock = createRichMockWebGL2();
  const renderer = new WebGLRenderer({ canvas: mock.canvas, context: mock.gl });
  renderer.localClippingEnabled = true;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.outputColorSpace = SRGBColorSpace;

  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);

  // SkinnedMesh + local clipping plane
  const bone0 = new Bone();
  bone0.position.set(0, 1, 0);
  const bone1 = new Bone();
  bone1.position.set(0, 2, 0);
  bone0.add(bone1);
  bone0.updateMatrixWorld(true);
  const skeleton = new Skeleton([bone0, bone1]);

  const skinnedGeo = new BoxGeometry(1, 1, 1);
  const vCount = skinnedGeo.getAttribute('position')!.count;
  const skinIndices = new Float32Array(vCount * 4);
  const skinWeights = new Float32Array(vCount * 4);
  for (let i = 0; i < vCount; i++) {
    skinIndices[i * 4] = 0;
    skinWeights[i * 4] = 1;
  }
  skinnedGeo.setAttribute('skinIndex', new Float32BufferAttribute(skinIndices, 4));
  skinnedGeo.setAttribute('skinWeight', new Float32BufferAttribute(skinWeights, 4));

  const clipMat = new MeshLambertMaterial({ color: 0x00ffaa });
  clipMat.clippingPlanes = [new Plane(new Vector3(0, 1, 0), 0)];
  const skinned = new SkinnedMesh(skinnedGeo, clipMat);
  skinned.add(bone0);
  skinned.bind(skeleton);
  scene.add(skinned);

  // Wireframe mesh with restricted drawRange (only 2 triangles = 6 indices -> 12 wireframe indices)
  const wireGeo = new BoxGeometry(1, 1, 1);
  wireGeo.setDrawRange(0, 6);
  const wireMat = new MeshBasicMaterial({ color: 0xffffff, wireframe: true });
  const wireMesh = new Mesh(wireGeo, wireMat);
  wireMesh.position.set(2, 0, 0);
  scene.add(wireMesh);

  // Attach DynamicResolutionScaler & HorizonOcclusionCuller
  const scaler = new DynamicResolutionScaler({ targetFrameMs: 16.6, minScale: 0.5, maxScale: 1.0 });
  const culler = new HorizonOcclusionCuller({ numBins: 64, minCullDistance: 16 });
  renderer.resolutionScaler = scaler;
  renderer.horizonCuller = culler;

  renderer.render(scene, camera);

  // Skinned + clipping GLSL compiled & uniforms uploaded
  const skinProg = mock.compiledPrograms.find((p) => p.vertexSource.includes('USE_SKINNING'));
  assert.ok(skinProg, 'SkinnedMesh must compile USE_SKINNING');
  assert.ok(skinProg!.fragmentSource.includes('uniform vec4 clippingPlanes[1]'), 'Local clipping planes must compile into fragment shader');
  assert.ok(mock.uniformUploads.has('boneMatrices[0]') || mock.uniformUploads.has('boneMatrices'));
  assert.ok(mock.uniformUploads.has('clippingPlanes[0]') || mock.uniformUploads.has('clippingPlanes'));

  // Wireframe drawElements must draw exactly 12 indices (2 triangles * 6 line endpoints), not 72
  const wireDraw = mock.calls.find((c) => c.fn === 'drawElements' && c.args[0] === mock.gl.LINES);
  assert.ok(wireDraw, 'Wireframe mesh must draw with gl.LINES');
  assert.equal(wireDraw!.args[1], 12, 'Wireframe drawElements must respect geometry.drawRange');

  // EffectComposer offscreen linear render target should NOT apply tone-mapping/sRGB on scene pass
  mock.compiledPrograms.length = 0;
  const composer = new EffectComposer(renderer);
  const renderPass = new RenderPass(scene, camera);
  let sawMaskActive = false;
  class MockMaskPass extends Pass {
    isMaskPass = true;
    render() {}
  }
  class MockCheckPass extends Pass {
    render(_r: WebGLRenderer, _w: WebGLRenderTarget, _rd: WebGLRenderTarget, _dt: number, maskActive: boolean) {
      sawMaskActive = maskActive;
    }
  }
  class MockClearMaskPass extends Pass {
    isClearMaskPass = true;
    render() {}
  }
  composer.addPass(renderPass);
  composer.addPass(new MockMaskPass());
  composer.addPass(new MockCheckPass());
  composer.addPass(new MockClearMaskPass());
  composer.addPass(new OutputPass());
  composer.render(0.016);

  assert.equal(sawMaskActive, true, 'EffectComposer must propagate maskActive=true after isMaskPass');
  // Scene shader rendered to linear RT must not have TONE_MAPPING_ACES enabled
  const offscreenSceneProgs = mock.compiledPrograms.filter((p) => p.vertexSource.includes('USE_SKINNING'));
  assert.ok(
    offscreenSceneProgs.length > 0 && !offscreenSceneProgs[0].fragmentSource.includes('TONE_MAPPING_ACES'),
    'Offscreen linear RenderTarget pass must skip tone-mapping so OutputPass does not double-apply it'
  );

  // WebGLState.reset() must clear cached clearColor
  renderer.setClearColor(0x000000, 0);
  renderer.resetGLState();
  const clearCountBefore = mock.calls.filter((c) => c.fn === 'clearColor').length;
  renderer.setClearColor(0x000000, 0);
  const clearCountAfter = mock.calls.filter((c) => c.fn === 'clearColor').length;
  assert.equal(clearCountAfter, clearCountBefore + 1, 'WebGLState.reset() must force clearColor to re-issue');
});

// ============================================================================
// PHASE 2: WebGPU Fixes
// ============================================================================

function createDetailedMockWebGPUDevice() {
  const buffers: Array<{ size: number; usage: number; label?: string; destroyed: boolean }> = [];
  const pipelines: Array<{ label: string; desc: unknown }> = [];
  const drawIndexedArgs: Array<[number, number, number, number, number]> = [];
  const drawArgs: Array<[number, number, number, number]> = [];
  const dispatchedWorkgroups: Array<[number, number, number]> = [];

  const device: GPUDeviceLike = {
    queue: {
      writeBuffer() {},
      submit() {},
    },
    createBuffer(desc) {
      const rec = { size: desc.size, usage: desc.usage, label: desc.label, destroyed: false };
      buffers.push(rec);
      const buf: GPUBufferLike = {
        size: desc.size,
        destroy() {
          rec.destroyed = true;
        },
        async mapAsync() {},
        getMappedRange(_offset = 0, size = desc.size) {
          return new ArrayBuffer(size);
        },
        unmap() {},
      };
      return buf;
    },
    createShaderModule(desc) {
      return { label: desc.label };
    },
    createComputePipeline() {
      return { getBindGroupLayout: () => ({}) };
    },
    createRenderPipeline(desc: unknown) {
      const label = (desc as { label?: string })?.label ?? 'unnamed';
      pipelines.push({ label, desc });
      return { getBindGroupLayout: () => ({}) };
    },
    createBindGroup() {
      return {};
    },
    createTexture() {
      return { createView: () => ({}), destroy() {} };
    },
    createCommandEncoder() {
      return {
        beginComputePass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups(x: number, y = 1, z = 1) {
              dispatchedWorkgroups.push([x, y, z]);
            },
            end() {},
          };
        },
        beginRenderPass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            setVertexBuffer() {},
            setIndexBuffer() {},
            drawIndexed(indexCount: number, instanceCount = 1, firstIndex = 0, baseVertex = 0, firstInstance = 0) {
              drawIndexedArgs.push([indexCount, instanceCount, firstIndex, baseVertex, firstInstance]);
            },
            draw(vertexCount: number, instanceCount = 1, firstVertex = 0, firstInstance = 0) {
              drawArgs.push([vertexCount, instanceCount, firstVertex, firstInstance]);
            },
            end() {},
          };
        },
        copyBufferToBuffer() {},
        finish() {
          return {};
        },
      };
    },
  };

  const context = {
    configure() {},
    getCurrentTexture: () => ({ createView: () => ({}) }),
    unconfigure() {},
  };

  return { device, context, buffers, pipelines, drawIndexedArgs, drawArgs, dispatchedWorkgroups };
}

test('Phase 2: WebGPU raymarch indexing, [0,1] Z projection, instancing, drawRange, version re-upload, pipelines & GPU culling', async () => {
  // 1. VOXEL_RAYMARCH_WGSL indexing matches VoxelWorld X-Y-Z layout
  assert.ok(
    VOXEL_RAYMARCH_WGSL.includes('p.x + dims.x * (p.y + dims.y * p.z)'),
    'VOXEL_RAYMARCH_WGSL must use X-Y-Z layout matching VoxelWorld'
  );

  const mock = createDetailedMockWebGPUDevice();
  const renderer = new WebGPURenderer({ device: mock.device, context: mock.context, format: 'bgra8unorm' });
  await renderer.init();

  const scene = new Scene();
  scene.fog = new FogExp2(0x112233, 0.02);
  scene.add(new AmbientLight(0x222222, 1));
  scene.add(new HemisphereLight(0x88bbff, 0x443322, 0.8));
  const dir = new DirectionalLight(0xffffff, 1.2);
  dir.position.set(10, 20, 10);
  scene.add(dir);
  const pt = new PointLight(0xff6600, 2, 20);
  pt.position.set(0, 2, 0);
  scene.add(pt);
  const sp = new SpotLight(0x00ff88, 1.5, 30, Math.PI / 5, 0.2);
  sp.position.set(3, 5, 3);
  scene.add(sp);

  const camera = new PerspectiveCamera(60, 1.5, 1, 100);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  // InstancedMesh with 5 instances & restricted drawRange
  const geo = new BoxGeometry(1, 1, 1);
  geo.setDrawRange(6, 12); // start=6, count=12
  const mat = new MeshBasicMaterial({ color: 0x00aaff, side: DoubleSide, transparent: true, opacity: 0.7 });
  const instanced = new InstancedMesh(geo, mat, 5);
  const m = new Matrix4();
  for (let i = 0; i < 5; i++) {
    m.makeTranslation(i * 0.5, 0, 0);
    instanced.setMatrixAt(i, m);
    instanced.setColorAt(i, new Color(0xff0000 + i * 32));
  }
  scene.add(instanced);

  // LineSegments & Points to test topology pipeline variants
  const lineGeo = new BufferGeometry();
  lineGeo.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 1, 0], 3));
  scene.add(new LineSegments(lineGeo, new LineBasicMaterial({ color: 0xffffff })));

  const ptsGeo = new BufferGeometry();
  ptsGeo.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 0, 0], 3));
  scene.add(new Points(ptsGeo, new PointsMaterial({ color: 0xff00ff })));

  renderer.render(scene, camera);

  // 2. Verify WebGL [-1,1] -> WebGPU [0,1] Z clip conversion
  const vp = renderer.getLastViewProjectionMatrix();
  const nearPt = new Vector3(0, 0, 10 - 1).applyMatrix4(vp); // z = near plane (1 unit in front of camera at z=10)
  const farPt = new Vector3(0, 0, 10 - 100).applyMatrix4(vp); // z = far plane (100 units in front)
  assert.ok(Math.abs(nearPt.z - 0) < 1e-4, `Near plane should map to Z=0 in WebGPU, got ${nearPt.z}`);
  assert.ok(Math.abs(farPt.z - 1) < 1e-4, `Far plane should map to Z=1 in WebGPU, got ${farPt.z}`);

  // 3. Verify InstancedMesh drawIndexed received drawRange (12, firstIndex=6) and instanceCount=5
  assert.equal(mock.drawIndexedArgs.length, 1);
  assert.deepEqual(mock.drawIndexedArgs[0], [12, 5, 6, 0, 0]);

  // 4. Verify line-list, point-list, and transparent double-sided pipelines were created
  const labels = mock.pipelines.map((p) => p.label);
  assert.ok(labels.some((l) => l.includes('triangle-list:none:1:')));
  assert.ok(labels.some((l) => l.includes('line-list')));
  assert.ok(labels.some((l) => l.includes('point-list')));

  // 5. Verify normal attribute version bump re-uploads without leaking buffer count
  const buffersBefore = renderer.info.memory.buffers;
  const normalAttr = geo.getAttribute('normal')!;
  normalAttr.needsUpdate = true;
  renderer.render(scene, camera);
  assert.equal(renderer.info.memory.buffers, buffersBefore, 'Re-uploading updated normal buffer must not leak memory.buffers');

  // 6. Verify GPU compute frustum culling wiring
  const chunkBounds = new Float32Array([
    0, 0, 0, 4,
    0, 0, 500, 4,
  ]);
  const indirectBuf = renderer.cullChunksGPU(chunkBounds, camera, 120);
  assert.ok(indirectBuf !== null, 'cullChunksGPU must return indirect args buffer');
  assert.equal(mock.dispatchedWorkgroups.length, 1);

  renderer.dispose();
  assert.equal(renderer.info.memory.buffers, 0, 'dispose() must zero memory.buffers');
  assert.ok(mock.buffers.every((b) => b.destroyed), 'dispose() must destroy all allocated GPUBuffers');
});

// ============================================================================
// PHASE 3: GPUChunkCuller State Restore, ChunkBatchRenderer 4x4 & Cullers,
//          VoxelWorld surfaceOnly + Debris Physics + Body Root Sync
// ============================================================================

test('Phase 3.1: GPUChunkCuller saves & restores GL state and invokes renderer.resetGLState()', () => {
  const mock = createRichMockWebGL2();
  const renderer = new WebGLRenderer({ canvas: mock.canvas, context: mock.gl });

  // Establish prior GL state
  const prevProgram = mock.gl.createProgram()!;
  const prevVao = mock.gl.createVertexArray()!;
  const prevBuf = mock.gl.createBuffer()!;
  mock.gl.useProgram(prevProgram);
  mock.gl.bindVertexArray(prevVao);
  mock.gl.bindBuffer(mock.gl.ARRAY_BUFFER, prevBuf);

  let resetCalled = 0;
  const origReset = renderer.resetGLState.bind(renderer);
  renderer.resetGLState = () => {
    resetCalled++;
    origReset();
  };

  const culler = new GPUChunkCuller(mock.gl, 16, renderer);
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  const spheres = [
    new Sphere(new Vector3(0, 0, 0), 2),
    new Sphere(new Vector3(0, 0, 500), 2),
  ];

  // 1. Without renderer reset, raw WebGL2 bindings must be restored cleanly
  const outRaw = culler.cullSpheres(spheres, camera, null);
  assert.equal(outRaw.length, 2);
  const stateAfterRaw = mock.getState();
  assert.equal(stateAfterRaw.currentProgram, prevProgram, 'CURRENT_PROGRAM must be restored');
  assert.equal(stateAfterRaw.currentVao, prevVao, 'VERTEX_ARRAY_BINDING must be restored');
  assert.equal(stateAfterRaw.currentArrayBuffer, prevBuf, 'ARRAY_BUFFER_BINDING must be restored');
  assert.equal(stateAfterRaw.rasterizerDiscard, false, 'RASTERIZER_DISCARD must be disabled/restored');

  // 2. With renderer attached, renderer.resetGLState() is invoked to sync renderer caches
  const out = culler.cullSpheres(spheres, camera);
  assert.equal(out.length, 2);
  assert.equal(resetCalled, 1, 'renderer.resetGLState() must be invoked');

  culler.dispose();
});

test('Phase 3.2: ChunkBatchRenderer transforms rotated/scaled chunk vertices & normals and wires horizonCuller', () => {
  const batcher = new ChunkBatchRenderer();

  const chunkGeo = new BufferGeometry();
  chunkGeo.setAttribute('position', new Float32BufferAttribute([1, 0, 0, 1, 1, 0, 1, 0, 1], 3));
  chunkGeo.setAttribute('normal', new Float32BufferAttribute([1, 0, 0, 1, 0, 0, 1, 0, 0], 3));
  chunkGeo.setIndex([0, 1, 2]);
  chunkGeo.computeBoundingSphere();

  const chunkMesh = new Mesh(chunkGeo, new MeshBasicMaterial());
  // Rotate +90° around Y: (1, 0, 0) -> (0, 0, -1), scale 2x on X, translate (10, 0, 0)
  chunkMesh.position.set(10, 0, 0);
  chunkMesh.rotation.y = Math.PI / 2;
  chunkMesh.scale.set(2, 1, 1);
  chunkMesh.updateMatrixWorld(true);

  batcher.addChunk({
    geometry: chunkGeo,
    position: chunkMesh.position,
    matrixWorld: chunkMesh.matrixWorld,
    boundingSphere: chunkGeo.boundingSphere,
  });

  const camera = new PerspectiveCamera(60, 1, 0.1, 200);
  camera.position.set(10, 0, 20);
  camera.lookAt(10, 0, 0);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  const horizonCuller = new HorizonOcclusionCuller({ numBins: 64, minCullDistance: 5 });
  batcher.horizonCuller = horizonCuller;

  batcher.update(null, camera);
  assert.equal(batcher.visibleChunks.length, 1);

  const merged = batcher.mergedGeometry;
  const pos = merged.getAttribute('position')!;
  const norm = merged.getAttribute('normal')!;

  // Vertex 0: local (1,0,0) * scale(2,1,1) = (2,0,0), rotY(+90°) -> (0,0,-2), + (10,0,0) = (10, 0, -2)
  assert.ok(Math.abs(pos.getX(0) - 10) < 1e-4);
  assert.ok(Math.abs(pos.getY(0) - 0) < 1e-4);
  assert.ok(Math.abs(pos.getZ(0) - -2) < 1e-4);

  // Normal (1,0,0) rotated +90° around Y -> (0, 0, -1) unit length
  assert.ok(Math.abs(norm.getX(0) - 0) < 1e-4);
  assert.ok(Math.abs(norm.getY(0) - 0) < 1e-4);
  assert.ok(Math.abs(norm.getZ(0) - -1) < 1e-4);
});

test('Phase 3.3: VoxelWorld supports surfaceOnly voxel get/set/damage, debris physics integration, and bodyRootGroup sync', () => {
  const world = new VoxelWorld({
    chunkX: 8,
    chunkY: 16,
    chunkZ: 8,
    maxChunks: 8,
    maxDebris: 16,
    maxBodies: 4,
  });

  // 1. surfaceOnly chunk voxel operations (3-voxel deep surface window around height=10 -> y in [8, 9, 10])
  const heights = new Uint16Array(8 * 8).fill(10);
  const slot = world.acquireChunkSlot(1, 0, 0, 0, {
    surfaceOnly: true,
    surfaceChunkY: 3,
    surfaceHeightMap: heights,
  });

  world.setVoxel(3, 8, 3, 1);
  world.setVoxel(3, 9, 3, 1);
  world.setVoxel(3, 10, 3, 2);

  assert.equal(world.getVoxel(3, 10, 3), 2);
  assert.equal(world.getVoxel(3, 9, 3), 1);
  assert.equal(world.getVoxel(3, 12, 3), 0);

  // Set voxel above current surface (y=11) expands surface window upward while preserving y=10
  world.setVoxel(3, 11, 3, 4);
  assert.equal(world.getVoxel(3, 11, 3), 4);
  assert.equal(world.getVoxel(3, 10, 3), 2);
  assert.equal(world.chunkSurfaceHeightMap[slot][3 + 3 * 8], 11);

  // Damage voxel on surfaceOnly chunk destroys it (remaining health drops to 0)
  const remainingHealth = world.damageVoxel(3, 11, 3, 255);
  assert.equal(remainingHealth, 0);
  assert.equal(world.getVoxel(3, 11, 3), 0);

  // 2. Debris physics integration via step()
  const dSlot = world.spawnDebris(0, 5, 0, 2, 0, 0, 0xffffff, 0.2, 0.25);
  const startY = world.debrisPositions[dSlot * 3 + 1];
  const startX = world.debrisPositions[dSlot * 3];

  // Step 0.1s -> should fall under gravity and move along +X
  world.step(0.1);
  assert.ok(world.debrisPositions[dSlot * 3 + 1] < startY, 'Debris must fall under gravity');
  assert.ok(world.debrisPositions[dSlot * 3] > startX, 'Debris must integrate velocity');

  // Step past lifetime (0.25s) across multiple capped frames -> should auto-release
  for (let i = 0; i < 6; i++) {
    world.step(0.05);
  }
  assert.equal(world.debrisActive[dSlot], 0, 'Expired debris must auto-release');

  // 3. Body rootGroup synchronization via step()
  const bodyGroup = new Group();
  const bSlot = world.acquireBodySlot(42);
  world.bodyRootGroups[bSlot] = bodyGroup;
  world.setBodyPosition(bSlot, 12, 4, -7);
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
  world.setBodyQuaternion(bSlot, q.x, q.y, q.z, q.w);

  world.step(1 / 60);
  assert.equal(bodyGroup.position.x, 12);
  assert.equal(bodyGroup.position.y, 4);
  assert.equal(bodyGroup.position.z, -7);
  assert.ok(Math.abs(bodyGroup.quaternion.y - q.y) < 1e-5);
});

// ============================================================================
// PHASE 4: Raycasting for Line, LineSegments, LineLoop, Points, Sprite, InstancedMesh
// ============================================================================

test('Phase 4: Raycaster hits Line, LineSegments, LineLoop, Points, Sprite & InstancedMesh accurately', () => {
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  const raycaster = new Raycaster();
  raycaster.camera = camera;
  raycaster.params.Line.threshold = 0.25;
  raycaster.params.Points.threshold = 0.25;

  // 1. Line (continuous strip) & drawRange
  const lineGeo = new BufferGeometry();
  lineGeo.setAttribute('position', new Float32BufferAttribute([-2, 0, 0, 2, 0, 0, 2, 5, 0], 3));
  const line = new Line(lineGeo, new LineBasicMaterial());
  line.updateMatrixWorld(true);

  raycaster.set(new Vector3(0, 0.1, 5), new Vector3(0, 0, -1));
  const lineHits = raycaster.intersectObject(line, false);
  assert.equal(lineHits.length, 1);
  assert.equal(lineHits[0].object, line);

  // Miss outside threshold
  raycaster.set(new Vector3(0, 1.0, 5), new Vector3(0, 0, -1));
  assert.equal(raycaster.intersectObject(line, false).length, 0);

  // 2. LineSegments (disjoint pairs: [0..1] and [2..3], gap between vertex 1 and 2 must NOT hit)
  const segGeo = new BufferGeometry();
  segGeo.setAttribute('position', new Float32BufferAttribute([-3, 0, 0, -1, 0, 0, 1, 0, 0, 3, 0, 0], 3));
  const segs = new LineSegments(segGeo, new LineBasicMaterial());
  segs.updateMatrixWorld(true);

  raycaster.set(new Vector3(0, 0, 5), new Vector3(0, 0, -1));
  assert.equal(raycaster.intersectObject(segs, false).length, 0, 'Gap between disjoint LineSegments must not hit');
  raycaster.set(new Vector3(2, 0, 5), new Vector3(0, 0, -1));
  assert.equal(raycaster.intersectObject(segs, false).length, 1);

  // 3. LineLoop (closing segment from last vertex back to vertex 0)
  const loopGeo = new BufferGeometry();
  loopGeo.setAttribute('position', new Float32BufferAttribute([-2, 0, 0, 0, 2, 0, 2, 0, 0], 3));
  const loop = new LineLoop(loopGeo, new LineBasicMaterial());
  loop.updateMatrixWorld(true);

  raycaster.set(new Vector3(0, 0, 5), new Vector3(0, 0, -1)); // hits closing edge (2,0,0)->(-2,0,0)
  assert.equal(raycaster.intersectObject(loop, false).length, 1);

  // 4. Points
  const ptsGeo = new BufferGeometry();
  ptsGeo.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 5, 5, 0], 3));
  const pts = new Points(ptsGeo, new PointsMaterial());
  pts.updateMatrixWorld(true);

  raycaster.set(new Vector3(0.1, 0.1, 5), new Vector3(0, 0, -1));
  const ptHits = raycaster.intersectObject(pts, false);
  assert.equal(ptHits.length, 1);
  assert.equal(ptHits[0].index, 0);

  // 5. Sprite (camera-facing billboard with scale & center)
  const sprite = new Sprite(new SpriteMaterial());
  sprite.position.set(0, 0, 0);
  sprite.scale.set(2, 2, 1);
  sprite.updateMatrixWorld(true);

  raycaster.set(new Vector3(0.5, 0.5, 10), new Vector3(0, 0, -1));
  const spriteHits = raycaster.intersectObject(sprite, false);
  assert.equal(spriteHits.length, 1);
  assert.equal(spriteHits[0].object, sprite);

  raycaster.set(new Vector3(3.0, 0, 10), new Vector3(0, 0, -1));
  assert.equal(raycaster.intersectObject(sprite, false).length, 0);

  // 6. InstancedMesh (3 instances at x=-4, x=0, x=+4 -> ray at x=4 hits instanceId=2)
  const inst = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial(), 3);
  inst.setMatrixAt(0, new Matrix4().makeTranslation(-4, 0, 0));
  inst.setMatrixAt(1, new Matrix4().makeTranslation(0, 0, 0));
  inst.setMatrixAt(2, new Matrix4().makeTranslation(4, 0, 0));
  inst.updateMatrixWorld(true);

  raycaster.set(new Vector3(4, 0, 10), new Vector3(0, 0, -1));
  const instHits = raycaster.intersectObject(inst, false);
  assert.ok(instHits.length >= 1);
  assert.equal(instHits[0].object, inst);
  assert.equal(instHits[0].instanceId, 2);
});

// ============================================================================
// PHASE 5: LoaderCompat — Interpolants, AnimationMixer/Action, Skeleton,
//          SkeletonHelper, LoadingManager & FileLoader
// ============================================================================

test('Phase 5: AnimationMixer, Interpolants, Skeleton, SkeletonHelper & LoadingManager work end-to-end', async () => {
  // 1. Interpolants
  const lin = new LinearInterpolant(new Float32Array([0, 2]), new Float32Array([0, 10]), 1);
  assert.ok(Math.abs(lin.evaluate(1)[0] - 5) < 1e-5);
  assert.equal(lin.evaluate(-1)[0], 0);
  assert.equal(lin.evaluate(5)[0], 10);

  const disc = new DiscreteInterpolant(new Float32Array([0, 1, 2]), new Float32Array([10, 20, 30]), 1);
  assert.equal(disc.evaluate(0.9)[0], 10);
  assert.equal(disc.evaluate(1.5)[0], 20);

  const q0 = new Quaternion();
  const q1 = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
  const qInterp = new QuaternionLinearInterpolant(
    new Float32Array([0, 1]),
    new Float32Array([q0.x, q0.y, q0.z, q0.w, q1.x, q1.y, q1.z, q1.w]),
    4
  );
  const qMid = qInterp.evaluate(0.5);
  const expectedMid = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 4);
  assert.ok(Math.abs(qMid[1] - expectedMid.y) < 1e-4);
  assert.ok(Math.abs(qMid[3] - expectedMid.w) < 1e-4);

  // 2. AnimationMixer + AnimationAction (LoopRepeat, LoopOnce, LoopPingPong)
  const root = new Group();
  const arm = new Object3D();
  arm.name = 'Arm';
  root.add(arm);

  const posTrack = new VectorKeyframeTrack('Arm.position', [0, 1], [0, 0, 0, 10, 0, 0]);
  const rotTrack = new QuaternionKeyframeTrack(
    'Arm.quaternion',
    [0, 1],
    [q0.x, q0.y, q0.z, q0.w, q1.x, q1.y, q1.z, q1.w]
  );
  const clip = new AnimationClip('Wave', -1, [posTrack, rotTrack]);
  assert.equal(clip.duration, 1, 'AnimationClip should auto-compute duration');
  assert.equal(AnimationClip.findByName([clip], 'Wave'), clip);

  const mixer = new AnimationMixer(root);
  const action = mixer.clipAction(clip);
  action.setLoop(LoopPingPong, Infinity).play();

  mixer.update(0.5);
  assert.ok(Math.abs(arm.position.x - 5) < 1e-4);
  assert.ok(Math.abs(arm.quaternion.y - expectedMid.y) < 1e-4);

  // Ping-pong at t=1.25 -> mirrors back to 0.75 -> x=7.5
  mixer.update(0.75);
  assert.ok(Math.abs(arm.position.x - 7.5) < 1e-4);

  // LoopOnce clamps at end when clampWhenFinished=true
  action.reset().setLoop(LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  mixer.update(2.0);
  assert.ok(Math.abs(arm.position.x - 10) < 1e-4);
  assert.equal(action.isRunning(), false);

  // LoopRepeat wraps cleanly
  action.reset().setLoop(LoopRepeat, Infinity).play();
  mixer.update(1.25);
  assert.ok(Math.abs(arm.position.x - 2.5) < 1e-4);

  // 3. Skeleton.update() & SkeletonHelper
  const hip = new Bone();
  hip.position.set(0, 1, 0);
  const knee = new Bone();
  knee.position.set(0, 2, 0);
  hip.add(knee);
  hip.updateMatrixWorld(true);

  const skel = new Skeleton([hip, knee]);
  // Move knee by +5 on X after bind pose
  knee.position.x = 5;
  hip.updateMatrixWorld(true);
  skel.update();

  // boneMatrices[1] = knee.matrixWorld * boneInverses[1] -> translation (5, 0, 0)
  assert.ok(Math.abs(skel.boneMatrices[16 + 12] - 5) < 1e-4);
  assert.ok(Math.abs(skel.boneMatrices[16 + 13] - 0) < 1e-4);

  const helper = new SkeletonHelper(hip);
  assert.equal(helper.isLineSegments, true);
  assert.equal(helper.bones.length, 2);
  helper.updateMatrixWorld(true);
  const hPos = (helper.geometry as BufferGeometry).getAttribute('position')!;
  // Endpoints in world space (local vertex * helper.matrixWorld) connect knee (5,3,0) to hip (0,1,0)
  assert.equal(hPos.count, 2);
  const worldEnd0 = new Vector3().fromBufferAttribute(hPos, 0).applyMatrix4(helper.matrixWorld);
  const worldEnd1 = new Vector3().fromBufferAttribute(hPos, 1).applyMatrix4(helper.matrixWorld);
  assert.ok(Math.abs(worldEnd0.x - 5) < 1e-4 && Math.abs(worldEnd0.y - 3) < 1e-4);
  assert.ok(Math.abs(worldEnd1.x - 0) < 1e-4 && Math.abs(worldEnd1.y - 1) < 1e-4);

  // 4. LoadingManager + FileLoader headers/credentials/URL modifier
  const events: string[] = [];
  const manager = new LoadingManager(
    () => events.push('load'),
    (_url, loaded, total) => events.push(`progress:${loaded}/${total}`),
    (url) => events.push(`error:${url}`)
  );
  manager.onStart = (url) => events.push(`start:${url}`);
  manager.setURLModifier((u) => `https://cdn.example.test/${u}`);

  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedInit = init;
    return {
      ok: true,
      status: 200,
      text: async () => 'hello-voxl',
      arrayBuffer: async () => new ArrayBuffer(4),
      blob: async () => new Blob([]),
    } as unknown as Response;
  }) as typeof fetch;

  try {
    const loader = new FileLoader(manager);
    loader.setRequestHeader({ 'X-Test': 'voxl' });
    loader.setWithCredentials(true);
    const text = await loader.loadAsync('assets/level.txt');
    assert.equal(text, 'hello-voxl');
    assert.equal(capturedUrl, 'https://cdn.example.test/assets/level.txt');
    assert.equal((capturedInit?.headers as Record<string, string>)?.['X-Test'], 'voxl');
    assert.equal(capturedInit?.credentials, 'include');
    assert.deepEqual(events, [
      'start:https://cdn.example.test/assets/level.txt',
      'progress:1/1',
      'load',
    ]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

// ============================================================================
// PHASE 6: InGameHud Styles, Banner, Marker Color & Health Bar
// ============================================================================

test('Phase 6: InGameHud injects default styles, renders bannerMessage, marker.color & clamped healthRatio', () => {
  // Minimal mock DOM for Node test environment
  class MockElement {
    tagName: string;
    id = '';
    className = '';
    textContent: string | null = '';
    style: Record<string, string> = {};
    dataset: Record<string, string> = {};
    children: MockElement[] = [];
    parentNode: MockElement | null = null;
    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    appendChild(child: MockElement) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentNode) {
        const i = this.parentNode.children.indexOf(this);
        if (i >= 0) this.parentNode.children.splice(i, 1);
        this.parentNode = null;
      }
    }
    querySelectorAll(cls: string): MockElement[] {
      const target = cls.startsWith('.') ? cls.slice(1) : cls;
      const out: MockElement[] = [];
      const walk = (n: MockElement) => {
        if (n.className.split(/\s+/).includes(target)) out.push(n);
        for (const c of n.children) walk(c);
      };
      walk(this);
      return out;
    }
  }

  const head = new MockElement('head');
  const container = new MockElement('div');
  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    head,
    createElement: (tag: string) => new MockElement(tag),
    getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
  };

  try {
    const hud = new InGameHud();
    hud.mount(container as unknown as HTMLElement);

    // Default style tag injected into document.head
    const styleEl = head.children.find((c) => c.id === 'voxl-hud-styles');
    assert.ok(styleEl, 'InGameHud.mount() must inject default voxl-hud-styles');
    assert.ok((styleEl!.textContent ?? '').includes('.voxl-hud-banner'));

    // Banner rendering
    hud.setBanner('Boss Wave Incoming');
    const banners = container.querySelectorAll('.voxl-hud-banner');
    assert.equal(banners.length, 1);
    assert.equal(banners[0].textContent, 'Boss Wave Incoming');
    assert.equal(banners[0].style.display, 'block');

    hud.setBanner(null);
    assert.equal(banners[0].style.display, 'none');

    // Marker color & health bar width clamping
    const camera = new PerspectiveCamera(60, 1, 0.1, 100);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();

    hud.setMarker({
      id: 'boss',
      label: 'Golem',
      worldPosition: new Vector3(0, 0, 0),
      color: '#ff5500',
      healthRatio: 0.65,
    });
    hud.syncWithCamera(camera, 800, 600);

    const markerEls = container.querySelectorAll('.voxl-world-marker');
    assert.equal(markerEls.length, 1);
    assert.equal(markerEls[0].style.borderColor, '#ff5500');
    const fillEls = markerEls[0].querySelectorAll('.voxl-world-marker-hp-fill');
    assert.equal(fillEls.length, 1);
    assert.equal(fillEls[0].style.width, '65.0%');
    assert.equal(fillEls[0].style.backgroundColor, '#ff5500');

    // Clamping >1 and <0
    hud.setMarker({
      id: 'boss',
      label: 'Golem',
      worldPosition: new Vector3(0, 0, 0),
      healthRatio: 1.8,
    });
    hud.syncWithCamera(camera, 800, 600);
    assert.equal(fillEls[0].style.width, '100.0%');

    hud.dispose();
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  }
});
