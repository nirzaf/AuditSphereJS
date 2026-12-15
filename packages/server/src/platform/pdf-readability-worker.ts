import { parentPort, workerData } from 'node:worker_threads';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** Source ValidPdf: a %PDF- header and a document that opens unencrypted with at least one page. */
async function readable(bytes: Uint8Array): Promise<boolean> {
  if (bytes.length < 5 || Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') return false;
  const loadingTask = getDocument({ data: bytes, stopAtErrors: true, enableXfa: false, useSystemFonts: false, verbosity: 0 });
  try {
    const pdf = await loadingTask.promise;
    return pdf.numPages > 0;
  } catch {
    // An encrypted document asks for a password and is refused, as is any document that does not open.
    return false;
  } finally {
    await loadingTask.destroy();
  }
}

readable(new Uint8Array(workerData.bytes as ArrayBuffer)).then(
  result => parentPort?.postMessage({ readable: result }),
  () => parentPort?.postMessage({ readable: false }),
);
