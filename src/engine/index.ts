/**
 * Voxl — Standalone WebGL2 & WebGPU Voxel Engine Public API
 *
 * Pure, zero-dependency engine package exporting math, scene graph, cameras, lights,
 * geometries, materials, textures, WebGL2/WebGPU renderers, post-processing composer,
 * SoA VoxelWorld, chunk batching/culling/meshing, performance profiler, and native UI engine.
 */
export * from './constants.js';
export * from './math/index.js';
export { MathUtils } from './math/MathUtils.js';
export * from './core/index.js';
export * from './cameras/Camera.js';
export * from './lights/Lights.js';
export * from './geometries/Geometries.js';
export * from './materials/index.js';
export * from './materials/ExtendedMaterials.js';
export * from './scenes/index.js';
export * from './objects/index.js';
export * from './objects/ExtendedObjects.js';
export * from './textures/index.js';
export * from './renderers/index.js';
export * from './postprocessing/index.js';
export * from './voxel/index.js';
export {
  VoxelSilhouetteShadows,
  VOXEL_GRAPHICS_PRESETS,
  createVoxelSilhouetteShadowMaterial,
  detectSilhouetteEdges,
  projectSilhouetteEdges,
  type VoxelGraphicsPresetId,
  type VoxelGraphicsPreset,
  type VoxelSilhouetteShadowsOptions,
} from './voxel/VoxelSilhouetteShadows.js';
export {
  SilhouetteLightVolumes,
  GodRayShaftMesh,
  createGodRayShaftMaterial,
  createBouncePatchMaterial,
  detectOpeningSilhouettes,
  projectOpeningLightVolumes,
  type SilhouetteLightVolumesOptions,
} from './voxel/SilhouetteLightVolumes.js';
export * from './world/index.js';
export * from './perf/index.js';
export * from './ui/index.js';
export * from './net/index.js';
export * from './physics/index.js';
export * from './input/index.js';
export * from './audio/index.js';
export * from './compat/loaderCompat.js';




