import { OcrError } from './core';
import type { OcrModelTier } from './model-config';
import type {
  OcrProgress,
  OcrRecognitionResult,
  OcrWorkerEvent,
  OcrWorkerRequest,
} from './protocol';

interface ActiveJob {
  id: number;
  resolve: (result: OcrRecognitionResult) => void;
  reject: (error: OcrError) => void;
  onProgress: (progress: OcrProgress) => void;
}

/** Owns one OCR Worker (or the main-thread fallback) for the selected model tier. */
export class OcrClient {
  private readonly tier: OcrModelTier;
  private worker: Worker | null = null;
  private workerUnavailable = false;
  private engine: import('./engine').OcrEngine | null = null;
  private active: ActiveJob | null = null;
  private sequence = 0;
  private disposed = false;

  constructor(tier: OcrModelTier) {
    this.tier = tier;
    this.startWorker();
  }

  private startWorker() {
    try {
      this.worker = new Worker(new URL('./ocr.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      this.worker = null;
      this.workerUnavailable = true;
      return;
    }
    this.worker.onmessage = (event: MessageEvent<OcrWorkerEvent>) => this.handleMessage(event.data);
    this.worker.onerror = () => this.handleCrash();
    this.worker.onmessageerror = () => this.handleCrash();
  }

  private handleMessage(event: OcrWorkerEvent) {
    const active = this.active;
    if (!active || active.id !== event.id) return;
    if (event.kind === 'progress') {
      active.onProgress({ stage: event.stage, loaded: event.loaded, total: event.total });
      return;
    }
    this.active = null;
    if (event.kind === 'result') {
      active.resolve({ text: event.text, info: event.info });
    } else {
      active.reject(new OcrError(event.code));
    }
  }

  private handleCrash() {
    const active = this.active;
    this.active = null;
    this.stopWorker();
    this.workerUnavailable = true;
    active?.reject(new OcrError('ENGINE_INIT_FAILED'));
  }

  private stopWorker() {
    const worker = this.worker;
    this.worker = null;
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    worker.terminate();
  }

  async recognize(
    bytes: ArrayBuffer,
    mime: string,
    onProgress: (progress: OcrProgress) => void,
  ): Promise<OcrRecognitionResult> {
    if (this.disposed) throw new OcrError('CANCELLED');
    if (this.active) throw new OcrError('RECOGNITION_FAILED');

    if (!this.worker && !this.workerUnavailable) this.startWorker();
    if (this.worker) {
      return this.runInWorker(bytes, mime, onProgress);
    }
    return this.runOnMainThread(bytes, mime, onProgress);
  }

  private runInWorker(
    bytes: ArrayBuffer,
    mime: string,
    onProgress: (progress: OcrProgress) => void,
  ): Promise<OcrRecognitionResult> {
    const worker = this.worker;
    if (!worker) return this.runOnMainThread(bytes, mime, onProgress);
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.active = { id, resolve, reject, onProgress };
      const request: OcrWorkerRequest = { id, tier: this.tier, mime, bytes };
      try {
        worker.postMessage(request, [bytes]);
      } catch {
        this.active = null;
        reject(new OcrError('ENGINE_INIT_FAILED'));
      }
    });
  }

  private async runOnMainThread(
    bytes: ArrayBuffer,
    mime: string,
    onProgress: (progress: OcrProgress) => void,
  ): Promise<OcrRecognitionResult> {
    if (!this.engine) {
      const { OcrEngine } = await import('./engine');
      if (this.disposed) throw new OcrError('CANCELLED');
      this.engine = new OcrEngine();
    }
    return this.engine.recognize(this.tier, bytes, mime, onProgress);
  }

  /** True when inference would block the main thread instead of running in a Worker. */
  get usesMainThread(): boolean {
    return this.workerUnavailable || !this.worker;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const active = this.active;
    this.active = null;
    active?.reject(new OcrError('CANCELLED'));
    this.stopWorker();
    const engine = this.engine;
    this.engine = null;
    if (engine) void engine.dispose();
  }
}
