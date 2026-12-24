import { MalwareDetectedError, scanBytesWithClamAv } from './clamav.js';
import { UiError } from './ui-errors.js';

/** A file from a client goes through the virus scan before a person of the firm receives it or relies on it. */
export async function requireCleanClientFile(bytes: Buffer): Promise<void> {
  try {
    await scanBytesWithClamAv(bytes, { host: process.env.CLAMAV_HOST ?? '127.0.0.1', port: Number(process.env.CLAMAV_PORT ?? 3310), timeoutMs: 20_000 });
  } catch (error) {
    if (error instanceof MalwareDetectedError)
      throw new UiError(400, 'gate.blocked', 'The virus scan refused this file. Do not open it. Send it back to the client.');
    throw new UiError(503, 'read.unavailable', 'The virus scan is not available, so the file stays closed. Try again shortly.');
  }
}
