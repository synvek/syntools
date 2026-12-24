import type { OcrErrorCode, OcrImageInfo } from './core';
import type { OcrModelTier } from './model-config';

export type OcrProgressStage = 'downloading' | 'initializing' | 'preparing' | 'recognizing';

export interface OcrProgress {
  stage: OcrProgressStage;
  /** Present while downloading model assets. */
  loaded?: number;
  total?: number;
}

export interface OcrRecognitionResult {
  text: string;
  info: OcrImageInfo;
}

export interface OcrWorkerRequest {
  id: number;
  tier: OcrModelTier;
  mime: string;
  bytes: ArrayBuffer;
}

export type OcrWorkerEvent =
  | ({ id: number; kind: 'progress' } & OcrProgress)
  | ({ id: number; kind: 'result' } & OcrRecognitionResult)
  | { id: number; kind: 'error'; code: OcrErrorCode };
