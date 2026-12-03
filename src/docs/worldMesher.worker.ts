import {
  AGGRESSIVE_LOD_TIERS,
  ProceduralTerrain,
  buildLodTerrainTileGeometry,
} from './proceduralTerrain';
import { InfiniteMicroVoxelStore } from './microVoxelWorld';
import {
  packGeometryToTransfer,
  type WorldMesherWorkerRequest,
  type WorldMesherWorkerResponse,
} from './worldMesherProtocol';

let currentGeneration = 0;
let terrain = new ProceduralTerrain({ seed: 4207, includeStarterClearing: true });
let store = new InfiniteMicroVoxelStore(terrain);

function applyPackedEdits(packed: Int32Array): void {
  for (let i = 0; i + 3 < packed.length; i += 4) {
    store.setVoxel(packed[i], packed[i + 1], packed[i + 2], packed[i + 3]);
  }
}

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<WorldMesherWorkerRequest>) => void) | null;
  postMessage: (msg: WorldMesherWorkerResponse, transfer?: Transferable[]) => void;
};

workerScope.onmessage = (ev: MessageEvent<WorldMesherWorkerRequest>): void => {
  const req = ev.data;

  if (req.type === 'init') {
    currentGeneration = req.generation;
    terrain = new ProceduralTerrain({
      seed: req.seed,
      includeStarterClearing: req.includeStarterClearing,
    });
    store = new InfiniteMicroVoxelStore(terrain);
    if (req.edits && req.edits.length > 0) {
      applyPackedEdits(req.edits);
    }
    return;
  }

  if (req.type === 'edits') {
    if (req.generation !== currentGeneration) return;
    if (req.edits.length > 0) {
      applyPackedEdits(req.edits);
    }
    return;
  }

  if (req.type === 'clearEdits') {
    if (req.generation !== currentGeneration) return;
    store.clearEdits();
    return;
  }

  if (req.type === 'meshLod0') {
    if (req.generation !== currentGeneration) {
      workerScope.postMessage({
        type: 'stale',
        id: req.id,
        generation: req.generation,
        key: req.key,
      });
      return;
    }

    const built = store.buildLod0ChunkGeometry(req.cx, req.cz);
    const { mesh, transfer } = packGeometryToTransfer(built.geometry);
    built.geometry.dispose();

    workerScope.postMessage(
      {
        type: 'lod0Result',
        id: req.id,
        generation: req.generation,
        key: req.key,
        cx: req.cx,
        cz: req.cz,
        originY: built.originY,
        minRidgeY: built.minRidgeY,
        mesh,
      },
      transfer
    );
    return;
  }

  if (req.type === 'meshLodTile') {
    if (req.generation !== currentGeneration) {
      workerScope.postMessage({
        type: 'stale',
        id: req.id,
        generation: req.generation,
        key: req.key,
      });
      return;
    }

    const tier = AGGRESSIVE_LOD_TIERS[req.level];
    const built = buildLodTerrainTileGeometry(
      terrain,
      tier,
      req.tx,
      req.tz,
      req.innerSeamMask
    );
    const { mesh, transfer } = packGeometryToTransfer(built.geometry);
    built.geometry.dispose();

    workerScope.postMessage(
      {
        type: 'lodTileResult',
        id: req.id,
        generation: req.generation,
        key: req.key,
        level: req.level,
        tx: req.tx,
        tz: req.tz,
        minY: built.minY,
        maxY: built.maxY,
        minRidgeY: built.minRidgeY,
        mesh,
      },
      transfer
    );
  }
};
