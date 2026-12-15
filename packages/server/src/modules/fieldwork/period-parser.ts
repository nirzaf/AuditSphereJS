import { Worker } from 'node:worker_threads';
import { ServiceUnavailableException } from '@nestjs/common';
import { IntakeRefusal } from './period-intake.js';
import type { parseIntakeFile } from './period-workbook.js';

type ParsedUpload = ReturnType<typeof parseIntakeFile>;
type Result = { ok: true; result: ParsedUpload } | { ok: false; reason: string };
const unavailable = () => new ServiceUnavailableException('Trial-balance parsing is unavailable.');
let active = 0;

/** D29 bounds the parser lifetime. Refuse excess work before copying any upload bytes. */
export async function parsePeriodUpload(name: string, bytes: Uint8Array, signal?: AbortSignal): Promise<ParsedUpload> {
  if (bytes.byteLength > 25_000_000) throw new IntakeRefusal('Trial-balance upload exceeds the 25 MB intake limit.');
  if (signal?.aborted || active >= 2) throw unavailable();
  active++;
  try {
    const copy = new Uint8Array(bytes).buffer;
    const entry = import.meta.url.endsWith('.ts') ? './period-intake-worker.ts' : './period-intake-worker.js';
    const worker = new Worker(new URL(entry, import.meta.url), {
      workerData: { name, bytes: copy }, transferList: [copy], execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 384, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    });
    try {
      return await new Promise<ParsedUpload>((resolve, reject) => {
        const abort = () => finish(unavailable());
        const deadline = setTimeout(abort, 60_000);
        function finish(outcome: ParsedUpload | Error) {
          clearTimeout(deadline);
          signal?.removeEventListener('abort', abort);
          if (outcome instanceof Error) reject(outcome);
          else resolve(outcome);
        }
        worker.once('error', abort);
        worker.once('exit', abort);
        worker.once('message', (message: Result) => finish(message.ok ? message.result : new IntakeRefusal(message.reason)));
        signal?.addEventListener('abort', abort, { once: true });
      });
    } finally {
      await worker.terminate();
    }
  } finally {
    active--;
  }
}
