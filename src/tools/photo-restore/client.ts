import { PhotoError, type RgbaImage } from './core';
import type {
  PhotoJobPayload,
  PhotoProgress,
  PhotoResultInfo,
  PhotoWorkerEvent,
  PhotoWorkerRequest,
} from './protocol';

export interface PhotoJobResult {
  image: RgbaImage;
  info: PhotoResultInfo;
}

interface ActiveJob {
  id: number;
  resolve: (result: PhotoJobResult) => void;
  reject: (error: PhotoError) => void;
  onProgress: (progress: PhotoProgress) => void;
}

/**
 * Main-thread handle for the restoration Worker. Jobs are serialized: one active job at
 * a time, and the worker keeps its own model-session LRU between jobs. There is no
 * main-thread fallback because the models are far too large to run on the UI thread.
 */
export class PhotoRestoreClient {
  private worker: Worker | null = null;
  private workerUnavailable = false;
  private active: ActiveJob | null = null;
  private sequence = 0;
  private disposed = false;

  constructor() {
    this.startWorker();
  }

  private startWorker(): boolean {
    if (this.worker) return true;
    try {
      this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    } catch {
      this.worker = null;
      this.workerUnavailable = true;
      return false;
    }
    this.worker.onmessage = (event: MessageEvent<PhotoWorkerEvent>) =>
      this.handleMessage(event.data);
    this.worker.onerror = () => this.handleCrash();
    this.worker.onmessageerror = () => this.handleCrash();
    return true;
  }

  private handleMessage(event: PhotoWorkerEvent): void {
    const active = this.active;
    if (!active || active.id !== event.id) return;
    if (event.kind === 'progress') {
      active.onProgress(event.progress);
      return;
    }
    this.active = null;
    if (event.kind === 'result') {
      active.resolve({ image: event.image, info: event.info });
    } else {
      active.reject(new PhotoError(event.code));
    }
  }

  private handleCrash(): void {
    const active = this.active;
    this.active = null;
    this.stopWorker();
    active?.reject(new PhotoError('WORKER_UNAVAILABLE'));
  }

  private stopWorker(): void {
    const worker = this.worker;
    this.worker = null;
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    worker.terminate();
  }

  runJob(
    job: PhotoJobPayload,
    onProgress: (progress: PhotoProgress) => void,
  ): Promise<PhotoJobResult> {
    if (this.disposed) return Promise.reject(new PhotoError('CANCELLED'));
    if (this.active) return Promise.reject(new PhotoError('INFERENCE_FAILED'));
    if (!this.worker && !this.startWorker()) {
      if (this.workerUnavailable) return Promise.reject(new PhotoError('WORKER_UNAVAILABLE'));
    }
    const worker = this.worker;
    if (!worker) return Promise.reject(new PhotoError('WORKER_UNAVAILABLE'));
    const id = ++this.sequence;
    return new Promise<PhotoJobResult>((resolve, reject) => {
      this.active = { id, resolve, reject, onProgress };
      const request: PhotoWorkerRequest = { id, kind: 'job', job };
      try {
        // Structured clone (no transfer list) keeps caller buffers intact.
        worker.postMessage(request);
      } catch {
        this.active = null;
        reject(new PhotoError('WORKER_UNAVAILABLE'));
      }
    });
  }

  /** Abort the active job immediately from the UI's perspective and notify the worker. */
  cancel(): void {
    const active = this.active;
    if (!active) return;
    this.active = null;
    active.reject(new PhotoError('CANCELLED'));
    const request: PhotoWorkerRequest = {
      id: ++this.sequence,
      kind: 'cancel',
      targetId: active.id,
    };
    try {
      this.worker?.postMessage(request);
    } catch {
      // Worker already gone; nothing to cancel.
    }
  }

  get busy(): boolean {
    return this.active !== null;
  }

  get usesWorker(): boolean {
    return this.worker !== null && !this.workerUnavailable;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel();
    this.stopWorker();
  }
}
