import * as ort from 'onnxruntime-web';
import {
  blendDeblur,
  classifyEngineFailure,
  deblurInputSize,
  DEBLUR_TILE_OVERLAP,
  DEBLUR_TILE_SIZE,
  PhotoError,
  planSwinTiles,
  type RgbaImage,
} from '../core';
import type { DeblurJob, PhotoProgress } from '../protocol';
import type { LoadedModel } from './session';

function abortIfNeeded(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PhotoError('CANCELLED');
}

/**
 * Run OpenCV's NAFNet deblurring model tile by tile. The graph takes float32 RGB NCHW
 * input in 0..1 at a dynamic spatial size (each side >= 376, multiple of 32) and returns
 * the same shape; short tiles are edge-padded, and the output is blended with the
 * original by `job.strength`.
 */
export async function runDeblur(
  job: DeblurJob,
  loaded: LoadedModel,
  onProgress: (progress: PhotoProgress) => void,
  signal?: AbortSignal,
): Promise<RgbaImage> {
  abortIfNeeded(signal);
  const { image } = job;
  const session = loaded.session;
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  if (!inputName || !outputName) throw new PhotoError('INFERENCE_FAILED');

  const tiles = planSwinTiles(image.width, image.height, DEBLUR_TILE_SIZE, DEBLUR_TILE_OVERLAP);
  const restored = new Uint8ClampedArray(image.width * image.height * 4);
  for (let index = 0; index < tiles.length; index += 1) {
    abortIfNeeded(signal);
    const tile = tiles[index];
    onProgress({
      op: 'deblur',
      stage: 'processing',
      modelId: loaded.spec.id,
      current: index + 1,
      totalItems: tiles.length,
    });

    const { width: paddedW, height: paddedH } = deblurInputSize(tile.width, tile.height);
    const pixels = paddedW * paddedH;
    const input = new Float32Array(3 * pixels);
    const { data, width } = image;
    for (let y = 0; y < paddedH; y += 1) {
      const sy = tile.y + Math.min(tile.height - 1, y);
      for (let x = 0; x < paddedW; x += 1) {
        const sx = tile.x + Math.min(tile.width - 1, x);
        const si = (sy * width + sx) * 4;
        const di = y * paddedW + x;
        input[di] = data[si] / 255;
        input[pixels + di] = data[si + 1] / 255;
        input[2 * pixels + di] = data[si + 2] / 255;
      }
    }

    let output: ort.Tensor;
    try {
      const results = await session.run({
        [inputName]: new ort.Tensor('float32', input, [1, 3, paddedH, paddedW]),
      });
      output = results[outputName];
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
      dims[1] !== 3 ||
      dims[2] !== paddedH ||
      dims[3] !== paddedW ||
      !(output.data instanceof Float32Array)
    ) {
      throw new PhotoError('INFERENCE_FAILED');
    }
    const result = output.data;
    const coreStartX = tile.coreX - tile.x;
    const coreStartY = tile.coreY - tile.y;
    for (let y = 0; y < tile.coreHeight; y += 1) {
      const ty = coreStartY + y;
      const gy = tile.coreY + y;
      if (gy >= image.height) break;
      for (let x = 0; x < tile.coreWidth; x += 1) {
        const tx = coreStartX + x;
        const gx = tile.coreX + x;
        if (gx >= image.width) break;
        const ti = ty * paddedW + tx;
        const oi = (gy * image.width + gx) * 4;
        restored[oi] = Math.max(0, Math.min(255, Math.round(result[ti] * 255)));
        restored[oi + 1] = Math.max(0, Math.min(255, Math.round(result[pixels + ti] * 255)));
        restored[oi + 2] = Math.max(0, Math.min(255, Math.round(result[2 * pixels + ti] * 255)));
        restored[oi + 3] = data[oi + 3];
      }
    }
  }

  abortIfNeeded(signal);
  onProgress({ op: 'deblur', stage: 'finalizing', modelId: loaded.spec.id });
  return blendDeblur(
    image,
    { width: image.width, height: image.height, data: restored },
    job.strength,
  );
}
