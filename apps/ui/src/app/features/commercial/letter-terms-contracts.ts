import { guidPattern } from '../../core/contracts';

export interface SignedPdfCandidate {
  id: string;
  fileName: string;
  sha256: string;
  uploadedAt: string;
  uploadedByUserId: string;
  verifiedByUserId: string | null;
  verifiedAt: string | null;
  verificationReason: string | null;
}

export type EditableTerms = { scope: string; deliverables: string; timeline: string | null; exclusions: string | null; dependencies: string | null };

export interface LetterTerms {
  editableTerms?: EditableTerms;
  status: 'NOT_GENERATED' | 'GENERATED' | 'PARTNER_AUTHORIZED' | 'DISPATCHED' | 'SIGNED_PDF_PENDING' | 'ACCEPTED' | 'STALE';
  documentId: string | null;
  documentSha256: string | null;
  authorizationEvidenceId: string | null;
  authorizedAt: string | null;
  dispatchRecordId: string | null;
  recipientName: string | null;
  recipientEmail: string | null;
  recipientAuthorityBasis: string | null;
  dispatchedAt: string | null;
  dispatchChannel: 'EMAIL' | 'SIGNED_LETTER' | 'IN_PERSON' | 'PHONE' | null;
  dispatchEvidenceReference: string | null;
  acceptanceEvidenceId: string | null;
  acceptedAt: string | null;
  channel: 'EMAIL' | 'SIGNED_LETTER' | 'IN_PERSON' | 'PHONE' | null;
  evidenceReference: string | null;
  blocker: string | null;
  canRecordAuthorization: boolean;
  canRecordDispatch: boolean;
  canRecordAcceptance: boolean;
  signedPdfEvidence: SignedPdfCandidate[] | null;
  canUploadSignedPdf: boolean;
  canVerifySignedPdf: boolean;
}

/** Shared strict decoder for the commercial document workspace and activation projection. */
export function decodeLetterTerms(value: unknown): LetterTerms {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Unsupported engagement terms state');
  const v = value as Record<string, unknown>;
  const nullableId = (x: unknown) => x === null || (typeof x === 'string' && guidPattern.test(x));
  const nullableText = (x: unknown, max: number) => x === null || (typeof x === 'string' && x.length <= max);
  const nullableInstant = (x: unknown) => x === null ||
    (typeof x === 'string' && Number.isFinite(Date.parse(x)));
  if (
    !['NOT_GENERATED', 'GENERATED', 'PARTNER_AUTHORIZED', 'DISPATCHED', 'SIGNED_PDF_PENDING', 'ACCEPTED', 'STALE'].includes(String(v['status'])) ||
    !['documentId', 'authorizationEvidenceId', 'dispatchRecordId', 'acceptanceEvidenceId'].every(k => nullableId(v[k])) ||
    !(v['documentSha256'] === null || (typeof v['documentSha256'] === 'string' && /^[a-f0-9]{64}$/i.test(v['documentSha256']))) ||
    !['authorizedAt', 'dispatchedAt', 'acceptedAt'].every(k => nullableInstant(v[k])) ||
    !['recipientName', 'recipientEmail', 'recipientAuthorityBasis', 'dispatchEvidenceReference', 'evidenceReference', 'blocker'].every(k =>
      nullableText(v[k], k === 'evidenceReference' || k === 'dispatchEvidenceReference' || k === 'blocker' ? 2000 : 1000)) ||
    !(v['channel'] === null || ['EMAIL', 'SIGNED_LETTER', 'IN_PERSON', 'PHONE'].includes(String(v['channel']))) ||
    !(v['dispatchChannel'] === null || ['EMAIL', 'SIGNED_LETTER', 'IN_PERSON', 'PHONE'].includes(String(v['dispatchChannel']))) ||
    !['canRecordAuthorization', 'canRecordDispatch', 'canRecordAcceptance', 'canUploadSignedPdf', 'canVerifySignedPdf'].every(k => typeof v[k] === 'boolean') ||
    !(v['signedPdfEvidence'] === null || v['signedPdfEvidence'] === undefined ||
      (Array.isArray(v['signedPdfEvidence']) && v['signedPdfEvidence'].length <= 20 &&
       v['signedPdfEvidence'].every((candidate: unknown) => {
         if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
         const c = candidate as Record<string, unknown>;
         return typeof c['id'] === 'string' && guidPattern.test(c['id']) &&
           typeof c['fileName'] === 'string' && c['fileName'].length > 0 && c['fileName'].length <= 255 &&
           typeof c['sha256'] === 'string' && /^[a-f0-9]{64}$/i.test(c['sha256']) &&
           typeof c['uploadedAt'] === 'string' && Number.isFinite(Date.parse(c['uploadedAt'])) &&
           typeof c['uploadedByUserId'] === 'string' && guidPattern.test(c['uploadedByUserId']) &&
           (c['verifiedByUserId'] === null || (typeof c['verifiedByUserId'] === 'string' && guidPattern.test(c['verifiedByUserId']))) &&
           (c['verifiedAt'] === null || (typeof c['verifiedAt'] === 'string' && Number.isFinite(Date.parse(c['verifiedAt'])))) &&
           (c['verificationReason'] === null || (typeof c['verificationReason'] === 'string' && c['verificationReason'].length <= 2000));
       })))
  ) throw new Error('Unsupported engagement terms state');
  if (v['editableTerms'] !== undefined) {
    const fields = v['editableTerms'] as Record<string, unknown>;
    if (v['status'] !== 'ACCEPTED' || !v['documentId'] || !v['documentSha256'] || !v['acceptanceEvidenceId'] ||
        !fields || typeof fields !== 'object' || Array.isArray(fields) ||
        !['scope', 'deliverables'].every(k => typeof fields[k] === 'string' && fields[k].trim() && fields[k].length <= 10000) ||
        !['timeline', 'exclusions', 'dependencies'].every(k => nullableText(fields[k], 10000)))
      throw new Error('Unsupported accepted terms');
  }
  return v as unknown as LetterTerms;
}
