import type { ToolResult } from '@/core/types';
import type { ImportedDeck } from './import';

/**
 * Worker bridge for pptx import (M0-5).
 *
 * Importing a large deck is a long synchronous-ish parse chain (unzip → XML → image bytes); running it on
 * the main thread freezes the canvas and blocks input. `./import.ts` has no DOM dependencies (XML parsing
 * is hand-written), so the exact same code runs in a module worker.
 *
 * The bytes are **copied**, not transferred: if the worker cannot start we still need them for the inline
 * fallback. The extra copy is the price of never leaving the user with a dead import button.
 */

export type ImportWorkerResponse =
  | { ok: true; value: ImportedDeck }
  | { ok: false; error: string; params?: Record<string, string | number> };

/** Returns `null` when workers are unavailable or the worker failed, so the caller parses inline */
export async function importPptxInWorker(
  bytes: Uint8Array,
  fileName: string,
): Promise<ToolResult<ImportedDeck> | null> {
  if (typeof Worker === 'undefined') return null;

  let worker: Worker;
  try {
    worker = new Worker(new URL('./import.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }

  return await new Promise<ToolResult<ImportedDeck> | null>((resolve) => {
    let settled = false;
    const finish = (result: ToolResult<ImportedDeck> | null) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      resolve(result);
    };

    worker.onmessage = (event: MessageEvent<ImportWorkerResponse>) => {
      const data = event.data;
      finish(data.ok ? { ok: true, value: data.value } : data);
    };
    // A worker failure must not surface as "import failed": fall back to the main thread first
    worker.onerror = () => finish(null);
    worker.onmessageerror = () => finish(null);

    try {
      worker.postMessage({ bytes, fileName });
    } catch {
      finish(null);
    }
  });
}
