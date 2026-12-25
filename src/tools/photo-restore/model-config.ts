import type { ModelFileAsset } from '@/core/ml/model-assets';

/**
 * Self-hosted photo-restore models. Kept free of browser/runtime APIs so the build-time
 * sync script and the in-browser engine share the exact same manifest.
 *
 * Models are fetched at build time from a pinned repository path, verified, split into
 * < 16 MiB chunks under public/photo-restore/v<N>/, and served same-origin at runtime.
 */

export const PHOTO_ASSET_VERSION = '1';
export const PHOTO_ASSET_ROOT = `photo-restore/v${PHOTO_ASSET_VERSION}`;
export const PHOTO_CACHE_NAME = `syntools-photo-restore-assets-v${PHOTO_ASSET_VERSION}`;

/** Build-time source host; can be overridden with PHOTO_RESTORE_SOURCE_BASE. */
export const PHOTO_MODEL_SOURCE_BASE = 'https://huggingface.co';

/** Cloudflare Pages rejects a single static asset above 25 MiB. */
export const PHOTO_MAX_ASSET_BYTES = 25 * 1024 * 1024;

export type PhotoModelId =
  | 'swin2sr-realworld-x4'
  | 'swin2sr-lightweight-x2'
  | 'migan'
  | 'lama'
  | 'yunet'
  | 'gfpgan'
  | 'ddcolor-tiny'
  | 'nafnet-deblur';

export type PhotoModelKind = 'upscale' | 'inpaint' | 'face' | 'colorize' | 'deblur';

export interface PhotoModelSpec {
  id: PhotoModelId;
  kind: PhotoModelKind;
  /** Path on the source model host. */
  source: string;
  license: string;
  /** Approximate native scale (upscale models only). */
  scale?: 2 | 4;
  /** Fixed square input size used by the engine, when the model requires one. */
  inputSize?: number;
  asset: ModelFileAsset;
}

function model(
  id: PhotoModelId,
  kind: PhotoModelKind,
  source: string,
  license: string,
  bytes: number,
  sha256: string,
  extra: Pick<PhotoModelSpec, 'scale' | 'inputSize'> = {},
): PhotoModelSpec {
  return {
    id,
    kind,
    source,
    license,
    ...extra,
    asset: { path: `${PHOTO_ASSET_ROOT}/models/${id}/model.onnx`, bytes, sha256 },
  };
}

const MODELS: Record<PhotoModelId, PhotoModelSpec> = {
  'swin2sr-realworld-x4': model(
    'swin2sr-realworld-x4',
    'upscale',
    'Xenova/swin2SR-realworld-sr-x4-64-bsrgan-psnr/resolve/main/onnx/model_uint8.onnx',
    'Apache-2.0',
    18_999_633,
    'a60f3781f8e3a48babc94cfe7bfb02a61102f3cccff59574ae55673f5a70f931',
    { scale: 4 },
  ),
  'swin2sr-lightweight-x2': model(
    'swin2sr-lightweight-x2',
    'upscale',
    'Xenova/swin2SR-lightweight-x2-64/resolve/main/onnx/model_quantized.onnx',
    'Apache-2.0',
    7_082_844,
    '8be384ae3a1483833996886278022f94d332813e8d08f03a1e315ea4a412b3c2',
    { scale: 2 },
  ),
  migan: model(
    'migan',
    'inpaint',
    'imagingforgood/mi-gan-512-onnx/resolve/main/migan.onnx',
    'MIT',
    29_546_882,
    '593eba0b7e04730f1b61c0a3cbca68d97d8d6a7ff5c6a44a7b9d7fcd880fc5ae',
  ),
  lama: model(
    'lama',
    'inpaint',
    'othytenk/lama-int4-int8/resolve/main/lama_int4_int8_r4.onnx',
    'Apache-2.0',
    36_931_151,
    '4e3b78a253eb4abf21896811c928ffa91214b916e5d6ced24cecdd7999b4aaa1',
  ),
  yunet: model(
    'yunet',
    'face',
    'opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx',
    'MIT',
    232_589,
    '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
  ),
  gfpgan: model(
    'gfpgan',
    'face',
    'opiumuseless/gfpgan-v1.4-w16/resolve/main/GFPGANv1.4-w16.onnx',
    'Apache-2.0',
    170_289_207,
    '1704d227d3a0ca73618137f55e1a124d3953a68a990ecd0e7e2e039b2823eb11',
  ),
  'ddcolor-tiny': model(
    'ddcolor-tiny',
    'colorize',
    'toolsmonk/ddcolor-tiny/resolve/main/ddcolor_tiny_512_int8.onnx',
    'Apache-2.0',
    112_723_138,
    'e983347272b8e218edc974a0af2bd66f53b73212abb800e103c64806e4c14a14',
  ),
  'nafnet-deblur': model(
    'nafnet-deblur',
    'deblur',
    'opencv/deblurring_nafnet/resolve/main/deblurring_nafnet_2025may.onnx',
    'MIT',
    91_736_251,
    '07263f416febecce10193dd648e950b22e397cf521eedab1a114ef77b2bc9587',
  ),
};

export const PHOTO_MODEL_SPECS = MODELS;

export const PHOTO_MODEL_IDS = Object.keys(MODELS) as PhotoModelId[];

export function isPhotoModelId(value: unknown): value is PhotoModelId {
  return typeof value === 'string' && value in MODELS;
}

export function modelBytes(modelId: PhotoModelId): number {
  return MODELS[modelId].asset.bytes;
}

export function formatModelBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** Models required by each operation, in the order they are first needed. */
export const PHOTO_OPERATION_MODELS = {
  upscaleX4: ['swin2sr-realworld-x4'],
  upscaleX2: ['swin2sr-lightweight-x2'],
  inpaintLama: ['lama'],
  inpaintMigan: ['migan'],
  face: ['yunet', 'gfpgan'],
  colorize: ['ddcolor-tiny'],
  deblur: ['nafnet-deblur'],
} as const satisfies Record<string, readonly PhotoModelId[]>;
