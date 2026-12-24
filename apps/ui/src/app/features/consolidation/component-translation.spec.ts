import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api } from '../../core/api';
import type { Decoder } from '../../core/decode';
import { ComponentTranslation } from './component-translation';

const scopeId = '11111111-1111-4111-8111-111111111111', componentId = '22222222-2222-4222-8222-222222222222';
const id = '33333333-3333-4333-8333-333333333333', digest = 'd'.repeat(64);
const basis = { scopeId, componentId, packDigest: 'a'.repeat(64), groupRevision: 3, fromCurrency: 'QAR', toCurrency: 'USD' };
const line = { id, taxonomyCode: 'CAP', amount: '0.000000', sourceLineReference: 'ROW-1', purpose: 'HISTORICAL' };
const rate = { purpose: line.purpose, rateDate: '2025-11-01', rate: '0.250000' };
const zero = '0.000000';
const draft = { ...basis, status: 'DRAFT', opening: null, lines: [{ ...line, section: 'EQUITY' }], rates: [rate] };
const result = { ...basis, version: 'INITIAL_EXTERNAL_TRANSLATION_V1', closingRate: '0.274725', closingDate: '2026-06-30',
  policyId: scopeId, setId: componentId, equityDifference: zero, profitDifference: zero, openingReserve: zero,
  reserveMovement: zero, closingReserve: zero, translatedTotal: zero, functionalTotal: zero,
  lines: [{ ...line, ...rate, section: 'EQUITY', observationId: id, evidence: 'Issue', translated: zero, atClosing: zero, difference: zero }] };
const submitted = { status: 'SUBMITTED', digest, result, canApprove: true, createdByUserId: id, createdAt: '2026-07-01T12:00:00Z',
  approvedByUserId: null, approvedAt: null };

function setup(raw: unknown, openingRunHash: string | null = null) {
  const command = vi.fn();
  let decode!: Decoder<unknown>;
  const data = signal<unknown>(null);
  const resource = (_url: unknown, decoder: Decoder<unknown>) => {
    decode = decoder;
    return { data, error: () => '', loading: () => false };
  };
  TestBed.configureTestingModule({ imports: [ComponentTranslation], providers: [{ provide: Api, useValue: { resource, command } }] });
  const fixture = TestBed.createComponent(ComponentTranslation);
  fixture.componentRef.setInput('scope', { id: scopeId, reportingCurrency: 'USD', groupRevision: 3, openingRunHash, priorScopeVersionId: openingRunHash ? id : null });
  fixture.componentRef.setInput('pin', { id: componentId, packageHash: basis.packDigest, currency: 'QAR' });
  fixture.componentRef.setInput('blocked', false);
  fixture.componentRef.setInput('canPrepare', true);
  data.set(decode(raw, 'workspace'));
  fixture.detectChanges();
  return { panel: fixture.componentInstance, command, decode, fixture };
}

describe('component translation', () => {
  afterEach(() => TestBed.resetTestingModule());
  it('requires the approved prior run and exact zero opening for carried translations', () => {
    const carried = { ...result, version: 'ZERO_OPENING_TRANSLATION_V1', openingRunHash: digest };
    const { decode } = setup({ ...submitted, result: carried }, digest);
    for (const invalid of [result, { ...carried, openingRunHash: 'b'.repeat(64) },
      { ...carried, openingReserve: '0.000001' }, { ...carried, version: result.version }])
      expect(() => decode({ ...submitted, result: invalid }, 'workspace')).toThrow();
  });
  it('checks the prior scope, component and closing reserve before review', () => {
    const source = { scopeId: id, componentId: id, digest, closingReserve: zero };
    const carried = { ...result, version: 'ZERO_OPENING_TRANSLATION_V1', openingRunHash: digest, openingSource: source };
    const { decode } = setup({ ...submitted, result: carried }, digest);
    for (const patch of [{ scopeId }, { componentId }, { closingReserve: '0.000001' }, { digest: 'incomplete' }])
      expect(() => decode({ ...submitted, result: { ...carried, openingSource: { ...source, ...patch } } }, 'workspace')).toThrow();
  });
  it('rejects unrelated, duplicated and inconsistent retained evidence', () => {
    const { decode } = setup(draft);
    for (const value of [{ ...draft, groupRevision: 4 }, { ...draft, lines: [draft.lines[0], draft.lines[0]] },
      { ...draft, packDigest: digest }, { ...submitted, status: 'APPROVED' }, { ...submitted, approvedByUserId: id }])
      expect(() => decode(value, 'workspace')).toThrow();
  });
  it('requires approved dates and refuses a preview with changed source amounts', async () => {
    const { panel, command } = setup(draft);
    const data = panel.workspace.data();
    if (data?.status !== 'DRAFT') throw new Error('Expected draft');
    panel.edit(id, 'evidence', 'Issue');
    panel.edit(id, 'rateKey', 'TRANSACTION/2025-11-01');
    await panel.calculate(data);
    expect(command).not.toHaveBeenCalled();
    panel.edit(id, 'rateKey', 'HISTORICAL/' + rate.rateDate);
    command.mockResolvedValue({ ok: true, value: { status: 'PREVIEW', digest,
      result: { ...result, lines: [{ ...result.lines[0], amount: '1.000000' }] } } });
    await panel.calculate(data);
    expect(panel.receipt()).toBeNull();
    expect(panel.cmd.failed()).toBe(true);
  });
  it('distinguishes equal same-day rates by purpose and clears acknowledgement on a switch', async () => {
    const income = { ...line, taxonomyCode: 'SALES', section: 'INCOME', purpose: 'AVERAGE' };
    const average = { ...rate, purpose: 'AVERAGE' };
    const transaction = { ...rate, purpose: 'TRANSACTION' };
    const { panel, command } = setup({ ...draft, lines: [income], rates: [average, transaction] });
    const data = panel.workspace.data();
    if (data?.status !== 'DRAFT') throw new Error('Expected draft');
    panel.edit(id, 'evidence', 'Issue');
    panel.edit(id, 'rateKey', 'TRANSACTION/' + rate.rateDate);
    expect(panel.selections()).toEqual([{ lineId: id, evidence: 'Issue', rateDate: rate.rateDate, purpose: 'TRANSACTION' }]);
    const lines = [{ ...result.lines[0], ...income, section: 'INCOME', ...average }];
    command.mockResolvedValue({ ok: true, value: { status: 'PREVIEW', digest, result: { ...result, lines } } });
    await panel.calculate(data);
    expect(panel.receipt()).toBeNull();
    panel.edit(id, 'rateKey', 'AVERAGE/' + rate.rateDate);
    expect(panel.selections()).toEqual([{ lineId: id, evidence: 'Issue', rateDate: rate.rateDate }]);
    await panel.calculate(data);
    expect(panel.receipt()?.digest).toBe(digest);
    panel.acknowledged.set(digest);
    panel.edit(id, 'rateKey', 'TRANSACTION/' + rate.rateDate);
    expect(panel.receipt()).toBeNull();
    expect(panel.acknowledged()).toBe('');
  });
  it('carries a prior reserve only with the result placed in equity and leaves unchanged equity without a rate', async () => {
    const opening = { reserve: '-222.500000', closingDate: '2026-06-30', closingRate: '0.250000',
      result: { functional: '-200.000000', translated: '-50.000000' },
      equity: [{ taxonomyCode: 'CAP', section: 'EQUITY', functional: '0.000000', translated: '0.000000' },
        { taxonomyCode: 'FV', section: 'OCI', functional: '-4.000000', translated: '-1.000000' }] };
    const retained = { ...line, id: componentId, taxonomyCode: 'RE', section: 'EQUITY', sourceLineReference: 'ROW-2' };
    const { panel, command, fixture } = setup({ ...draft, opening, lines: [draft.lines[0], retained] }, digest);
    const root: HTMLElement = fixture.nativeElement;
    expect(root.textContent).toContain('Translation reserve -222.500000 USD');
    expect([...root.querySelectorAll('select')].length).toBe(4);
    const data = panel.workspace.data();
    if (data?.status !== 'DRAFT') throw new Error('Expected draft');
    expect(panel.selections()).toEqual([]);
    await panel.calculate(data);
    expect(command, 'the prior result needs a line and an explanation').not.toHaveBeenCalled();
    panel.place('resultLineId', componentId);
    panel.place('evidence', ' Closing entry ');
    panel.edit(componentId, 'rateKey', 'HISTORICAL/' + rate.rateDate);
    await panel.calculate(data);
    expect(command, 'a rate without evidence is incomplete').not.toHaveBeenCalled();
    panel.edit(componentId, 'evidence', 'Dividend');
    const carriedLine = { ...result.lines[0], purpose: 'OPENING', evidence: null, openingAmount: zero, openingTranslated: zero, movement: zero };
    const moved = { ...result.lines[0], ...retained, evidence: 'Dividend', openingAmount: '-200.000000', openingTranslated: '-50.000000', movement: '200.000000' };
    const carried = { ...result, version: 'CARRIED_OPENING_TRANSLATION_V1', openingRunHash: digest, openingReserve: opening.reserve,
      openingSource: { scopeId: id, componentId: id, digest, closingReserve: opening.reserve }, openingDifference: zero,
      openingChoice: { resultLineId: componentId, evidence: 'Closing entry' }, lines: [carriedLine, moved] };
    command.mockResolvedValue({ ok: true, value: { status: 'PREVIEW', digest, result: carried } });
    await panel.calculate(data);
    expect(command.mock.calls[0]?.[1]).toEqual({ expectedGroupRevision: 3, expectedPackDigest: basis.packDigest,
      selections: [{ lineId: componentId, rateDate: rate.rateDate, evidence: 'Dividend' }],
      opening: { resultLineId: componentId, evidence: 'Closing entry' } });
    fixture.detectChanges();
    expect(panel.receipt()?.digest).toBe(digest);
    expect(root.textContent).toContain('Carried from the prior period');
    expect(root.textContent).toContain('Prior result in RE');
    panel.place('ociLineId', componentId);
    expect(panel.receipt()).toBeNull();
  });
  it('refuses a carried reserve that differs from the approved prior component', () => {
    const carried = { ...result, version: 'CARRIED_OPENING_TRANSLATION_V1', openingRunHash: digest, openingReserve: '-1.000000',
      openingChoice: { evidence: 'None' }, openingSource: { scopeId: id, componentId: id, digest, closingReserve: '-1.000000' } };
    const { decode } = setup({ ...submitted, result: carried }, digest);
    for (const patch of [{ openingReserve: '-2.000000' }, { openingReserve: zero }, { version: 'ZERO_OPENING_TRANSLATION_V1' },
      { openingSource: undefined }, { openingChoice: undefined }])
      expect(() => decode({ ...submitted, result: { ...carried, ...patch } }, 'workspace')).toThrow();
  });
  it('blocks self-review even if consent is set', async () => {
    const { panel, command } = setup({ ...submitted, canApprove: false });
    panel.acknowledged.set(digest);
    await panel.confirm(panel.receipt()!);
    expect(command).not.toHaveBeenCalled();
  });
  it('requires exact consent and locks after a mismatched approval receipt', async () => {
    const { panel, command } = setup(submitted);
    panel.acknowledged.set(basis.packDigest);
    await panel.confirm(panel.receipt()!);
    expect(command).not.toHaveBeenCalled();
    command.mockResolvedValue({ ok: true, value: basis.packDigest });
    panel.acknowledged.set(digest);
    await panel.confirm(panel.receipt()!);
    expect(panel.cmd.uncertain()).toBe(true);
    panel.acknowledged.set(digest);
    await panel.confirm(panel.receipt()!);
    expect(command).toHaveBeenCalledTimes(1);
  });
});
