import { createHash, randomUUID } from 'node:crypto';

/** A one-page PDF that opens unencrypted; `label` changes its bytes. */
function syntheticPdf(label: string) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>',
    `<< /Length ${label.length + 2} >>\nstream\n% ${label}\nendstream`,
  ];
  const parts = ['%PDF-1.7\n'];
  const offsets: number[] = [];
  let length = Buffer.byteLength(parts[0]);
  for (let index = 0; index < objects.length; index++) {
    offsets.push(length);
    const object = `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
    parts.push(object);
    length += Buffer.byteLength(object);
  }
  const xref = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n', ...offsets.map(offset => `${offset.toString().padStart(10, '0')} 00000 n \n`)];
  parts.push(...xref, `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`);
  return Buffer.from(parts.join(''), 'ascii');
}

export function questionUpload(origin: string, client: string, cookie: string, token: string) {
  return async (code: string, revision = '0', requestId: string = randomUUID(), bytes: Buffer = syntheticPdf(code),
    filename = 'check.pdf', mediaType = 'application/pdf') => {
    const form = new FormData();
    form.set('requestId', requestId);
    form.set('generation', '1');
    form.set('evidenceRevision', revision);
    form.set('file', new Blob([new Uint8Array(bytes)], { type: mediaType }), filename);
    return fetch(`${origin}/api/ui/clients/${client}/acceptance/answers/${code}/evidence`, {
      method: 'POST', body: form, headers: { cookie, 'x-xsrf-token': token },
    });
  };
}

/** Seed prerequisite rows without exhausting the API's 20 uploads per minute. CE-001 uses real HTTP. */
export function prerequisiteEvidence(firmId: string, clientId: string, actorUserId: string, questionCode: string) {
  const content = new Uint8Array(syntheticPdf(questionCode));
  const contentSha256 = createHash('sha256').update(content).digest('hex');
  return {
    id: randomUUID(), firmId, clientId, actorUserId, bank: 'CE', questionCode, action: 'ATTACHED',
    generation: 1n, revision: 1n, requestId: randomUUID(), requestSha256: createHash('sha256').update(questionCode).digest('hex'),
    fileName: 'check.pdf', byteCount: content.length, content, contentSha256,
  };
}
