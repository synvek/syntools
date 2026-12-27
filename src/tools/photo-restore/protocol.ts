import type { PhotoErrorCode, PhotoOp, RgbaImage } from './core';
import type { PhotoModelId } from './model-config';

export type PhotoProgressStage = 'downloading' | 'initializing' | 'processing' | 'finalizing';

export interface PhotoProgress {
  op: PhotoOp;
  stage: PhotoProgressStage;
  modelId?: PhotoModelId;
  loaded?: number;
  total?: number;
  current?: number;
  totalItems?: number;
}

export interface UpscaleJob {
  op: 'upscale';
  image: RgbaImage;
  model: PhotoModelId;
}

export interface InpaintJob {
  op: 'inpaint';
  image: RgbaImage;
  mask: Uint8ClampedArray;
  maskWidth: number;
  maskHeight: number;
  model: 'migan' | 'lama';
}

export interface DeblurJob {
  op: 'deblur';
  image: RgbaImage;
  strength: number;
}

export type PhotoJobPayload = UpscaleJob | InpaintJob | DeblurJob;

export type PhotoWorkerRequest =
  | { id: number; kind: 'job'; job: PhotoJobPayload }
  | { id: number; kind: 'cancel'; targetId: number };

export interface PhotoResultInfo {
  changedPixels?: number;
  backend?: 'webgpu' | 'wasm';
}

export type PhotoWorkerEvent =
  | { id: number; kind: 'progress'; progress: PhotoProgress }
  | { id: number; kind: 'result'; image: RgbaImage; info: PhotoResultInfo }
  | { id: number; kind: 'error'; code: PhotoErrorCode };
