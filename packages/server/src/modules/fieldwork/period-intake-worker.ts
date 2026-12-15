import { parentPort, workerData } from 'node:worker_threads';
import { IntakeRefusal } from './period-intake.js';
import { parseIntakeFile } from './period-workbook.js';

const { name, bytes } = workerData as { name: string; bytes: ArrayBuffer };
try {
  const result = parseIntakeFile(name, Buffer.from(bytes));
  parentPort?.postMessage({ ok: true, result });
} catch (error) {
  if (!(error instanceof IntakeRefusal)) throw error;
  parentPort?.postMessage({ ok: false, reason: error.message });
}
