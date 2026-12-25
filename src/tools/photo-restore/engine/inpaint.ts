import * as ort from 'onnxruntime-web';
import {
  buildCompositeAlpha,
  classifyEngineFailure,
  compositeInpaint,
  computeInpaintWindow,
  cropRgba,
  maskBounds,
  PhotoError,
  resizeRgba,
  scaleBinaryMask,
  type RgbaImage,
} from '../core';
import type { InpaintJob, PhotoProgress } from '../protocol';
import type { LoadedModel } from './session';

const MODEL_SIZE = 512;

function abortIfNeeded(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PhotoError('CANCELLED');
}

function fillModelTensorFromRgba(source: RgbaImage): Float32Array {
  const n = source.width * source.height;
  const data = new Float32Array(3 * n);
  for (let i = 0; i < n; i += 1) {
    data[i] = source.data[i * 4] / 255;
    data[n + i] = source.data[i * 4 + 1] / 255;
    data[2 * n + i] = source.data[i * 4 + 2] / 255;
  }
  return data;
}

function modelOutputToRgba(tensor: ort.Tensor, size: number, divideBy255: boolean): RgbaImage {
  const dims = tensor.dims as readonly number[];
  if (dims.length !== 4 || dims[1] !== 3 || dims[2] !== size || dims[3] !== size) {
    throw new PhotoError('INFERENCE_FAILED');
  }
  const plane = size * size;
  const out = new Uint8ClampedArray(plane * 4);
  const data = tensor.data as Float32Array | Uint8Array;
  const scale = divideBy255 ? 1 : 255;
  for (let i = 0; i < plane; i += 1) {
    out[i * 4] = Math.max(0, Math.min(255, Math.round(Number(data[i]) * scale)));
    out[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(Number(data[plane + i]) * scale)));
    out[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(Number(data[2 * plane + i]) * scale)));
    out[i * 4 + 3] = 255;
  }
  return { width: size, height: size, data: out };
}

export async function runInpaint(
  job: InpaintJob,
  loaded: LoadedModel,
  onProgress: (progress: PhotoProgress) => void,
  signal?: AbortSignal,
): Promise<RgbaImage> {
  const { image } = job;
  abortIfNeeded(signal);
  const mask =
    job.maskWidth === image.width && job.maskHeight === image.height
      ? job.mask
      : scaleBinaryMask(job.mask, job.maskWidth, job.maskHeight, image.width, image.height);
  const bounds = maskBounds(mask, image.width, image.height);
  if (!bounds) throw new PhotoError('NO_MASK');
  const window = computeInpaintWindow(image.width, image.height, bounds);
  const crop = cropRgba(image, window.x, window.y, window.width, window.height);
  const cropMask = new Uint8ClampedArray(window.width * window.height);
  for (let y = 0; y < window.height; y += 1) {
    const from = (window.y + y) * image.width + window.x;
    cropMask.set(mask.subarray(from, from + window.width), y * window.width);
  }
  const alpha = buildCompositeAlpha(
    cropMask,
    window.width,
    window.height,
    Math.max(2, Math.min(6, Math.round(Math.max(window.width, window.height) / 400))),
    2,
  );

  onProgress({
    op: 'inpaint',
    stage: 'processing',
    modelId: loaded.spec.id,
    current: 1,
    totalItems: 1,
  });
  const resizedImage = resizeRgba(crop, MODEL_SIZE, MODEL_SIZE, 'bilinear');
  const resizedMask = scaleBinaryMask(
    cropMask,
    window.width,
    window.height,
    MODEL_SIZE,
    MODEL_SIZE,
  );
  const session = loaded.session;
  const n = MODEL_SIZE * MODEL_SIZE;
  let output: ort.Tensor | undefined;
  try {
    if (loaded.spec.id === 'migan') {
      const imageData = new Uint8Array(3 * n);
      for (let i = 0; i < n; i += 1) {
        imageData[i] = resizedImage.data[i * 4];
        imageData[n + i] = resizedImage.data[i * 4 + 1];
        imageData[2 * n + i] = resizedImage.data[i * 4 + 2];
      }
      const keepMask = new Uint8Array(n);
      for (let i = 0; i < n; i += 1) keepMask[i] = resizedMask[i] > 127 ? 0 : 255;
      const results = await session.run({
        [session.inputNames[0]]: new ort.Tensor('uint8', imageData, [1, 3, MODEL_SIZE, MODEL_SIZE]),
        [session.inputNames[1]]: new ort.Tensor('uint8', keepMask, [1, 1, MODEL_SIZE, MODEL_SIZE]),
      });
      output = results[session.outputNames[0]];
    } else {
      const imageData = fillModelTensorFromRgba(resizedImage);
      const fillMask = new Float32Array(n);
      for (let i = 0; i < n; i += 1) fillMask[i] = resizedMask[i] > 127 ? 1 : 0;
      const results = await session.run({
        [session.inputNames[0]]: new ort.Tensor('float32', imageData, [
          1,
          3,
          MODEL_SIZE,
          MODEL_SIZE,
        ]),
        [session.inputNames[1]]: new ort.Tensor('float32', fillMask, [
          1,
          1,
          MODEL_SIZE,
          MODEL_SIZE,
        ]),
      });
      output = results[session.outputNames[0]];
    }
    if (!output) throw new Error('missing output tensor');
  } catch (error) {
    if (error instanceof PhotoError) throw error;
    throw new PhotoError(classifyEngineFailure(error));
  }
  abortIfNeeded(signal);
  const patch = modelOutputToRgba(output, MODEL_SIZE, loaded.spec.id === 'lama');
  const patchWindow = resizeRgba(patch, window.width, window.height, 'bilinear');
  const result = compositeInpaint(image, window, patchWindow, alpha);
  onProgress({ op: 'inpaint', stage: 'finalizing', modelId: loaded.spec.id });
  return result;
}
