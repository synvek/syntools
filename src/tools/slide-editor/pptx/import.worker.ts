import { importPptxBytes } from './import';

/**
 * Import worker (M0-5): pptx parsing only.
 *
 * `./import.ts` deliberately avoids DOM APIs (XML parsing lives in `./xml.ts`, images stay as bytes),
 * which is what makes this worker possible without a second parser.
 */

interface ImportRequest {
  bytes: Uint8Array;
  fileName: string;
}

interface WorkerScope {
  onmessage: ((event: MessageEvent<ImportRequest>) => void) | null;
  postMessage: (value: unknown) => void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = async (event) => {
  try {
    scope.postMessage(await importPptxBytes(event.data.bytes, event.data.fileName));
  } catch {
    // Never leak an exception shape across the boundary: the main thread only understands ToolResult
    scope.postMessage({ ok: false, error: 'IMPORT_FAILED' });
  }
};
