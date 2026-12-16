import { createHash, randomBytes } from 'node:crypto';

export const DIMENSION_SCHEMA_DIGEST_VERSION = 1;
export const DIMENSION_SCHEMA_TYPES = Object.freeze(['BRANCH', 'COST_CENTRE', 'DEPARTMENT', 'PROJECT', 'INTERCOMPANY_COUNTERPARTY']);
const MAX_LONG = 9223372036854775807n;
const EMPTY_ID = '00000000-0000-0000-0000-000000000000';
const MISSING = 'dimension-schema.';
export type DimensionSchemaIssue = Readonly<{ code: string; path: string }>;
export type DimensionSchemaValue = Readonly<{
  id: string; code: string; name: string; isActive: boolean; effectiveFrom: string; effectiveTo: string | null;
}>;
export type DimensionSchemaDefinition = Readonly<{
  id: string; dimensionType: string; code: string; name: string; isRequired: boolean; values: readonly DimensionSchemaValue[];
}>;
export type DimensionSchemaDraft = Readonly<{
  firmId: string; clientId: string; schemaId: string; revisionId: string; revision: bigint;
  baseRevisionId: string | null; definitions: readonly DimensionSchemaDefinition[];
}>;
export type DimensionSchemaRevision = DimensionSchemaDraft & Readonly<{ canonicalDigest: string }>;
export type DimensionSchemaValueDraftDto = Readonly<{
  code: string; name: string; effectiveFrom: string; effectiveTo: string | null; active: boolean; valueId?: string | null;
}>;
export type DimensionSchemaDefinitionDraftDto = Readonly<{
  dimensionType: string; code: string; name: string; required: boolean;
  values: readonly DimensionSchemaValueDraftDto[]; definitionId?: string | null;
}>;
export type DimensionSchemaDraftDto = Readonly<{
  clientId: string; baseRevisionRef: string | null; definitions: readonly DimensionSchemaDefinitionDraftDto[];
  draftRevisionRef?: string | null; impactAcknowledged?: boolean; expectedCanonicalDigest?: string | null;
}>;
export type DimensionSchemaResult = Readonly<{ value: DimensionSchemaRevision | null; issues: readonly DimensionSchemaIssue[] }>;
export type DimensionSchemaRevisionRecord = Readonly<{
  firmId: string; clientId: string; schemaId: string; id: string; revision: bigint; baseRevisionId: string | null;
  definitions: readonly DimensionSchemaDefinition[]; canonicalDigestVersion: number; canonicalDigest: string;
}>;

const issue = (code: string, path: string): DimensionSchemaIssue => Object.freeze({ code: MISSING + code, path });
const fail = (code: string, path: string): DimensionSchemaResult => result(null, [issue(code, path)]);
const result = (value: DimensionSchemaRevision | null, issues: DimensionSchemaIssue[]): DimensionSchemaResult =>
  Object.freeze({ value, issues: Object.freeze(issues) });
const uuid = (value: string) => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) && value !== EMPTY_ID;
const id = (value: string) => value.toLowerCase();
const optionalId = (value: string | null | undefined) => value == null ? null : id(value);
const trim = (value: string | null | undefined) => value?.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '') ?? '';
const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

// OrdinalIgnoreCase uses simple scalar casing, not locale ordering or full expanding folds.
export const upperOrdinal = (value: string) => Array.from(value, letter => {
  const upper = letter.toUpperCase();
  return Array.from(upper).length === 1 && !(letter.codePointAt(0)! > 0x7f && upper.codePointAt(0)! <= 0x7f) ? upper : letter;
}).join('');
const dimensionTypeOf = (value: string) => upperOrdinal(trim(value));
const date = (value: string) => {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

function digest(d: DimensionSchemaDraft): string {
  const hash = createHash('sha256');
  const append = (v: string) => { hash.update(String(Buffer.byteLength(v, 'utf8')) + ':' + v + '\n', 'utf8'); };
  for (const v of ['client-accounting-dimension-schema.v1', d.firmId, d.clientId, d.schemaId, d.revisionId,
    d.baseRevisionId ?? '<none>', String(d.revision), String(d.definitions.length)]) append(v);
  for (const def of d.definitions) {
    for (const v of [def.id, def.dimensionType, def.code, def.name, def.isRequired ? '1' : '0', String(def.values.length)]) append(v);
    for (const row of def.values)
      for (const v of [row.id, row.code, row.name, row.isActive ? '1' : '0', row.effectiveFrom, row.effectiveTo ?? '<open>']) append(v);
  }
  return hash.digest('hex');
}

export function createDimensionSchemaRevision(draft: DimensionSchemaDraft | null): DimensionSchemaResult {
  if (!draft) return fail('required', 'schema');
  const issues: DimensionSchemaIssue[] = [];
  const add = (code: string, path: string) => issues.push(issue(code, path));
  if (!uuid(draft.firmId)) add('scope.required', 'firmId');
  if (!uuid(draft.clientId)) add('scope.required', 'clientId');
  if (!uuid(draft.schemaId)) add('identity.required', 'schemaId');
  if (!uuid(draft.revisionId)) add('revision-identity.required', 'revisionId');
  if (typeof draft.revision !== 'bigint' || draft.revision < 1n || draft.revision > MAX_LONG) add('revision.invalid', 'revision');
  else if ((draft.revision === 1n) === (draft.baseRevisionId !== null) ||
    draft.baseRevisionId !== null && !uuid(draft.baseRevisionId)) add('base-revision.invalid', 'baseRevisionId');
  if (!Array.isArray(draft.definitions)) { add('definitions.required', 'definitions'); return result(null, issues); }

  const defs: DimensionSchemaDefinition[] = [];
  const defIds = new Set<string>(), valueIds = new Set<string>(), kinds = new Set<string>();
  const codesByType = new Map<string, Set<string>>();
  const checkText = (text: string, kind: string, field: string, max: number, path: string): void => {
    if (!text) add(kind + '.' + field + '.required', path);
    else if (text.length > max) add(kind + '.' + field + '.too-long', path);
  };
  let index = 0;
  for (const def of draft.definitions) {
    const path = 'definitions[' + index++ + ']';
    if (!def) { add('definition.required', path); continue; }
    if (!uuid(def.id)) add('definition.identity.required', path + '.id');
    else if (defIds.has(id(def.id))) add('definition.identity.duplicate', path + '.id');
    else defIds.add(id(def.id));
    const kind = dimensionTypeOf(def.dimensionType);
    if (!DIMENSION_SCHEMA_TYPES.includes(kind)) add('definition.type.unsupported', path + '.dimensionType');
    else if (kinds.has(kind)) add('definition.type.duplicate', path + '.dimensionType');
    else kinds.add(kind);
    const code = trim(def.code), name = trim(def.name);
    checkText(code, 'definition', 'code', 100, path + '.code');
    if (code && code.length <= 100) {
      const codes = codesByType.get(kind) ?? new Set<string>();
      if (codes.has(upperOrdinal(code))) add('definition.code.duplicate', path + '.code');
      codes.add(upperOrdinal(code));
      codesByType.set(kind, codes);
    }
    checkText(name, 'definition', 'name', 300, path + '.name');
    if (!Array.isArray(def.values)) { add('values.required', path + '.values'); continue; }
    const values: DimensionSchemaValue[] = [];
    const codes = new Set<string>();
    let vi = 0;
    for (const v of def.values) {
      const vp = path + '.values[' + vi++ + ']';
      if (!v) { add('value.required', vp); continue; }
      if (!uuid(v.id)) add('value.identity.required', vp + '.id');
      else if (valueIds.has(id(v.id))) add('value.identity.duplicate', vp + '.id');
      else valueIds.add(id(v.id));
      const code = trim(v.code), name = trim(v.name);
      checkText(code, 'value', 'code', 100, vp + '.code');
      if (code) {
        if (codes.has(upperOrdinal(code))) add('value.code.duplicate', vp + '.code');
        codes.add(upperOrdinal(code));
      }
      checkText(name, 'value', 'name', 300, vp + '.name');
      if (!date(v.effectiveFrom) || v.effectiveTo !== null && (!date(v.effectiveTo) || v.effectiveTo < v.effectiveFrom))
        add('value.effective-range.invalid', vp);
      if (uuid(v.id)) values.push(Object.freeze({ id: id(v.id), code, name, isActive: v.isActive,
        effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo }));
    }
    if (def.isRequired && def.values.length === 0) add('definition.required-values-missing', path + '.values');
    if (uuid(def.id)) defs.push(Object.freeze({ id: id(def.id), code, name, dimensionType: kind, isRequired: def.isRequired,
      values: Object.freeze(values.sort((a, b) => ordinal(a.id, b.id))) }));
  }
  if (issues.length) return result(null, issues);
  const exact: DimensionSchemaDraft = { firmId: id(draft.firmId), clientId: id(draft.clientId), schemaId: id(draft.schemaId),
    revisionId: id(draft.revisionId), revision: draft.revision, baseRevisionId: optionalId(draft.baseRevisionId),
    definitions: Object.freeze(defs.sort((a, b) => ordinal(a.id, b.id))) };
  return result(Object.freeze({ ...exact, canonicalDigest: digest(exact) }), []);
}

function stableMembers(current: DimensionSchemaRevision, prior: DimensionSchemaRevision) {
  const issues: DimensionSchemaIssue[] = [];
  const owners = (schema: DimensionSchemaRevision) =>
    new Map(schema.definitions.flatMap(d => d.values.map(v => [v.id, d.id] as const)));
  const currOwners = owners(current), priorOwners = owners(prior);
  const currentDefs = new Map(current.definitions.map(d => [d.id, d]));
  for (const d of prior.definitions) {
    const candidate = currentDefs.get(d.id);
    const base = 'definitions.' + d.id;
    if (!candidate) issues.push(issue('successor.definition-identity-missing', base));
    if (candidate && candidate.dimensionType !== d.dimensionType)
      issues.push(issue('successor.definition-type-changed', base + '.dimensionType'));
    for (const v of d.values)
      if (candidate ? currOwners.get(v.id) !== d.id : !currOwners.has(v.id))
        issues.push(issue('successor.value-identity-missing', base + '.values.' + v.id));
  }
  for (const [value, owner] of currOwners)
    if (priorOwners.has(value) && priorOwners.get(value) !== owner)
      issues.push(issue('successor.value-definition-changed', 'definitions.' + owner + '.values.' + value));
  return issues;
}

export function validateDimensionSchemaSuccessor(current: DimensionSchemaRevision, prior: DimensionSchemaRevision | null): readonly DimensionSchemaIssue[] {
  if (!prior) return Object.freeze([issue('base.required', 'baseRevision')]);
  const issues: DimensionSchemaIssue[] = [];
  if (current.firmId !== prior.firmId || current.clientId !== prior.clientId || current.schemaId !== prior.schemaId)
    issues.push(issue('successor.scope-or-lineage-mismatch', 'scope'));
  if (current.revisionId === prior.revisionId) issues.push(issue('successor.revision-identity-reused', 'revisionId'));
  if (current.baseRevisionId !== prior.revisionId) issues.push(issue('successor.base-mismatch', 'baseRevisionId'));
  if (prior.revision === MAX_LONG || current.revision !== prior.revision + 1n)
    issues.push(issue('successor.revision-invalid', 'revision'));
  return Object.freeze(issues.concat(stableMembers(current, prior)));
}
export function validateDimensionSchemaDraftEdit(current: DimensionSchemaRevision, prior: DimensionSchemaRevision | null): readonly DimensionSchemaIssue[] {
  if (!prior) return Object.freeze([issue('draft-edit.base-required', 'previousDraft')]);
  const keys = ['firmId', 'clientId', 'schemaId', 'revisionId', 'revision', 'baseRevisionId'] as const;
  const issues = keys.some(key => current[key] !== prior[key]) ? [issue('draft-edit.identity-mismatch', 'draft')] : [];
  return Object.freeze(issues.concat(stableMembers(current, prior)));
}

export function generatedId(): string {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = (bytes[6] & 15) | 112;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function buildDimensionSchemaSnapshot(firmId: string, request: DimensionSchemaDraftDto | null, schemaId: string,
  revisionId: string, revision: bigint, predecessor: DimensionSchemaRevision | null,
  draftBeingEdited: DimensionSchemaRevision | null = null, newId: () => string = generatedId): DimensionSchemaResult {
  if (!request) return fail('required', 'schema');
  if (!uuid(schemaId) || !uuid(revisionId) || typeof revision !== 'bigint' || revision < 1n || revision > MAX_LONG)
    return fail('identity.required', 'revision');
  const baseRef = optionalId(request.baseRevisionRef), draftRef = optionalId(request.draftRevisionRef);
  const firm = id(firmId), client = id(request.clientId), schema = id(schemaId), revisionKey = id(revisionId);
  if (!predecessor && baseRef !== null) return fail('base.unresolved', 'baseRevisionRef');
  if (predecessor) {
    if (baseRef !== predecessor.revisionId) return fail('base.reference-mismatch', 'baseRevisionRef');
    if (predecessor.firmId !== firm || predecessor.clientId !== client) return fail('base.scope-mismatch', 'baseRevisionRef');
    if (predecessor.schemaId !== schema) return fail('base.schema-mismatch', 'baseRevisionRef');
    if (predecessor.revision < 1n || predecessor.revision === MAX_LONG || predecessor.revision + 1n !== revision)
      return fail('base.revision-mismatch', 'revision');
    if (revisionKey === predecessor.revisionId) return fail('successor.identity-reused', 'revisionId');
  }
  if (!draftBeingEdited && draftRef !== null) return fail('draft.unresolved', 'draftRevisionRef');
  if (draftBeingEdited) {
    if (draftRef !== draftBeingEdited.revisionId || draftBeingEdited.firmId !== firm ||
      draftBeingEdited.clientId !== client || draftBeingEdited.schemaId !== schema || draftBeingEdited.revisionId !== revisionKey ||
      draftBeingEdited.revision !== revision || draftBeingEdited.baseRevisionId !== baseRef)
      return fail('draft.owner-or-lineage-mismatch', 'draftRevisionRef');
    if (draftBeingEdited.baseRevisionId === null ? predecessor !== null || baseRef !== null || revision !== 1n :
      !predecessor || predecessor.revisionId !== draftBeingEdited.baseRevisionId || draftBeingEdited.schemaId !== predecessor.schemaId ||
      predecessor.revision === MAX_LONG || draftBeingEdited.revision !== predecessor.revision + 1n)
      return fail('draft.base-mismatch', 'baseRevisionRef');
  }
  if (!Array.isArray(request.definitions)) return fail('definitions.required', 'definitions');
  if (request.definitions.length < 1 || request.definitions.length > DIMENSION_SCHEMA_TYPES.length)
    return fail('definitions.count-invalid', 'definitions');

  const prior = draftBeingEdited ?? predecessor;
  const issues: DimensionSchemaIssue[] = [];
  const definitions: DimensionSchemaDefinition[] = [];
  for (const def of request.definitions) {
    if (!def) { issues.push(issue('definition.required', 'definitions')); continue; }
    const type = dimensionTypeOf(def.dimensionType);
    const definitionRef = optionalId(def.definitionId);
    const old = prior?.definitions.find(d => d.id === definitionRef);
    if (definitionRef !== null && !old) issues.push(issue('definition.identity.not-in-base', 'definitions.' + definitionRef));
    if (old && old.dimensionType !== type)
      issues.push(issue('definition.identity.type-changed', 'definitions.' + old.id + '.dimensionType'));
    const base = 'definitions.' + type + '.values';
    if (!Array.isArray(def.values)) { issues.push(issue('values.required', base)); continue; }
    const values: DimensionSchemaValue[] = [];
    for (const v of def.values) {
      if (!v) { issues.push(issue('value.required', base)); continue; }
      const ref = optionalId(v.valueId);
      const priorValue = old?.values.find(x => x.id === ref);
      if (ref !== null && !priorValue) issues.push(issue('value.identity.not-in-definition', base + '.' + ref));
      values.push({ id: priorValue?.id ?? newId(), code: v.code, name: v.name, isActive: v.active,
        effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo });
    }
    definitions.push({ id: old?.id ?? newId(), dimensionType: type, code: def.code, name: def.name,
      isRequired: def.required, values });
  }
  if (issues.length) return result(null, issues);
  const built = createDimensionSchemaRevision({ firmId: firm, clientId: client, schemaId: schema, revisionId: revisionKey,
    revision, definitions, baseRevisionId: baseRef });
  if (!built.value) return built;
  if (draftBeingEdited) issues.push(...validateDimensionSchemaDraftEdit(built.value, draftBeingEdited));
  if (predecessor) issues.push(...validateDimensionSchemaSuccessor(built.value, predecessor));
  return issues.length ? result(null, issues) : built;
}

export function rehydrateDimensionSchema(record: DimensionSchemaRevisionRecord | null): DimensionSchemaResult {
  if (!record) return fail('persistence.required', 'revision');
  if (record.canonicalDigestVersion !== DIMENSION_SCHEMA_DIGEST_VERSION) return fail('digest.version.unsupported', 'canonicalDigestVersion');
  const built = createDimensionSchemaRevision({ ...record, revisionId: record.id });
  return !built.value || built.value.canonicalDigest === record.canonicalDigest ? built :
    fail('persistence.digest-mismatch', 'canonicalDigest');
}

export type DimensionSchemaSelection = Readonly<{ dimensionType: string; code: string }>;
export function validateDimensionSchemaSelections(schema: DimensionSchemaRevision, firmId: string, clientId: string,
  periodStart: string, periodEnd: string, postingDate: string,
  selections: readonly DimensionSchemaSelection[] | null): readonly DimensionSchemaIssue[] {
  const issues: DimensionSchemaIssue[] = [];
  if (id(firmId) !== schema.firmId || id(clientId) !== schema.clientId) issues.push(issue('scope.mismatch', 'scope'));
  if (!date(periodStart) || !date(periodEnd) || periodStart > periodEnd) issues.push(issue('period.invalid', 'period'));
  if (!date(postingDate) || postingDate < periodStart || postingDate > periodEnd)
    issues.push(issue('posting-date.out-of-period', 'postingDate'));
  if (!selections) return Object.freeze(issues.concat(issue('selections.required', 'selections')));
  const found = new Set<string>();
  for (const selection of selections) {
    if (!selection) { issues.push(issue('selection.required', 'selections')); continue; }
    const type = dimensionTypeOf(selection.dimensionType);
    if (!DIMENSION_SCHEMA_TYPES.includes(type)) {
      issues.push(issue('selection.type.unknown', 'selections.dimensionType')); continue;
    }
    const path = 'selections.' + type;
    if (found.has(type)) issues.push(issue('selection.scope.duplicate', path));
    found.add(type);
    const definition = schema.definitions.find(row => row.dimensionType === type);
    if (!definition) { issues.push(issue('selection.definition.unknown', path)); continue; }
    const code = trim(selection.code);
    if (!code) { issues.push(issue('selection.value.required', path + '.code')); continue; }
    const value = definition.values.find(row => upperOrdinal(row.code) === upperOrdinal(code));
    if (!value) issues.push(issue('selection.value.unknown', path + '.code'));
    else if (!value.isActive) issues.push(issue('selection.value.inactive', path + '.code'));
    else if (postingDate < value.effectiveFrom || value.effectiveTo !== null && postingDate > value.effectiveTo)
      issues.push(issue('selection.out-of-period', path + '.code'));
  }
  for (const def of schema.definitions)
    if (def.isRequired && !found.has(def.dimensionType)) issues.push(issue('selection.required', 'selections.' + def.dimensionType));
  return Object.freeze(issues);
}
