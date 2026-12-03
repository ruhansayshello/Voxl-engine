/**
 * Voxl — Standalone WebGL2 & WebGPU Voxel Engine Public API
 *
 * Pure, zero-dependency engine package exporting math, scene graph, cameras, lights,
 * geometries, materials, textures, WebGL2/WebGPU renderers, post-processing composer,
 * SoA VoxelWorld, chunk batching/culling/meshing, performance profiler, and native UI engine.
 */
export * from './constants';
export * from './math';
export { MathUtils } from './math/MathUtils';
export * from './core';
export * from './cameras/Camera';
export * from './lights/Lights';
export * from './geometries/Geometries';
export * from './materials';
export * from './materials/ExtendedMaterials';
export * from './scenes';
export * from './objects';
export * from './objects/ExtendedObjects';
export * from './textures';
export * from './renderers';
export * from './postprocessing';
export * from './voxel';
export {
  VoxelSilhouetteShadows,
  VOXEL_GRAPHICS_PRESETS,
  createVoxelSilhouetteShadowMaterial,
  detectSilhouetteEdges,
  projectSilhouetteEdges,
  type VoxelGraphicsPresetId,
  type VoxelGraphicsPreset,
  type VoxelSilhouetteShadowsOptions,
} from './voxel/VoxelSilhouetteShadows';
export * from './world';
export * from './perf';
export * from './ui';
export * from './net';
export * from './physics';
export * from './input';
export * from './audio';
export * from './compat/loaderCompat';




