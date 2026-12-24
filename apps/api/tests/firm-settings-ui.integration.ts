import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { settingRevision } from '../../../tests/factories/firm-settings.js';
import { photograph, uiBrowser } from './ui-browser.js';
import { withYearlyClient } from './yearly-engagement-fixture.js';

type Overrides = Record<string, string>;
type View = { categories: { category: string; canApprove: boolean; canApproveEngagement: boolean; scopes: { scopeKey: string; version: number; overrides: Overrides }[] }[];
  history: { category: string; scopeKey: string; version: number; waiting: boolean; reason: string; approvedBy: string; overrides: Overrides }[]; engagement: { name: string } | null };

test('[D33] settings change in the application within the limits of the requirements, with history, and take effect without a restart', { timeout: 290_000 }, () => withYearlyClient(async firm => {
  const { server, db, ok, failure, firmId, partner, colleague, finance, administrator, origin } = firm;
  const read = async (person = partner, query = ''): Promise<View> => ok(await person.get(`settings${query}`));
  const change = (category: string, version: number, overrides: Overrides, place: { serviceRoute?: string; engagementId?: string } = {}) =>
    ({ category, version, overrides, serviceRoute: null, engagementId: null, ...place });
  const approve = (person: typeof partner, changes: unknown[], more: object = {}) => person.post('settings/approvals', { changes, effectiveFrom: null, reason: 'Agreed in the partner meeting', approved: true, ...more });
  const scopeOf = (view: View, category: string, scopeKey = 'FIRM') => view.categories.find(item => item.category === category)!.scopes.find(item => item.scopeKey === scopeKey)!;

  // Partners and administrators read. Each group of settings has its own approver.
  await failure(await finance.get('settings'), 403, 'scope.denied');
  await failure(await finance.get('settings/firm-setup'), 403, 'scope.denied');
  assert.deepEqual((await read()).categories.map(item => [item.category, item.canApprove]), [['MATERIALITY', true], ['QUALITY', true], ['PLANNING', true], ['SECURITY', false]]);
  assert.deepEqual((await read(administrator)).categories.map(item => item.canApprove), [false, false, false, true]);
  await failure(await approve(partner, [change('SECURITY', 0, { staffSessionHours: '4' })]), 403, 'scope.denied');
  await failure(await approve(administrator, [change('QUALITY', 0, { keepYears: '12' })]), 403, 'scope.denied');
  await failure(await approve(finance, [change('QUALITY', 0, { keepYears: '12' })]), 403, 'scope.denied');

  // Outside the requirements, malformed, unknown, at the wrong level, upside down or dated back: refused, and nothing is saved.
  for (const wrong of [
    change('MATERIALITY', 0, { performanceMax: '75.0001' }), change('MATERIALITY', 0, { performanceMin: '49.9999' }), change('MATERIALITY', 0, { trivialMax: '1e1' }),
    change('MATERIALITY', 0, { performanceMin: '70', performanceMax: '60' }), change('MATERIALITY', 0, { unknown: '1' }), change('QUALITY', 0, { fileTargetDays: '61' }), change('QUALITY', 0, { fileTargetDays: '0' }),
    change('QUALITY', 0, { keepYears: '9' }), change('QUALITY', 0, { reviewerBreakYears: '1' }), change('QUALITY', 0, { feeSharePercent: '7.5' }), change('QUALITY', 0, { feeSharePercent: '-1' }),
    change('QUALITY', 0, { keepYears: '12' }, { serviceRoute: 'FinancialStatementAudit' }), change('PLANNING', 0, {}, { serviceRoute: 'Unknown' }), change('NOTHING', 0, {}),
  ]) await failure(await approve(partner, [wrong]), 400, 'request.invalid');
  for (const wrong of [{ approved: false }, { reason: ' no ' }, { effectiveFrom: '2020-01-01' }, { effectiveFrom: 'soon' }, { extra: 1 }])
    await failure(await approve(partner, [change('QUALITY', 0, { keepYears: '12' })], wrong), 400, 'request.invalid');
  await failure(await approve(partner, [change('QUALITY', 0, {}), change('QUALITY', 0, {})]), 400, 'request.invalid');
  await failure(await approve(partner, [change('QUALITY', 3, { keepYears: '12' })]), 409, 'revision.stale');
  // One refused set stops the others of the same approval.
  await failure(await approve(partner, [change('PLANNING', 0, { reminderDays: '10' }), change('QUALITY', 0, { keepYears: '9' })]), 400, 'request.invalid');
  assert.equal(await db.firmSettingRevision.count(), 0);

  // The firm, then one service. The two together must still make sense.
  await ok(await approve(partner, [change('MATERIALITY', 0, { performanceMax: '70.00' }), change('PLANNING', 0, { minFieldworkDays: '20', weeklyHours: '48' })]));
  await failure(await approve(partner, [change('MATERIALITY', 0, { performanceMin: '72' }, { serviceRoute: 'FinancialStatementAudit' })]), 400, 'request.invalid');
  await ok(await approve(colleague, [change('MATERIALITY', 0, { performanceMin: '60' }, { serviceRoute: 'FinancialStatementAudit' })]));
  // The colleague's service would end up above the firm's highest value.
  await failure(await approve(partner, [change('MATERIALITY', 1, { performanceMax: '55' })]), 400, 'request.invalid');
  let view = await read();
  assert.deepEqual([scopeOf(view, 'MATERIALITY'), scopeOf(view, 'MATERIALITY', 'SERVICE:FinancialStatementAudit')],
    [{ scopeKey: 'FIRM', version: 1, overrides: { performanceMax: '70' } }, { scopeKey: 'SERVICE:FinancialStatementAudit', version: 1, overrides: { performanceMin: '60' } }]);
  assert.equal(view.history[0]!.approvedBy, 'Casey Colleague');
  // The same values again record nothing.
  await ok(await approve(partner, [change('MATERIALITY', 1, { performanceMax: '70' })]));
  assert.equal(await db.firmSettingRevision.count(), 3);

  // One engagement: its Engagement Partner only.
  const { engagementId } = await firm.year('2026-01-01', '2026-12-31');
  const place = { engagementId };
  await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: partner.id, grade: 'ENGAGEMENT_PARTNER', effectiveFrom: new Date('2020-01-01'), assignedBy: administrator.id } });
  await failure(await approve(colleague, [change('MATERIALITY', 0, { performanceMax: '65' }, place)]), 403, 'scope.denied');
  await failure(await administrator.get(`settings?engagementId=${engagementId}`), 403, 'scope.denied');
  await failure(await partner.get('settings?engagementId=1'), 400, 'request.invalid');
  await failure(await partner.get(`settings?engagementId=${randomUUID()}`), 403, 'scope.denied');
  await failure(await approve(partner, [change('MATERIALITY', 0, { performanceMax: '59' }, place)]), 400, 'request.invalid');
  await failure(await approve(partner, [change('SECURITY', 0, { staffSessionHours: '2' }, place)]), 403, 'scope.denied');
  await ok(await approve(partner, [change('MATERIALITY', 0, { performanceMax: '65' }, place), change('QUALITY', 0, { fileTargetDays: '30' }, place)]));
  const plan = await ok(await partner.get(`engagements/${engagementId}/audit-plan`));
  assert.deepEqual([plan.performanceMin, plan.performanceMax], ['60.000000', '65.000000']);
  assert.ok(await db.auditEvent.findFirst({ where: { engagementId, action: 'ENGAGEMENT_SETTINGS_APPROVED' } }));

  // Sign-in rules follow at once, and a later start waits.
  const lasts = async () => { const now = new Date(); return ((await server.createStaffSession(partner.id, now)).expiresAt.getTime() - now.getTime()) / 3_600_000; };
  assert.equal(await lasts(), 8);
  await ok(await approve(administrator, [change('SECURITY', 0, { staffSessionHours: '4' })]));
  assert.equal(await lasts(), 4);
  const nextMonth = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  await ok(await approve(administrator, [change('SECURITY', 1, { staffSessionHours: '2' })], { effectiveFrom: nextMonth }));
  assert.equal(await lasts(), 4);
  view = await read(administrator);
  assert.deepEqual([view.history[0]!.waiting, scopeOf(view, 'SECURITY')], [true, { scopeKey: 'FIRM', version: 2, overrides: { staffSessionHours: '4' } }]);
  // A newer approval replaces the waiting one. Going back to the recommended values is an approval too.
  await ok(await approve(administrator, [change('SECURITY', 2, {})]));
  assert.equal(await lasts(), 8);
  await ok(await approve(administrator, [change('SECURITY', 3, { staffSessionHours: '4' })]));
  assert.equal(await lasts(), 4);
  assert.equal(await db.securityEvent.count({ where: { action: 'FIRM_SETTINGS_APPROVED' } }), await db.firmSettingRevision.count());

  // The planning rule of the firm reaches the resource plan.
  await failure(await partner.post('practice/resources/profiles', { userId: finance.id, department: 'Audit', skills: null, weeklyCapacityMinutes: 49 * 60, targetUtilizationPercent: '80' }), 400, 'resource.invalid');

  // The database keeps the same limits, the order of versions and the history, for its owner too.
  const direct = (category: string, version: number, overrides: Overrides, more: object = {}, scopeKey = 'FIRM') =>
    db.firmSettingRevision.create({ data: { ...settingRevision(firmId, category, version, partner.id, overrides, scopeKey), ...more } });
  await assert.rejects(direct('QUALITY', 1, { fileTargetDays: '61' }), /outside the limits of the requirements/);
  await assert.rejects(direct('QUALITY', 1, { keepYears: '9' }), /outside the limits of the requirements/);
  await assert.rejects(direct('QUALITY', 1, { keepYears: '12' }, {}, 'SERVICE:FinancialStatementAudit'), /is not allowed here/);
  await assert.rejects(direct('QUALITY', 1, { somethingElse: '1' }), /is not allowed here/);
  await assert.rejects(direct('OTHER', 1, {}), /Unknown settings/);
  await assert.rejects(direct('QUALITY', 5, {}), /follow each other/);
  await assert.rejects(direct('QUALITY', 1, {}, { effectiveFrom: new Date(Date.now() - 86_400_000) }), /firm_setting_not_backdated/);
  await assert.rejects(direct('QUALITY', 1, {}, {}, `ENGAGEMENT:${randomUUID()}`), /another firm/);
  await assert.rejects(db.firmSettingRevision.updateMany({ data: { reason: 'Another reason' } }), /never changed/);
  await assert.rejects(db.firmSettingRevision.deleteMany(), /never changed/);

  // The checklist of the firm follows what is filled in.
  const setup = async () => new Map((await ok(await partner.get('settings/firm-setup'))).items.map((item: { code: string; done: boolean }) => [item.code, item.done]));
  const before = await setup();
  assert.deepEqual(['LETTERHEAD', 'DATA_PLACE', 'PORTAL_TERMS', 'QUALITY_PARTNER', 'SECOND_PARTNER', 'SECOND_ADMINISTRATOR', 'CERTIFICATE_AUTHORITY', 'REPORT_SIGNER', 'FINANCE_PROFILE', 'MICROSOFT_365', 'EMAIL'].map(code => before.get(code)),
    [true, true, false, false, true, false, false, false, true, false, false]);
  await db.roleGrant.create({ data: { userId: colleague.id, capability: 'EQR_DECIDE', firmId, grantedBy: administrator.id, reason: 'Quality Partner' } });
  assert.equal((await setup()).get('QUALITY_PARTNER'), true);

  const browser = await uiBrowser(origin);
  if (!browser) return;
  try {
    const { sessionToken } = await server.createStaffSession(partner.id);
    const { page, problems } = await browser.open([
      { name: 'auditsphere_session', value: sessionToken, url: origin, httpOnly: true, sameSite: 'Lax' },
      { name: 'XSRF-TOKEN', value: server.staffXsrfToken(sessionToken), url: origin, sameSite: 'Lax' },
    ]);
    await page.goto(origin + '/ui/app/administration/settings');
    await page.getByText('Nobody confirms their own access rights in the quarterly review.').waitFor();
    await photograph(page, 'settings-centre', problems);
    await page.locator('summary', { hasText: 'Materiality' }).click();
    await page.getByText('Now 70 % (Whole firm). Recommended 75. Limits 50 to 75.').waitFor();
    await page.getByLabel('Find a setting').fill('kept');
    await page.getByRole('textbox', { name: 'How long audit files are kept' }).fill('9');
    const approveBox = page.getByRole('region', { name: 'Changes to approve' }).first();
    await approveBox.getByText('9 years').waitFor();
    const submit = async () => { await page.getByLabel('Reason', { exact: true }).fill('A client contract asks for more'); await page.getByLabel('I checked the changes and approve them.').check(); await page.getByRole('button', { name: 'Approve', exact: true }).click(); };
    await submit();
    await page.getByText('How long audit files are kept must be from 10 to 50 years.').waitFor();
    await page.getByRole('textbox', { name: 'How long audit files are kept' }).fill('12');
    await submit();
    await page.getByText('Approved. The settings apply now.').waitFor();
    await page.getByText('Now 12 years (Whole firm). Recommended 10. Limits 10 to 50.').waitFor();
    await page.getByRole('heading', { name: 'History' }).scrollIntoViewIfNeeded();
    await photograph(page, 'settings-history', problems);
    // Export, change, and bring the exported values back.
    const [saved] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export settings' }).click()]);
    const file = JSON.parse(await readFile((await saved.path())!, 'utf8'));
    assert.deepEqual(file.sets.map((set: { category: string; scopeKey: string }) => `${set.category} ${set.scopeKey}`).sort(), ['MATERIALITY FIRM', 'MATERIALITY SERVICE:FinancialStatementAudit', 'PLANNING FIRM', 'QUALITY FIRM', 'SECURITY FIRM']);
    assert.ok(!JSON.stringify(file).includes(engagementId) && !JSON.stringify(file).includes(partner.id));
    await ok(await approve(partner, [change('QUALITY', 1, { keepYears: '20' })]));
    await page.reload();
    await page.getByLabel('Find a setting').fill('kept');
    await page.getByText('Now 20 years').waitFor();
    await page.getByLabel('Import settings').setInputFiles({ name: 'settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
    await page.getByText('Review the imported values below, then approve them.').waitFor();
    await submit();
    await page.getByText('Now 12 years (Whole firm).').waitFor();
    // Back to an earlier version.
    await page.getByLabel('Find a setting').fill('quality');
    await page.getByRole('button', { name: 'Use the values of Quality and audit files, Whole firm, version 2' }).click();
    await submit();
    await page.getByText('Now 20 years (Whole firm).').waitFor();
    assert.equal((await db.firmSettingRevision.findFirstOrThrow({ where: { category: 'QUALITY', scopeKey: 'FIRM' }, orderBy: { version: 'desc' } })).version, 4);
    await page.setViewportSize({ width: 390, height: 844 });
    await photograph(page, 'settings-phone', problems);
    await page.goto(origin + `/ui/app/administration/settings?engagementId=${engagementId}`);
    await page.getByText('Now 65 % (Gulf Trading WLL').waitFor();
    assert.deepEqual(problems.filter(problem => !problem.includes('400')), []);
  } finally { await browser.close(); }
}));
