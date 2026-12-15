import { parentPort, workerData } from 'node:worker_threads';
import { LedgerRefusal, parseLedgerCsv } from './ledger-csv.js';
import { IntakeRefusal } from './period-intake.js';
import { parseIntakeFile } from './period-workbook.js';

const { kind, name, bytes } = workerData as { kind: 'Trial-balance' | 'General ledger'; name: string; bytes: ArrayBuffer };
try {
  const result = kind === 'General ledger' ? parseLedgerCsv(name, new Uint8Array(bytes)) : parseIntakeFile(name, Buffer.from(bytes));
  parentPort?.postMessage({ ok: true, result });
} catch (error) {
  if (!(error instanceof IntakeRefusal || error instanceof LedgerRefusal)) throw error;
  parentPort?.postMessage({ ok: false, reason: error.message });
}
