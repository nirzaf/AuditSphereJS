import { arr, bool, guid, int, nullable, obj, oneOf, sha256, str, type Decoder } from '../../core/decode';

export const riskAction = oneOf('CREATE', 'BAND', 'OWNER', 'PARTNER_REVIEW');
export type RiskAction = ReturnType<typeof riskAction>;
const text = (length: number): Decoder<string> => (v, p) => {
  const result = str(length)(v, p);
  if (!result.trim() || result !== result.trim()) throw new Error(p + ': expected nonblank normalized text');
  return result;
};
const score: Decoder<number> = (v, p) => { const n = int(v,p); if (n < 1 || n > 3) throw new Error(p + ': expected score 1–3'); return n; };
export const revision: Decoder<string> = (v,p) => {
  if (typeof v !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(v)) throw new Error(p + ': invalid revision');
  return v;
};
const marker: Decoder<true> = (v,p) => { if (v !== true) throw new Error(p + ': invalid qualitative marker'); return v; };
export const originFields = obj({ area: text(200), assertion: text(100), description: text(4000), drivers: text(4000),
  significance: oneOf('NORMAL', 'SIGNIFICANT'), response: text(4000) });
export const bandFields = obj({ likelihood: score, magnitude: score, fraud: bool, rationale: text(4000), criticalEstimate: bool });
export const ownerFields = obj({ ownerUserId: guid });
export const reviewFields = obj({ note: text(4000) });
export const riskFields = (action: RiskAction) => ({CREATE: originFields, BAND: bandFields, OWNER: ownerFields, PARTNER_REVIEW: reviewFields})[action];
const gradeRank: Decoder<number> = (v,p) => { const r = int(v,p); if (r < 1 || r > 4) throw new Error(p + ': invalid rank'); return r; };
const grade = oneOf('ENGAGEMENT_PARTNER','AUDIT_MANAGER','AUDIT_SUPERVISOR','AUDIT_SENIOR','AUDIT_ASSOCIATE','AUDIT_JUNIOR');
const band = oneOf('GREEN', 'AMBER', 'RED');
const assessment = obj({ id: nullable(guid), likelihood: score, magnitude: score, fraud: bool, rationale: text(4000),
  criticalEstimate: bool, band, assessedByUserId: guid });
const clearance = obj({ id: nullable(guid), assessmentId: guid, partnerUserId: guid, note: text(4000) });
const owner = obj({ id: nullable(guid), assessmentId: guid, ownerUserId: guid, gradeAssignmentId: guid, grade, rank: gradeRank });
const factsFields = { riskId: nullable(guid), revision, origin: originFields, assessment: nullable(assessment),
  clearance: nullable(clearance), owner: nullable(owner) };
const factsShape = obj(factsFields);
type Facts = ReturnType<typeof factsShape>;
export function minimumOwnerRank(value: ReturnType<typeof band>): number { return { GREEN: 1, AMBER: 2, RED: 3 }[value]; }
function validateFacts(f: Facts, committed: boolean, p: string): void {
  if (f.revision === '0' || (committed && (!f.riskId || (f.assessment && !f.assessment.id) || (f.clearance && !f.clearance.id) || (f.owner && !f.owner.id))) ||
      (f.clearance && (f.assessment?.band !== 'RED' || f.clearance.assessmentId !== f.assessment.id || f.clearance.partnerUserId === f.assessment.assessedByUserId)) ||
      (f.owner && (!f.assessment || f.owner.assessmentId !== f.assessment.id || f.owner.rank < minimumOwnerRank(f.assessment.band) ||
          (f.assessment.band === 'RED' && !f.clearance?.id)))) throw new Error(p + ': inconsistent qualitative risk provenance');
}
const row = obj({ ...factsFields, canAssess: bool, canAssign: bool, canClear: bool });
const list = obj({ nativeQualitativeRisk: marker, engagementId: guid, canCreate: bool, items: arr(row, 100),
  owners: arr(obj({userId: guid, displayName: text(300), grade, rank: gradeRank}), 500) });
export type RiskItem = ReturnType<typeof row>;
export const decodeQualitativeRisks: Decoder<ReturnType<typeof list>> = (v,p) => {
  const x = list(v,p);
  if (new Set(x.items.map(i => i.riskId)).size !== x.items.length || new Set(x.owners.map(i => i.userId)).size !== x.owners.length)
    throw new Error(p + ': duplicate identity');
  for (const i of x.items) {
    validateFacts(i,true,p);
    if ((i.canAssess && !!i.assessment) || (i.canClear && (i.assessment?.band !== 'RED' || !!i.clearance)) ||
        (i.canAssign && (!i.assessment || !!i.owner || (i.assessment.band === 'RED' && !i.clearance))))
      throw new Error(p + ': contradictory action authority');
  }
  return x;
};
const previewShape = obj({ nativeQualitativeRisk: marker, engagementId: guid, requestId: guid, riskId: nullable(guid),
  action: riskAction, expectedRevision: revision, reviewBasis: sha256, requestHash: sha256, fields: (v: unknown) => v,
  before: nullable(factsShape), canProceed: marker, resultFacts: factsShape });
export const decodeQualitativePreview: Decoder<ReturnType<typeof previewShape>> = (v,p) => {
  const x = previewShape(v,p), f = x.resultFacts, prev = x.before;
  const fields = riskFields(x.action)(x.fields,p);
  validateFacts(f,false,p);
  if (prev) validateFacts(prev,true,p);
  if (f.riskId !== x.riskId || f.revision !== String(BigInt(x.expectedRevision)+1n) ||
      (x.action === 'CREATE' ? !!x.riskId || !!prev || x.expectedRevision !== '0' ||
        !matches(f.origin, fields) || !!f.assessment || !!f.clearance || !!f.owner :
        !prev || !x.riskId || prev.riskId !== x.riskId || prev.revision !== x.expectedRevision || !matches(f.origin, prev.origin)))
    throw new Error(p + ': mismatched qualitative preview identity');
  if (x.action === 'BAND' && (!f.assessment || f.assessment.id !== null || !!prev?.assessment || !!f.clearance || !!f.owner ||
        !matches(f.assessment,fields)) ||
      x.action === 'OWNER' && (!f.owner || f.owner.id !== null || !!prev?.owner || !matches(f.owner,fields) ||
        !same(f.assessment,prev?.assessment) || !same(f.clearance,prev?.clearance)) ||
      x.action === 'PARTNER_REVIEW' && (!f.clearance || f.clearance.id !== null || !!prev?.clearance ||
        !matches(f.clearance,fields) || !same(f.assessment,prev?.assessment) || !same(f.owner,prev?.owner)))
    throw new Error(p + ': mismatched qualitative event proof');
  return {...x, fields};
};
function same(a: unknown,b: unknown): boolean { return JSON.stringify(a) === JSON.stringify(b); }
export function matches(actual: object, expected: object): boolean {
  const a = actual as Record<string,unknown>;
  return Object.entries(expected).every(([key,value]) => a[key] === value);
}
const receipt = obj({ nativeQualitativeRisk: marker, engagementId: guid, riskId: guid, action: riskAction, requestId: guid,
  requestHash: sha256, actorUserId: guid, eventId: guid, revision });
export const decodeQualitativeLookup = obj({ found: bool, receipt: nullable(receipt) });
export type RiskReceipt = ReturnType<typeof receipt>;
