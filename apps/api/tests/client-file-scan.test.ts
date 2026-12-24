import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { requireCleanClientFile } from '../../../packages/server/src/platform/client-file-scan.js';
import { TEST_VIRUS, virusScanner } from './evidence-storage-fixture.js';

const refusal = (status: number, text: RegExp) => (error: { getStatus: () => number; getResponse: () => { message: string } }) =>
  error.getStatus() === status && text.test(error.getResponse().message);

test('[D33] a file from a client opens only after a clean virus scan', async () => {
  const scanner = await virusScanner();
  try {
    // Larger than one part of the scan, with the test virus after the first part.
    const large = Buffer.alloc(200_000, 'a');
    await requireCleanClientFile(large);
    await assert.rejects(requireCleanClientFile(Buffer.concat([large, Buffer.from(TEST_VIRUS)])), refusal(400, /Do not open it/));
    const port = process.env.CLAMAV_PORT;
    process.env.CLAMAV_PORT = '1';
    try { await assert.rejects(requireCleanClientFile(large), refusal(503, /stays closed/)); } finally { process.env.CLAMAV_PORT = port; }
  } finally { await scanner.close(); }
});
