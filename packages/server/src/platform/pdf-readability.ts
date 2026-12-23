import { Worker } from 'node:worker_threads';
import { ServiceUnavailableException } from '@nestjs/common';
import { IMAGE_DECODING_UNAVAILABLE, imageDecoder } from './image-decoder.js';

const READABILITY_TIMEOUT_MS = 10_000;

/**
 * Whether untrusted bytes are a readable, unencrypted PDF with at least one page (source ValidPdf). The PDF is parsed
 * away from the API event loop with a memory and time bound; an unavailable or stuck parser fails the request.
 */
export async function isReadablePdf(bytes: Uint8Array): Promise<boolean> {
  return inspectReadability(bytes, 'pdf');
}

export async function inspectReadability(bytes: Uint8Array, format: 'pdf' | 'pdf-admission' | 'doc' | 'doc-admission' | 'jpeg' | 'png' | 'docx' | 'docx-admission' | 'jpeg-admission' | 'png-admission'): Promise<boolean> {
  if (bytes.length < 5) return false;
  if (/^(jpeg|png)/.test(format) && !imageDecoder()) throw new ServiceUnavailableException(IMAGE_DECODING_UNAVAILABLE);
  const copy = new Uint8Array(bytes).buffer;
  return new Promise<boolean>((resolve, reject) => {
    let settled = false;
    const worker = new Worker(new URL(format === 'pdf' || format === 'pdf-admission' ? './pdf-readability-worker.js' : './evidence-readability-worker.js', import.meta.url), {
      workerData: { bytes: copy, format }, transferList: [copy], execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    });
    const finish = (result: boolean | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      void worker.terminate();
      if (result instanceof Error) reject(result); else resolve(result);
    };
    const timeout = setTimeout(() => finish(new ServiceUnavailableException('Document inspection exceeded its time limit.')), READABILITY_TIMEOUT_MS);
    worker.once('message', (message: { readable?: unknown }) => finish(message?.readable === true));
    worker.once('error', () => finish(new ServiceUnavailableException('Document inspection is unavailable.')));
    worker.once('exit', code => finish(code === 0 ? false : new ServiceUnavailableException('Document inspection stopped unexpectedly.')));
  });
}
