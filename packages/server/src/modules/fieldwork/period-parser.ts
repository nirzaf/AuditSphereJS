import { Worker } from 'node:worker_threads';
import { ServiceUnavailableException } from '@nestjs/common';
import { IntakeRefusal } from './period-intake.js';
import { LedgerRefusal, maxLedgerBytes, type LedgerFile } from './ledger-csv.js';
import type { parseIntakeFile } from './period-workbook.js';

type ParsedUpload = ReturnType<typeof parseIntakeFile>;
type Result<T> = { ok: true; result: T } | { ok: false; reason: string };
let active = 0;

export async function parsePeriodUpload(name: string, bytes: Uint8Array, signal?: AbortSignal): Promise<ParsedUpload> {
  if (bytes.byteLength > 25_000_000) throw new IntakeRefusal('Trial-balance upload exceeds the 25 MB intake limit.');
  return parseInWorker<ParsedUpload>('Trial-balance', name, bytes, signal);
}

export async function parseLedgerUpload(name: string, bytes: Uint8Array, signal?: AbortSignal): Promise<LedgerFile> {
  if (bytes.byteLength > maxLedgerBytes) throw new LedgerRefusal('Choose a GL CSV file up to 10,000,000 bytes.');
  return parseInWorker<LedgerFile>('General ledger', name, bytes, signal);
}

/** D29 bounds the parser lifetime. Share two slots across all interactive accounting uploads. */
async function parseInWorker<T>(kind: 'Trial-balance' | 'General ledger', name: string, bytes: Uint8Array, signal?: AbortSignal) {
  const unavailable = () => new ServiceUnavailableException(kind + ' parsing is unavailable.');
  const Refusal = kind === 'Trial-balance' ? IntakeRefusal : LedgerRefusal;
  if (signal?.aborted || active >= 2) throw unavailable();
  active++;
  try {
    const copy = new Uint8Array(bytes).buffer;
    const entry = import.meta.url.endsWith('.ts') ? './period-intake-worker.ts' : './period-intake-worker.js';
    const worker = new Worker(new URL(entry, import.meta.url), {
      workerData: { kind, name, bytes: copy }, transferList: [copy], execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 384, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    });
    try {
      return await new Promise<T>((resolve, reject) => {
        const abort = () => finish(unavailable());
        const deadline = setTimeout(abort, 60_000);
        function finish(outcome: T | Error) {
          clearTimeout(deadline);
          signal?.removeEventListener('abort', abort);
          if (outcome instanceof Error) reject(outcome);
          else resolve(outcome);
        }
        worker.once('error', abort);
        worker.once('exit', abort);
        worker.once('message', (message: Result<T>) => finish(message.ok ? message.result : new Refusal(message.reason)));
        signal?.addEventListener('abort', abort, { once: true });
      });
    } finally {
      await worker.terminate();
    }
  } finally {
    active--;
  }
}
