import { test } from 'node:test';
import assert from 'node:assert/strict';
import { photograph, uiBrowser } from './ui-browser.js';
import { withYearlyClient } from './yearly-engagement-fixture.js';

test('[AC-08] an administrator records staff grades before anybody can lead an engagement', { timeout: 280_000 }, () => withYearlyClient(async firm => {
  const { server, db, ok, failure, firmId, partner, colleague, finance, administrator, origin } = firm;
  const url = 'administration/staff-grades', at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10), today = at(0);
  type People = { userId: string; name: string; grades: string[]; history: { grade: string; from: string; until: string | null; version: number; recordedBy: string }[] }[];
  const people = async (): Promise<People> => (await ok(await administrator.get(url))).people;
  const person = async (id: string) => (await people()).find(item => item.userId === id)!;
  const record = (id: string, grade: string | null, from: string, version: number, more: object = {}) => administrator.post(url, { userId: id, grade, from, version, reviewed: true, ...more });

  for (const other of [partner, finance]) {
    await failure(await other.get(url), 403, 'scope.denied');
    await failure(await other.post(url, { userId: colleague.id, grade: 'ENGAGEMENT_PARTNER', from: today, version: 0, reviewed: true }), 403, 'scope.denied');
  }
  // Administrators lead no engagement. A grade needs the role that goes with it.
  assert.deepEqual((await people()).map(item => [item.name, item.grades.includes('ENGAGEMENT_PARTNER'), item.history.length]).sort(),
    [['Casey Colleague', true, 0], ['Chris Checker', false, 0], ['Fay Finance', false, 0], ['Pat Partner', true, 0]]);
  const staff = await firm.staff('Sam Staff', 'PREPARER', ['ENGAGEMENT_READ']);
  for (const [id, grade, from, version, more] of [
    [administrator.id, 'ENGAGEMENT_PARTNER', today, 0], [staff.id, 'ENGAGEMENT_PARTNER', today, 0], [staff.id, 'AUDIT_MANAGER', today, 0], [partner.id, 'ENGAGEMENT_PARTNER', at(-1), 0], [partner.id, null, today, 0],
  ] as [string, string | null, string, number, object?][]) await failure(await record(id, grade, from, version, more), 400, 'staff-grade.refused');
  await failure(await record(partner.id, 'DIRECTOR', today, 0), 400, 'request.invalid');
  await failure(await record(partner.id, 'ENGAGEMENT_PARTNER', today, 0, { reviewed: false }), 400, 'request.invalid');
  await failure(await record(partner.id, 'ENGAGEMENT_PARTNER', today, 1), 409, 'revision.stale');
  assert.equal(await db.practiceStaffGradeAssignment.count(), 0);

  const browser = await uiBrowser(origin);
  if (browser) try {
    const { sessionToken } = await server.createStaffSession(administrator.id);
    const { page, problems } = await browser.open([
      { name: 'auditsphere_session', value: sessionToken, url: origin, httpOnly: true, sameSite: 'Lax' },
      { name: 'XSRF-TOKEN', value: server.staffXsrfToken(sessionToken), url: origin, sameSite: 'Lax' },
    ]);
    await page.goto(origin + '/ui/app/administration/users');
    const grades = page.locator('audit-staff-grades');
    await grades.getByLabel('Person', { exact: true }).selectOption({ label: 'Sam Staff, sam@pat.example' });
    await grades.getByText('To make this person an Engagement Partner, assign the Partner role first.').waitFor();
    await grades.getByLabel('Person', { exact: true }).selectOption({ label: 'Pat Partner, pat@pat.example' });
    await grades.getByLabel('New grade').selectOption('ENGAGEMENT_PARTNER');
    await grades.getByLabel('I checked the qualification of this person.').check();
    await grades.getByRole('button', { name: 'Record the grade' }).click();
    await grades.getByText('Recorded for Pat Partner.').waitFor();
    await grades.getByRole('row', { name: /Pat Partner Engagement Partner/ }).waitFor();
    await grades.scrollIntoViewIfNeeded();
    await photograph(page, 'staff-grades', problems);
    assert.deepEqual(problems, []);
  } finally { await browser.close(); } else await ok(await record(partner.id, 'ENGAGEMENT_PARTNER', today, 0));

  assert.deepEqual((await person(partner.id)).history.map(({ grade, from, until, version, recordedBy }) => [grade, from, until, version, recordedBy]), [['ENGAGEMENT_PARTNER', today, null, 1, 'Ada Admin']]);
  assert.deepEqual((await ok(await partner.get('settings/firm-setup'))).items.find((item: { code: string }) => item.code === 'STAFF_GRADES'), { code: 'STAFF_GRADES', done: true });
  // With it the Partner leads the engagement: they approve its own rules.
  const { engagementId } = await firm.year('2026-01-01', '2026-12-31');
  const own = (version: number, performanceMax: string) => partner.post('settings/approvals', { changes: [{ category: 'MATERIALITY', serviceRoute: null, engagementId, version, overrides: { performanceMax } }], effectiveFrom: null, reason: 'Rules of this engagement', approved: true });
  await ok(await own(0, '70'));

  // The same grade again, or a day the present grade already covers, is refused. A later change ends the present one that day.
  await failure(await record(partner.id, 'ENGAGEMENT_PARTNER', at(5), 1), 400, 'staff-grade.refused');
  await failure(await record(partner.id, null, today, 1), 400, 'staff-grade.refused');
  await ok(await record(partner.id, null, at(30), 1));
  assert.deepEqual((await person(partner.id)).history.map(({ from, until, version }) => [from, until, version]), [[today, at(30), 2]]);
  await ok(await own(1, '65'));
  await failure(await record(partner.id, 'AUDIT_MANAGER', at(10), 2), 400, 'staff-grade.refused');
  await ok(await record(partner.id, 'AUDIT_MANAGER', at(40), 2));
  assert.deepEqual((await person(partner.id)).history.map(row => [row.grade, row.from, row.until]), [['AUDIT_MANAGER', at(40), null], ['ENGAGEMENT_PARTNER', today, at(30)]]);
  assert.deepEqual((await db.securityEvent.findMany({ where: { action: { startsWith: 'STAFF_GRADE' } }, orderBy: { createdAt: 'asc' } })).map(row => row.action), ['STAFF_GRADE_RECORDED', 'STAFF_GRADE_ENDED', 'STAFF_GRADE_RECORDED']);
  assert.equal(await db.practiceStaffGradeAssignment.count({ where: { firmId } }), 2);
}));
