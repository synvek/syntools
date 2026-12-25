import * as ort from 'onnxruntime-web';
import {
  blendRestoredFace,
  classifyEngineFailure,
  cloneImage,
  decodeYunet,
  FFHQ_SIZE,
  FFHQ_TEMPLATE,
  PhotoError,
  resizeRgba,
  scaleFaceDetection,
  solveSimilarity,
  warpAlignedFace,
  type FaceDetection,
  type RgbaImage,
  type YunetTensor,
} from '../core';
import type { FaceJob, PhotoProgress } from '../protocol';
import type { LoadedModel } from './session';

const DETECT_SIZE = 640;
const MAX_FACES = 6;
const MIN_FACE_SIDE = 18;

function abortIfNeeded(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PhotoError('CANCELLED');
}

export function detectFaces(image: RgbaImage, detector: LoadedModel): Promise<FaceDetection[]> {
  const resized = resizeRgba(image, DETECT_SIZE, DETECT_SIZE, 'bilinear');
  const n = DETECT_SIZE * DETECT_SIZE;
  const input = new Float32Array(3 * n);
  for (let i = 0; i < n; i += 1) {
    // YuNet expects raw BGR values in 0..255 (no mean/std normalisation).
    input[i] = resized.data[i * 4 + 2];
    input[n + i] = resized.data[i * 4 + 1];
    input[2 * n + i] = resized.data[i * 4];
  }
  const session = detector.session;
  const results = session.run({
    [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, DETECT_SIZE, DETECT_SIZE]),
  });
  return results.then((outputs) => {
    const tensors: Record<string, YunetTensor> = {};
    for (const name of session.outputNames) {
      const tensor = outputs[name];
      if (tensor && tensor.data instanceof Float32Array) {
        tensors[name] = { data: tensor.data, dims: tensor.dims as readonly number[] };
      }
    }
    const raw = decodeYunet(tensors, DETECT_SIZE, DETECT_SIZE, 0.6, 0.3);
    const sx = image.width / DETECT_SIZE;
    const sy = image.height / DETECT_SIZE;
    return raw
      .map((face) => scaleFaceDetection(face, sx, sy))
      .filter((face) => face.width >= MIN_FACE_SIDE && face.height >= MIN_FACE_SIDE)
      .sort((a, b) => b.width * b.height - a.width * a.height)
      .slice(0, MAX_FACES);
  });
}

function runGfpgan(alignedRgb: Uint8Array, restorer: LoadedModel): Promise<ort.Tensor> {
  const size = FFHQ_SIZE;
  const n = size * size;
  const input = new Float32Array(3 * n);
  for (let i = 0; i < n; i += 1) {
    input[i] = alignedRgb[i * 3] / 127.5 - 1;
    input[n + i] = alignedRgb[i * 3 + 1] / 127.5 - 1;
    input[2 * n + i] = alignedRgb[i * 3 + 2] / 127.5 - 1;
  }
  const session = restorer.session;
  return session
    .run({
      [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, size, size]),
    })
    .then((outputs) => {
      const tensor = outputs[session.outputNames[0]];
      if (!tensor) throw new Error('missing GFPGAN output');
      return tensor;
    });
}

function restoredRgbFromTensor(tensor: ort.Tensor): Uint8Array {
  const size = FFHQ_SIZE;
  const plane = size * size;
  const dims = tensor.dims as readonly number[];
  if (
    dims.length !== 4 ||
    dims[1] !== 3 ||
    dims[2] !== size ||
    dims[3] !== size ||
    !(tensor.data instanceof Float32Array)
  ) {
    throw new PhotoError('INFERENCE_FAILED');
  }
  const out = new Uint8Array(plane * 3);
  for (let i = 0; i < plane; i += 1) {
    const r = Math.max(0, Math.min(1, (tensor.data[i] + 1) / 2));
    const g = Math.max(0, Math.min(1, (tensor.data[plane + i] + 1) / 2));
    const b = Math.max(0, Math.min(1, (tensor.data[2 * plane + i] + 1) / 2));
    out[i * 3] = Math.round(r * 255);
    out[i * 3 + 1] = Math.round(g * 255);
    out[i * 3 + 2] = Math.round(b * 255);
  }
  return out;
}

export async function runFace(
  job: FaceJob,
  detector: LoadedModel,
  restorer: LoadedModel,
  onProgress: (progress: PhotoProgress) => void,
  signal?: AbortSignal,
): Promise<{ image: RgbaImage; faces: number }> {
  abortIfNeeded(signal);
  onProgress({
    op: 'face',
    stage: 'processing',
    modelId: 'yunet',
    current: 1,
    totalItems: 1,
  });
  let faces: FaceDetection[];
  try {
    faces = await detectFaces(job.image, detector);
  } catch (error) {
    if (error instanceof PhotoError) throw error;
    throw new PhotoError(classifyEngineFailure(error));
  }
  abortIfNeeded(signal);
  const chosen = job.selectedFaces
    ? faces.filter((_, index) => job.selectedFaces?.includes(index))
    : faces;
  if (chosen.length === 0) {
    onProgress({ op: 'face', stage: 'finalizing', modelId: 'gfpgan' });
    return { image: cloneImage(job.image), faces: 0 };
  }

  let current = cloneImage(job.image);
  let restored = 0;
  for (let index = 0; index < chosen.length; index += 1) {
    abortIfNeeded(signal);
    const face = chosen[index];
    onProgress({
      op: 'face',
      stage: 'processing',
      modelId: 'gfpgan',
      current: index + 1,
      totalItems: chosen.length,
    });
    try {
      const forward = solveSimilarity(face.landmarks, FFHQ_TEMPLATE);
      const aligned = warpAlignedFace(current, forward, FFHQ_SIZE);
      const tensor = await runGfpgan(aligned, restorer);
      const restoredAligned = restoredRgbFromTensor(tensor);
      current = blendRestoredFace(current, restoredAligned, forward, job.strength);
      restored += 1;
    } catch (error) {
      // One bad face must not discard the other results; skip it and continue.
      if (error instanceof PhotoError && error.code === 'CANCELLED') throw error;
      if (index === chosen.length - 1 && restored === 0) {
        throw new PhotoError(classifyEngineFailure(error));
      }
    }
  }
  onProgress({ op: 'face', stage: 'finalizing', modelId: 'gfpgan' });
  return { image: current, faces: restored };
}
