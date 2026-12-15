import { Worker } from 'node:worker_threads';
import { ServiceUnavailableException } from '@nestjs/common';

const READABILITY_TIMEOUT_MS = 10_000;

/**
 * Whether untrusted bytes are a readable, unencrypted PDF with at least one page (source ValidPdf). The PDF is parsed
 * away from the API event loop with a memory and time bound; an unavailable or stuck parser fails the request.
 */
export async function isReadablePdf(bytes: Uint8Array): Promise<boolean> {
  if (bytes.length < 5) return false;
  const copy = new Uint8Array(bytes).buffer;
  return new Promise<boolean>((resolve, reject) => {
    let settled = false;
    const worker = new Worker(new URL('./pdf-readability-worker.js', import.meta.url), {
      workerData: { bytes: copy }, transferList: [copy], execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    });
    const finish = (result: boolean | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      void worker.terminate();
      if (result instanceof Error) reject(result); else resolve(result);
    };
    const timeout = setTimeout(() => finish(new ServiceUnavailableException('PDF inspection exceeded its time limit.')), READABILITY_TIMEOUT_MS);
    worker.once('message', (message: { readable?: unknown }) => finish(message?.readable === true));
    worker.once('error', () => finish(new ServiceUnavailableException('PDF inspection is unavailable.')));
    worker.once('exit', code => finish(code === 0 ? false : new ServiceUnavailableException('PDF inspection stopped unexpectedly.')));
  });
}
