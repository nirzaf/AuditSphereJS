import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Decimal6 } from '../../platform/decimal6.js';
import { jsonText } from '../../platform/dotnet-json.js';
import { invalidPackage, type Schedules } from './package-request.js';

// System.Text.Json emits numeric(19,6) values as unquoted decimals and writes a UTC
// DateTimeOffset with a literal +00:00. Neither is a JavaScript floating-point value.
type Value = string | boolean | number | bigint | Decimal6 | Date | null | Value[] | { [key: string]: Value };
function encode(value: Value): string {
  if (value instanceof Decimal6) return value.toFixed();
  if (value instanceof Date) return JSON.stringify(value.toISOString().replace(/0+Z$/, 'Z').replace(/\.?Z$/, '+00:00'));
  if (typeof value === 'string') return jsonText(value);
  if (value === null || typeof value !== 'object') return String(value);
  if (Array.isArray(value)) return '[' + value.map(encode).join(',') + ']';
  return '{' + Object.entries(value).map(([key, item]) => jsonText(key) + ':' + encode(item)).join(',') + '}';
}
const hash = (value: Value) => createHash('sha256').update(encode(value)).digest('hex');
const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const movement = z.object({ id: z.uuid(), section: z.string(), description: z.string(), amount: z.string(),
  isNonCash: z.boolean(), activityCode: z.string(), calculationRole: z.string().nullable() });
const links = z.object({ links: z.array(z.object({ generalLedgerLineId: z.uuid(), transactionId: z.uuid(),
  sourceLineHash: z.string().regex(/^[a-f0-9]{64}$/), signedAmount: z.string() })) });
export const storedCash = z.object({ cashFlow: z.array(movement), movements: z.array(links),
  evidence: z.object({ effectIds: z.array(z.uuid()), assessmentId: z.uuid().nullable(),
    effectDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable() }) });

type Context = { id: string; clientId: string; engagementId: string; calculationHash: string; generation: bigint;
  actorId: string; currency: string; createdAt: Date; batchId: string | null;
  cashFlow: z.infer<typeof movement>[]; movements: z.infer<typeof links>[];
  effectIds: string[]; assessmentId: string | null };
export function cashDigests(p: Context, schedules?: Pick<Schedules, 'fxCashEffects' | 'fxCashAssessment'> | null) {
  const fx = schedules?.fxCashAssessment;
  const rows = schedules?.fxCashEffects ?? [];
  if (rows.length !== p.effectIds.length || !!fx !== !!p.assessmentId ||
    (p.batchId ? p.movements.length !== p.cashFlow.length : p.movements.length !== 0))
    throw invalidPackage('Cash source identities do not match the retained package.');
  // The review query orders movements by UUID. Keep each movement attached to its original links.
  const ordered = p.cashFlow.map((line, i) => ({ line, items: p.movements[i]?.links ?? [] }))
    .sort((a, b) => ordinal(a.line.id, b.line.id));
  const revision = { CalculationHash: p.calculationHash, Revision: 1, Generation: p.generation };
  let linkDigest = hash({ Version: 'cash-flow-link-digest.v2', PackageId: p.id, ...revision,
    Movements: ordered.map(({ line: m }) => ({ Section: m.section, Description: m.description,
      Amount: Decimal6.fromInput(m.amount), IsNonCash: m.isNonCash, ActivityCode: m.activityCode })),
    Links: ordered.flatMap(({ items }, index) => [...items].sort((a, b) => ordinal(a.generalLedgerLineId, b.generalLedgerLineId))
      .map(l => ({ Movement: index, GeneralLedgerLineId: l.generalLedgerLineId, GeneralLedgerTransactionId: l.transactionId,
        SourceImportBatchId: p.batchId, SourceLineHash: l.sourceLineHash, SignedAmount: Decimal6.fromInput(l.signedAmount),
        Currency: p.currency, CreatedByUserId: p.actorId }))) });
  if (ordered.some(({ line }) => line.calculationRole))
    linkDigest = hash({ Version: 'cash-flow-link-digest.v3.calculation-role', Base: linkDigest,
      Roles: ordered.map(({ line }) => ({ Id: line.id, Role: line.calculationRole })) });
  const effects = rows.map((e, i) => ({ Id: p.effectIds[i], CurrencyPair: e.currencyPair.toUpperCase(),
    Amount: Decimal6.fromInput(e.amount), Currency: p.currency, EvidenceReference: e.evidenceReference }))
    .sort((a, b) => ordinal(a.CurrencyPair, b.CurrencyPair) || ordinal(a.EvidenceReference, b.EvidenceReference) || ordinal(a.Id, b.Id));
  const assessment = fx ? { State: fx.state, EvidenceReference: fx.evidenceReference, Rationale: fx.rationale } : null;
  const effectDigest = assessment ? hash({ Version: 'cash-flow-fx-assessment.v1', PackageId: p.id,
    ClientId: p.clientId, EngagementId: p.engagementId, ...revision, ...assessment,
    Effects: effects.map(({ Id: _, ...facts }) => facts) }) : null;
  if (assessment || effects.length)
    linkDigest = hash({ Version: 'cash-flow-link-digest.v3.fx-assessment', Base: linkDigest,
      FxAssessment: assessment ? { Id: p.assessmentId, ...assessment, EffectDigest: effectDigest,
        AssessedByUserId: p.actorId, AssessedAt: p.createdAt } : null, FxEffects: effects });
  return { linkDigest, effectDigest };
}
