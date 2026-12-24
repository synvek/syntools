import { classifyOcrFailure } from './core';
import { OcrEngine } from './engine';
import type { OcrWorkerEvent, OcrWorkerRequest } from './protocol';

interface WorkerScope {
  onmessage: ((event: MessageEvent<OcrWorkerRequest>) => void) | null;
  postMessage: (value: OcrWorkerEvent) => void;
}

const scope = self as unknown as WorkerScope;
const engine = new OcrEngine();
let queue: Promise<void> = Promise.resolve();

scope.onmessage = (event) => {
  const request = event.data;
  queue = queue.then(async () => {
    try {
      const result = await engine.recognize(request.tier, request.bytes, request.mime, (progress) =>
        scope.postMessage({ id: request.id, kind: 'progress', ...progress }),
      );
      scope.postMessage({ id: request.id, kind: 'result', ...result });
    } catch (error) {
      scope.postMessage({
        id: request.id,
        kind: 'error',
        code: classifyOcrFailure(error),
      });
    }
  });
};
