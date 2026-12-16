import assert from 'node:assert/strict';
import { test } from 'bun:test';
import {
  buildDimensionSchemaSnapshot, createDimensionSchemaRevision, rehydrateDimensionSchema,
  validateDimensionSchemaSelections, validateDimensionSchemaSuccessor,
} from '../src/modules/fieldwork/client-schema-revision.js';
import type { DimensionSchemaDraft, DimensionSchemaDraftDto, DimensionSchemaResult } from '../src/modules/fieldwork/client-schema-revision.js';

const guid = (i: number) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
const [firmId, clientId, schemaId, revisionId, branchId, qaId] = [1, 2, 3, 4, 5, 6].map(guid);
const qa = { id: qaId, code: 'QA', name: 'Doha 📘', isActive: true, effectiveFrom: '2024-02-29', effectiveTo: null };
const branch = { id: branchId, dimensionType: ' branch ', code: ' Br ', name: 'فرع', isRequired: true, values: [qa] };
const draft: DimensionSchemaDraft = { firmId, clientId, schemaId, revisionId, revision: 1n, baseRevisionId: null, definitions: [branch] };
const build = (r: DimensionSchemaResult) => {
  assert.deepEqual(r.issues, []);
  assert.ok(r.value);
  return r.value;
};

test('canonical dimension digest uses scoped GUIDs, UTF-8 framing, original casing and immutable snapshots', () => {
  const v = { ...qa };
  const snapshot = build(createDimensionSchemaRevision({ ...draft, definitions: [{ ...branch, values: [v] }] }));
  assert.equal(snapshot.canonicalDigest, '52ea72f87d83eb92f04ebfeb3df3db18271ee093395ccd986febb6d27fe5446f');
  v.code = 'MUTATED';
  assert.equal(snapshot.definitions[0].values[0].code, 'QA');
  assert.equal(snapshot.definitions[0].code, 'Br');
  assert.ok(Object.isFrozen(snapshot.definitions[0].values[0]));
  assert.ok(Object.isFrozen(snapshot.definitions[0].values));
  const another = { ...branch, id: guid(15), dimensionType: 'PROJECT', name: 'Project', values: [] , isRequired: false };
  const anotherValue = { ...qa, id: guid(16), code: 'US' };
  const left = build(createDimensionSchemaRevision({ ...draft, definitions: [{ ...branch, values: [qa, anotherValue] }, another] }));
  const right = build(createDimensionSchemaRevision({ ...draft, definitions: [another, { ...branch, values: [anotherValue, qa] }] }));
  assert.equal(left.canonicalDigest, right.canonicalDigest);
  assert.notEqual(left.canonicalDigest, snapshot.canonicalDigest);
});

test('schema rejects duplicate types and value codes, missing required values and invalid DateOnly ranges', () => {
  const invalid = createDimensionSchemaRevision({ ...draft, definitions: [
    { ...branch, values: [qa, { ...qa, id: guid(9), code: 'qA', effectiveFrom: '2023-02-29' }] },
    { ...branch, id: guid(10), values: [] },
    { ...branch, id: guid(11), dimensionType: 'unsupported', values: [] },
  ] });
  assert.equal(invalid.value, null);
  assert.ok(invalid.issues.some(i => i.code === 'dimension-schema.value.effective-range.invalid' && i.path === 'definitions[0].values[1]'));
  for (const issue of ['definition.type.duplicate', 'value.code.duplicate', 'definition.type.unsupported', 'definition.required-values-missing'])
    assert.ok(invalid.issues.some(i => i.code === 'dimension-schema.' + issue));
});

test('draft save allocates identities, edit and publish preserve them, successors retain them', () => {
  const parsed = { code: 'QA', name: 'Doha', active: true, effectiveFrom: '2024-01-01', effectiveTo: null };
  const request: DimensionSchemaDraftDto = { clientId, baseRevisionRef: null,
    definitions: [{ dimensionType: 'BRANCH', code: 'B', name: 'Branch', required: true, values: [parsed] }] };
  let next = 30;
  const inserted = build(buildDimensionSchemaSnapshot(firmId, request, schemaId, revisionId, 1n, null, null, () => guid(next++)));
  const savedDefinition = inserted.definitions[0], savedValue = savedDefinition.values[0];
  const edit = { ...request, draftRevisionRef: revisionId, definitions: [{
    ...request.definitions[0], definitionId: savedDefinition.id,
    values: [{ ...parsed, code: 'DOH', valueId: savedValue.id }],
  }] };
  const edited = build(buildDimensionSchemaSnapshot(firmId, edit, schemaId, revisionId, 1n, null, inserted, () => { throw new Error('no allocation'); }));
  const published = build(buildDimensionSchemaSnapshot(firmId, edit, schemaId, revisionId, 1n, null, edited, () => { throw new Error('no allocation'); }));
  assert.equal(edited.canonicalDigest, published.canonicalDigest);
  assert.equal(published.definitions[0].values[0].id, savedValue.id);
  assert.equal(published.definitions[0].values[0].code, 'DOH');
  const nextDraft = { ...edit, draftRevisionRef: null, baseRevisionRef: revisionId };
  const successor = build(buildDimensionSchemaSnapshot(firmId, nextDraft, schemaId, guid(100), 2n, published, null,
    () => { throw new Error('no allocation'); }));
  assert.deepEqual(validateDimensionSchemaSuccessor(successor, published), []);
  assert.equal(successor.baseRevisionId, revisionId);
  assert.notEqual(successor.canonicalDigest, published.canonicalDigest);
  const replaced = buildDimensionSchemaSnapshot(firmId, { ...nextDraft, definitions: [{
    ...nextDraft.definitions[0], values: [parsed],
  }] }, schemaId, guid(100), 2n, published, null, () => guid(99));
  assert.equal(replaced.issues[0]?.code, 'dimension-schema.successor.value-identity-missing');
  assert.equal(buildDimensionSchemaSnapshot(guid(88), nextDraft, schemaId, guid(100), 2n, published).issues[0]?.code,
    'dimension-schema.base.scope-mismatch');
  const wrongMember = { ...edit, definitions: [{ ...edit.definitions[0], values: [{ ...parsed, valueId: guid(99) }] }] };
  assert.equal(buildDimensionSchemaSnapshot(firmId, wrongMember, schemaId, revisionId, 1n, null, inserted).issues[0]?.code,
    'dimension-schema.value.identity.not-in-definition');
});

test('rehydration refuses unknown digest versions and bit-for-bit evidence disagreement', () => {
  const known = build(createDimensionSchemaRevision(draft));
  const record = { ...known, id: revisionId, canonicalDigestVersion: 1 };
  assert.deepEqual(build(rehydrateDimensionSchema(record)), known);
  assert.equal(rehydrateDimensionSchema({ ...record, canonicalDigestVersion: 2 }).issues[0]?.code, 'dimension-schema.digest.version.unsupported');
  assert.equal(rehydrateDimensionSchema({ ...record, canonicalDigest: known.canonicalDigest.toUpperCase() }).issues[0]?.code,
    'dimension-schema.persistence.digest-mismatch');
  assert.equal(rehydrateDimensionSchema({ ...record, definitions: [{ ...branch, name: 'Changed' }] }).issues[0]?.code,
    'dimension-schema.persistence.digest-mismatch');
});

test('selections require exact owner and active code, compare case-insensitively, and use inclusive dates', () => {
  const schema = build(createDimensionSchemaRevision({ ...draft, definitions: [{ ...branch,
    values: [{ ...qa, effectiveTo: '2024-02-29' }] }] }));
  assert.deepEqual(validateDimensionSchemaSelections(schema, firmId, clientId, '2024-01-01', '2024-12-31', '2024-02-29',
    [{ dimensionType: 'branch', code: 'qa' }]), []);
  assert.equal(validateDimensionSchemaSelections(schema, firmId, clientId, '2024-01-01', '2024-12-31', '2024-03-01',
    [{ dimensionType: 'BRANCH', code: 'QA' }])[0]?.code, 'dimension-schema.selection.out-of-period');
  assert.deepEqual(validateDimensionSchemaSelections(schema, firmId, guid(99), '2024-01-01', '2024-12-31', '2024-02-29', [])
    .map(i => i.code), ['dimension-schema.scope.mismatch', 'dimension-schema.selection.required']);
});
