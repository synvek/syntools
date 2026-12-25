import { classifyEngineFailure, cloneImage, PhotoError, type RgbaImage } from './core';
import { runColorize } from './engine/colorize';
import { runDeblur } from './engine/deblur';
import { detectFaces, runFace } from './engine/face';
import { runInpaint } from './engine/inpaint';
import { ModelSessionCache, type LoadedModel } from './engine/session';
import { runUpscale } from './engine/upscale';
import type { PhotoModelId } from './model-config';
import type {
  PhotoJobPayload,
  PhotoProgress,
  PhotoResultInfo,
  PhotoWorkerEvent,
  PhotoWorkerRequest,
} from './protocol';

interface WorkerScope {
  onmessage: ((event: MessageEvent<PhotoWorkerRequest>) => void) | null;
  postMessage: (value: PhotoWorkerEvent, transfer?: Transferable[]) => void;
}

const scope = self as unknown as WorkerScope;
const sessions = new ModelSessionCache();
const controllers = new Map<number, AbortController>();
const cancelled = new Set<number>();
let queue: Promise<void> = Promise.resolve();

function postProgress(id: number, progress: PhotoProgress): void {
  scope.postMessage({ id, kind: 'progress', progress });
}

async function loadWithProgress(
  modelId: PhotoModelId,
  op: PhotoProgress['op'],
  signal: AbortSignal,
): Promise<LoadedModel> {
  const loaded = await sessions.get(modelId, {
    signal,
    onDownload: (progress) =>
      postProgress(currentJobId, {
        op,
        stage: 'downloading',
        modelId,
        loaded: progress.loaded,
        total: progress.total,
      }),
    onInitialize: () => postProgress(currentJobId, { op, stage: 'initializing', modelId }),
  });
  return loaded;
}

// Set while executing one job so the reporter helpers can tag progress messages.
let currentJobId = 0;

async function runWithFallback<T>(
  loaded: LoadedModel,
  op: PhotoProgress['op'],
  signal: AbortSignal,
  run: (model: LoadedModel) => Promise<T>,
): Promise<{ result: T; model: LoadedModel }> {
  try {
    return { result: await run(loaded), model: loaded };
  } catch (error) {
    if (loaded.backend !== 'webgpu') throw error;
    if (error instanceof PhotoError && (error.code === 'CANCELLED' || error.code === 'NO_MASK')) {
      throw error;
    }
    if (signal.aborted) throw new PhotoError('CANCELLED');
    // Some quantized graphs load on WebGPU but fail while executing; WASM is the reliable fallback.
    const fallback = await sessions.fallBackToWasm(loaded, {
      signal,
      onInitialize: () =>
        postProgress(currentJobId, { op, stage: 'initializing', modelId: loaded.spec.id }),
    });
    return { result: await run(fallback), model: fallback };
  }
}

async function execute(
  job: PhotoJobPayload,
  signal: AbortSignal,
): Promise<{ image: RgbaImage; info: PhotoResultInfo }> {
  switch (job.op) {
    case 'upscale': {
      const loaded = await loadWithProgress(job.model, 'upscale', signal);
      const { result: image, model } = await runWithFallback(loaded, 'upscale', signal, (model) =>
        runUpscale(job, model, (progress) => postProgress(currentJobId, progress), signal),
      );
      return { image, info: { backend: model.backend } };
    }
    case 'inpaint': {
      const loaded = await loadWithProgress(job.model, 'inpaint', signal);
      const { result: image, model } = await runWithFallback(loaded, 'inpaint', signal, (model) =>
        runInpaint(job, model, (progress) => postProgress(currentJobId, progress), signal),
      );
      return { image, info: { backend: model.backend } };
    }
    case 'colorize': {
      const loaded = await loadWithProgress('ddcolor-tiny', 'colorize', signal);
      const { result: image, model } = await runWithFallback(loaded, 'colorize', signal, (model) =>
        runColorize(job, model, (progress) => postProgress(currentJobId, progress), signal),
      );
      return { image, info: { backend: model.backend } };
    }
    case 'deblur': {
      const loaded = await loadWithProgress('nafnet-deblur', 'deblur', signal);
      const { result: image, model } = await runWithFallback(loaded, 'deblur', signal, (model) =>
        runDeblur(job, model, (progress) => postProgress(currentJobId, progress), signal),
      );
      return { image, info: { backend: model.backend } };
    }
    case 'face': {
      const detector = await loadWithProgress('yunet', 'face', signal);
      if (job.detectOnly) {
        if (signal.aborted) throw new PhotoError('CANCELLED');
        postProgress(currentJobId, {
          op: 'face',
          stage: 'processing',
          modelId: 'yunet',
          current: 1,
          totalItems: 1,
        });
        const found = await detectFaces(job.image, detector);
        if (signal.aborted) throw new PhotoError('CANCELLED');
        const boxes = found.map((face) => ({
          x: face.x,
          y: face.y,
          width: face.width,
          height: face.height,
          score: face.score,
        }));
        return {
          image: cloneImage(job.image),
          info: { faces: boxes.length, boxes, backend: detector.backend },
        };
      }
      const restorer = await loadWithProgress('gfpgan', 'face', signal);
      const { result, model } = await runWithFallback(restorer, 'face', signal, (model) =>
        runFace(job, detector, model, (progress) => postProgress(currentJobId, progress), signal),
      );
      return {
        image: result.image,
        info: { faces: result.faces, backend: model.backend },
      };
    }
  }
}

scope.onmessage = (event) => {
  const request = event.data;
  if (request.kind === 'cancel') {
    cancelled.add(request.targetId);
    controllers.get(request.targetId)?.abort();
    return;
  }
  const id = request.id;
  queue = queue.then(async () => {
    if (cancelled.has(id)) {
      cancelled.delete(id);
      scope.postMessage({ id, kind: 'error', code: 'CANCELLED' });
      return;
    }
    const controller = new AbortController();
    controllers.set(id, controller);
    currentJobId = id;
    try {
      const result = await execute(request.job, controller.signal);
      if (controller.signal.aborted) throw new PhotoError('CANCELLED');
      const buffer = result.image.data.buffer as ArrayBuffer;
      scope.postMessage({ id, kind: 'result', image: result.image, info: result.info }, [buffer]);
    } catch (error) {
      const code = error instanceof PhotoError ? error.code : classifyEngineFailure(error);
      scope.postMessage({ id, kind: 'error', code });
    } finally {
      controllers.delete(id);
      cancelled.delete(id);
    }
  });
};
