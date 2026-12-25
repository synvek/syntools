import * as ort from 'onnxruntime-web';
import {
  classifyEngineFailure,
  computeOutputSize,
  padToMultiple,
  PhotoError,
  planSwinTiles,
  resampleChannelBilinear,
  SWIN_TILE_OVERLAP,
  SWIN_TILE_SIZE,
  type RgbaImage,
} from '../core';
import type { UpscaleJob, PhotoProgress } from '../protocol';
import type { LoadedModel } from './session';

const SWIN_PAD_MULTIPLE = 8;

function abortIfNeeded(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PhotoError('CANCELLED');
}

export async function runUpscale(
  job: UpscaleJob,
  loaded: LoadedModel,
  onProgress: (progress: PhotoProgress) => void,
  signal?: AbortSignal,
): Promise<RgbaImage> {
  const scale = loaded.spec.scale;
  if (scale !== 2 && scale !== 4) throw new PhotoError('INFERENCE_FAILED');
  const { image } = job;
  const outSize = computeOutputSize(image.width, image.height, scale);
  const session = loaded.session;
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  if (!inputName || !outputName) throw new PhotoError('INFERENCE_FAILED');

  const tiles = planSwinTiles(image.width, image.height, SWIN_TILE_SIZE, SWIN_TILE_OVERLAP);
  const out = new Uint8ClampedArray(outSize.width * outSize.height * 4);
  for (let index = 0; index < tiles.length; index += 1) {
    abortIfNeeded(signal);
    const tile = tiles[index];
    onProgress({
      op: 'upscale',
      stage: 'processing',
      modelId: loaded.spec.id,
      current: index + 1,
      totalItems: tiles.length,
    });

    const paddedW = padToMultiple(tile.width, SWIN_PAD_MULTIPLE);
    const paddedH = padToMultiple(tile.height, SWIN_PAD_MULTIPLE);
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
      throw new PhotoError(classifyEngineFailure(error));
    }
    abortIfNeeded(signal);

    const tileOutW = paddedW * scale;
    const tileOutH = paddedH * scale;
    const dims = output.dims as readonly number[];
    if (
      output.type !== 'float32' ||
      dims.length !== 4 ||
      dims[1] !== 3 ||
      dims[2] !== tileOutH ||
      dims[3] !== tileOutW ||
      !(output.data instanceof Float32Array)
    ) {
      throw new PhotoError('INFERENCE_FAILED');
    }
    const result = output.data;
    const coreStartX = tile.coreX - tile.x;
    const coreStartY = tile.coreY - tile.y;
    const coreOutW = tile.coreWidth * scale;
    const coreOutH = tile.coreHeight * scale;
    const tilePlane = tileOutW * tileOutH;
    for (let y = 0; y < coreOutH; y += 1) {
      const ty = coreStartY * scale + y;
      const gy = tile.coreY * scale + y;
      if (gy >= outSize.height) break;
      for (let x = 0; x < coreOutW; x += 1) {
        const tx = coreStartX * scale + x;
        const gx = tile.coreX * scale + x;
        if (gx >= outSize.width) break;
        const ti = ty * tileOutW + tx;
        const oi = (gy * outSize.width + gx) * 4;
        out[oi] = Math.max(0, Math.min(255, Math.round(result[ti] * 255)));
        out[oi + 1] = Math.max(0, Math.min(255, Math.round(result[tilePlane + ti] * 255)));
        out[oi + 2] = Math.max(0, Math.min(255, Math.round(result[2 * tilePlane + ti] * 255)));
      }
    }
  }

  abortIfNeeded(signal);
  const alpha = resampleChannelBilinear(
    image.data,
    image.width,
    image.height,
    outSize.width,
    outSize.height,
    4,
    3,
  );
  for (let i = 0; i < alpha.length; i += 1) out[i * 4 + 3] = alpha[i];
  onProgress({ op: 'upscale', stage: 'finalizing', modelId: loaded.spec.id });
  return { width: outSize.width, height: outSize.height, data: out };
}
