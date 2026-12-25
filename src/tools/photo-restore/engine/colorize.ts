import * as ort from 'onnxruntime-web';
import {
  classifyEngineFailure,
  colorizeWithChroma,
  labToRgb,
  PhotoError,
  resizeRgba,
  rgbToLab,
  type RgbaImage,
} from '../core';
import type { ColorizeJob, PhotoProgress } from '../protocol';
import type { LoadedModel } from './session';

const MODEL_SIZE = 512;

function abortIfNeeded(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PhotoError('CANCELLED');
}

/**
 * Run DDColor: feed a 512x512 grayscale image reconstructed from the CIE L channel
 * (0..1, no ImageNet normalisation), then recombine the predicted Lab a/b chroma with
 * the original full-resolution luminance.
 */
export async function runColorize(
  job: ColorizeJob,
  loaded: LoadedModel,
  onProgress: (progress: PhotoProgress) => void,
  signal?: AbortSignal,
): Promise<RgbaImage> {
  abortIfNeeded(signal);
  const { image } = job;
  const resized = resizeRgba(image, MODEL_SIZE, MODEL_SIZE, 'bilinear');
  const plane = MODEL_SIZE * MODEL_SIZE;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i += 1) {
    const [L] = rgbToLab(resized.data[i * 4], resized.data[i * 4 + 1], resized.data[i * 4 + 2]);
    const [r, g, b] = labToRgb(L, 0, 0);
    input[i] = r / 255;
    input[plane + i] = g / 255;
    input[2 * plane + i] = b / 255;
  }

  onProgress({
    op: 'colorize',
    stage: 'processing',
    modelId: loaded.spec.id,
    current: 1,
    totalItems: 1,
  });

  const session = loaded.session;
  let output: ort.Tensor | undefined;
  try {
    const results = await session.run({
      [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, MODEL_SIZE, MODEL_SIZE]),
    });
    output = results[session.outputNames[0]];
    if (!output) throw new Error('missing output tensor');
  } catch (error) {
    if (error instanceof PhotoError) throw error;
    throw new PhotoError(classifyEngineFailure(error));
  }
  abortIfNeeded(signal);

  const dims = output.dims as readonly number[];
  if (
    output.type !== 'float32' ||
    dims.length !== 4 ||
    dims[1] !== 2 ||
    dims[2] !== MODEL_SIZE ||
    dims[3] !== MODEL_SIZE ||
    !(output.data instanceof Float32Array)
  ) {
    throw new PhotoError('INFERENCE_FAILED');
  }
  const chroma = new Float32Array(plane * 2);
  const data = output.data;
  for (let i = 0; i < plane; i += 1) {
    chroma[i * 2] = data[i];
    chroma[i * 2 + 1] = data[plane + i];
  }
  const result = colorizeWithChroma(image, chroma, MODEL_SIZE, MODEL_SIZE, job.strength);
  onProgress({ op: 'colorize', stage: 'finalizing', modelId: loaded.spec.id });
  return result;
}
