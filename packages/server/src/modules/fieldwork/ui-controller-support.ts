import type { StaffSessionActor } from '../../platform/staff-session.js';
import { staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError } from '../../platform/ui-errors.js';
import { maxLedgerBytes } from './ledger-csv.js';
import type { IntakeForm } from './period-ui.js';

export type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
export type Reply = { raw: import('node:http').ServerResponse; header(name: string, value: string): Reply };
export type Upload = Request & {
  isMultipart(): boolean;
  parts(options: { limits: Record<string, number> }): AsyncIterable<
    { type: 'field'; fieldname: string; value: unknown; valueTruncated?: boolean } |
    { type: 'file'; fieldname: string; filename: string; file: { truncated: boolean }; toBuffer(): Promise<Buffer> }
  >;
};
// The source transport ceiling is 25 MiB. Workbook and CSV parsers apply their smaller decimal byte limits.
export function guid(value: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) throw new UiError(404, 'not.found');
  return value.toLowerCase();
}

export function disconnectSignal(reply: Reply) {
  // IncomingMessage can close after a complete request body. Watch the response instead.
  const controller = new AbortController();
  const disconnect = () => {
    if (!reply.raw.writableFinished) controller.abort(new UiError(499, 'request.cancelled'));
  };
  if (reply.raw.destroyed) disconnect();
  else reply.raw.once('close', disconnect);
  controller.signal.throwIfAborted();
  return controller.signal;
}

export async function readUpload(request: Upload, reply: Reply, writing: boolean, ledger = false): Promise<IntakeForm> {
  const signal = disconnectSignal(reply);
  const transportLimit = ledger ? maxLedgerBytes : 25 * 1024 * 1024;
  const invalid = () => new UiError(400, 'request.invalid',
    ledger ? 'Choose a GL CSV file up to 10,000,000 bytes.' : 'Choose an Excel or CSV file up to 25 MB.');
  if (!request.isMultipart()) throw invalid();
  const fields = new Map<string, string>();
  const fieldLimit = (writing ? 3 : 0) + (ledger ? 0 : 1);
  let file: { filename: string; bytes: Buffer } | undefined;
  try {
    for await (const part of request.parts({ limits: { files: 1, fields: fieldLimit, parts: fieldLimit + 2, fileSize: transportLimit + 1, fieldSize: 128 } })) {
      if (part.type === 'file') {
        const bytes = await part.toBuffer();
        if (part.file.truncated || bytes.length > transportLimit) throw new UiError(413, 'request.too-large');
        if (file || part.fieldname !== 'file' || !bytes.length || !part.filename || part.filename.length > 255) throw invalid();
        file = { filename: part.filename, bytes };
      } else {
        const allowed = part.fieldname === 'bookId' ? !ledger : writing && ['reviewed', 'revision', 'fileSha256'].includes(part.fieldname);
        if (!allowed || fields.has(part.fieldname) ||
            part.valueTruncated || typeof part.value !== 'string') throw invalid();
        fields.set(part.fieldname, part.value);
      }
    }
  } catch (error) {
    if (error instanceof UiError) throw error;
    if (error instanceof Error && 'statusCode' in error && error.statusCode === 413) throw new UiError(413, 'request.too-large');
    throw invalid();
  }
  if (!file) throw invalid();
  return { ...file, signal, ...(fields.has('bookId') && { bookId: fields.get('bookId')! }), reviewed: fields.get('reviewed') ?? '', revision: fields.get('revision') ?? '', fileSha256: fields.get('fileSha256') ?? '' };
}

/** Every answer is private to the session, and the session must still be signed in once the read has finished. */
export async function respond<T>(request: Request, reply: Reply, operation: () => Promise<T>) {
  reply.header('cache-control', 'no-store');
  const result = await operation();
  await staffStillSignedIn(request, request.staffActor);
  return result;
}
