import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startSigningProvider } from '../../../packages/server/tests/signing-provider.js';
import { readyForReport } from './audit-report-fixture.js';
import { photograph, uiBrowser } from './ui-browser.js';
import { withYearlyClient } from './yearly-engagement-fixture.js';

test('[AC-30] [R23-D06] in live use the Partner signs the report with a provider certificate; before that the paper original counts', { timeout: 280_000 }, () => withYearlyClient(async firm => {
  const { server, db, ok, failure, firmId, partner, colleague, finance, administrator, origin } = firm;
  const { embedPdfContainer, reportSigningDer } = await import('../../../packages/server/dist/platform/report-signing.js');
  const { addPdfSignatureField } = await import('../../../packages/server/dist/platform/pdf-signature-field.js');
  const provider = await startSigningProvider(reportSigningDer);
  const before = { required: process.env.REPORT_SIGNING_REQUIRED, context: process.env.ENTRA_SIGNING_AUTH_CONTEXT };
  try {
    provider.issue('partner', 'Pat Partner');
    const { engagementId } = await firm.year('2026-01-01', '2026-12-31');
    const opinion = await readyForReport(firm, engagementId);
    const today = server.AccountingDate.fromDohaInstant(new Date()).toISO(), settings = 'commercial-settings/report-signing';
    const signing = async () => (await ok(await partner.get(`engagements/${engagementId}/completion`))).reportSigning;
    const approvals = () => db.auditReportSignatureApproval.count({ where: { engagementId } });
    const confirmIdentity = (minutesAgo: number) => db.staffSession.updateMany({ data: { identityConfirmedAt: new Date(Date.now() - minutesAgo * 60_000) } });
    assert.deepEqual([(await signing()).method, (await signing()).ready], ['IMAGE', true]);

    // Live use without a certificate: an image is not enough. The Partner records the signed and stamped paper original.
    process.env.REPORT_SIGNING_REQUIRED = 'true';
    let status = await signing();
    assert.deepEqual([status.method, status.required, status.ready], ['PAPER_ORIGINAL', true, false]);
    assert.match(status.message, /name and registry number/);
    const sign = `deliverables/${opinion.id}/sign`, paper = { reportDate: today, paperOriginal: { signedAndStamped: true, reference: 'Safe 2, folder Gulf Trading 2026' } };
    await failure(await partner.post(sign, { reportDate: today }), 409, 'state.conflict');
    await failure(await partner.post(sign, paper), 400, 'identity.confirmation-required');
    await confirmIdentity(16);
    await failure(await partner.post(sign, paper), 400, 'identity.confirmation-required');
    await confirmIdentity(1);
    await failure(await partner.post(sign, paper), 400, 'report-signing.signer-missing');

    // The Partner records their own registry number; another person confirms it.
    const person = { name: 'Pat Partner', registryNumber: 'TEST-REG-1', certificate: null };
    for (const other of [finance, administrator]) await failure(await other.post(`${settings}/signers`, person), 403, 'scope.denied');
    await failure(await finance.get(settings), 403, 'scope.denied');
    for (const wrong of [{ name: ' ' }, { registryNumber: '' }, { certificate: undefined }, { userId: colleague.id }]) await failure(await partner.post(`${settings}/signers`, { ...person, ...wrong }), 400, 'request.invalid');
    const withoutCertificate = (await ok(await partner.post(`${settings}/signers`, person))).value.id;
    await failure(await partner.post(`${settings}/signers/${withoutCertificate}/confirm`, { compared: true }), 403, 'scope.denied');
    await failure(await partner.post(sign, paper), 400, 'report-signing.signer-missing');
    await ok(await administrator.post(`${settings}/signers/${withoutCertificate}/confirm`, { compared: true }));
    status = await signing();
    assert.deepEqual([status.ready, /Multi-factor/.test(status.message)], [false, true]);
    process.env.ENTRA_SIGNING_AUTH_CONTEXT = 'c1';
    assert.equal((await signing()).ready, true);
    for (const wrong of [{ signedAndStamped: false, reference: 'Safe 2, folder' }, { signedAndStamped: true, reference: 'S' }]) await failure(await partner.post(sign, { reportDate: today, paperOriginal: wrong }), 400, 'request.invalid');
    const browser = await uiBrowser(origin);
    assert.ok(browser, 'This suite needs Chromium');
    try {
      const open = async (person: string, path: string) => {
        const { sessionToken } = await server.createStaffSession(person);
        const view = await browser.open([{ name: 'auditsphere_session', value: sessionToken, url: origin, httpOnly: true, sameSite: 'Lax' }, { name: 'XSRF-TOKEN', value: server.staffXsrfToken(sessionToken), url: origin, sameSite: 'Lax' }]);
        await view.page.goto(origin + path);
        return view;
      };
      const { page, problems } = await open(partner.id, `/ui/app/engagements/${engagementId}/completion`);
      await confirmIdentity(1);
      const panel = page.locator('audit-report-signing');
      await panel.getByLabel('Where the paper original is kept').fill('Safe 2, folder Gulf Trading 2026');
      await panel.getByLabel(/I signed and stamped/).check();
      await photograph(page, 'report-signing-paper', problems);
      await panel.getByRole('button', { name: 'Record the paper original' }).click();
      await panel.waitFor({ state: 'detached' });
      const approval = await db.auditReportSignatureApproval.findFirstOrThrow({ where: { engagementId } });
      assert.deepEqual([approval.signatureMethod, approval.signerId, approval.paperOriginal, approval.certificateEvidence], ['PAPER_ORIGINAL', withoutCertificate, 'Safe 2, folder Gulf Trading 2026', null]);
      assert.match((await ok(await partner.get(`deliverables/${opinion.id}/signature`))).message, /paper original is the legal copy: Safe 2/);

      // A firm-wide Partner accepts the provider; the Partner records the certificate; the first confirmation makes it mandatory.
      const accept = { certificate: Buffer.from(provider.ca.raw).toString('base64'), basis: 'ACCEPTED_BY_COUNSEL', reference: 'Counsel letter of 2026-12-20', secureHardware: true };
      await failure(await administrator.post(`${settings}/authorities`, accept), 403, 'scope.denied');
      await failure(await colleague.post(`${settings}/authorities`, { ...accept, secureHardware: false }), 400, 'request.invalid');
      await failure(await colleague.post(`${settings}/authorities`, { ...accept, certificate: provider.certificate('partner') }), 400, 'report-signing.refused');
      const certified = { ...person, certificate: provider.certificate('partner') };
      await failure(await partner.post(`${settings}/signers`, certified), 400, 'report-signing.refused');
      const authority = (await ok(await colleague.post(`${settings}/authorities`, accept))).value.id;
      await failure(await colleague.post(`${settings}/authorities`, accept), 400, 'report-signing.refused');
      const signer = (await ok(await partner.post(`${settings}/signers`, certified))).value.id;
      assert.equal((await signing()).method, 'PAPER_ORIGINAL');
      const { page: other, problems: otherProblems } = await open(colleague.id, '/ui/app/practice/commercial-settings');
      const section = other.locator('audit-report-signers');
      await section.getByText('Pat Partner').first().waitFor();
      await photograph(other, 'report-signers', otherProblems);
      await section.getByRole('checkbox', { name: /I compared/ }).check();
      await section.getByRole('button', { name: 'Confirm Pat Partner' }).click();
      await section.getByText(/Confirmed by Casey Colleague/).waitFor();
      assert.equal((await db.reportSigner.findFirstOrThrow({ where: { firmId, userId: partner.id, endedAt: null } })).id, signer);
      status = await signing();
      assert.deepEqual([status.method, status.mode, status.ready], ['CERTIFICATE', 'CERTIFICATE', true]);

      // From now on, also outside live use, only a file signed with the recorded certificate counts.
      process.env.REPORT_SIGNING_REQUIRED = 'false';
            const next = await server.recordAuditOpinion(partner.id, engagementId, { opinionType: 'UNMODIFIED', basisOfOpinion: 'The financial statements present fairly in all material respects.' });
      const copyPath = `deliverables/${next.id}/signing-copy`, chosen = { reportDate: today };
      await failure(await colleague.post(copyPath, chosen), 403, 'access.denied');
      await failure(await partner.post(`deliverables/${next.id}/sign`, paper), 400, 'report-signing.certificate-required');
      const copy = await partner.post(copyPath, chosen);
      assert.deepEqual([copy.status, copy.headers.get('content-type')], [200, 'application/pdf']);
      const prepared = new Uint8Array(await copy.arrayBuffer());
      const field = (bytes: Uint8Array) => addPdfSignatureField(bytes, { signingTime: new Date(), signerName: 'Pat Partner', reason: 'Audit report', location: 'Doha', subFilter: 'ETSI.CAdES.detached' });
      const signed = (options?: Parameters<typeof provider.sign>[1], bytes = prepared) => embedPdfContainer(field(bytes), (content: Buffer) => provider.sign(content, options));
      const upload = async (bytes: Uint8Array, who = partner, date = today, name = 'file') => {
        const form = new FormData();
        form.append(name, new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), 'signed.pdf');
        return who.post(`deliverables/${next.id}/signed-copy?reportDate=${date}`, form);
      };
      const refusedReason = async (response: Response, reason: RegExp) => { const text = await response.text(); assert.equal(response.status, 400, text); assert.match(text, reason); };
      await refusedReason(await upload(prepared), /not the downloaded copy with a signature added/);
      await refusedReason(await upload(signed({ timestamp: null })), /no trusted timestamp/);
      const changed = Buffer.from(prepared); changed[changed.indexOf('Gulf')] = 'B'.charCodeAt(0);
      await refusedReason(await upload(signed({}, new Uint8Array(changed))), /report-signing.refused/);
      await refusedReason(await upload(signed(), partner, today, 'other'), /Choose the signed PDF/);
      provider.issue('other', 'Olga Other');
      await refusedReason(await upload(signed({ who: 'other' })), /another certificate/);
      const good = signed();
      assert.equal((await upload(good, colleague)).status, 403);
      await confirmIdentity(20);
      await refusedReason(await upload(good), /identity.confirmation-required/);
      await confirmIdentity(0);
      provider.provider.ocsp = provider.provider.list = false;
      await refusedReason(await upload(good), /report-signing.refused/);
      provider.provider.ocsp = provider.provider.list = true;
      assert.equal(await approvals(), 1);

      // The Partner downloads the report, signs it in their own tool and uploads it on the completion page.
      await page.reload();
      const download = page.waitForEvent('download');
      await panel.getByRole('button', { name: 'Download the report to sign' }).click();
      assert.equal((await download).suggestedFilename(), 'auditors-report-v2-to-sign.pdf');
      await photograph(page, 'report-signing-certificate', problems);
      await panel.getByLabel('Signed PDF').setInputFiles({ name: 'signed.pdf', mimeType: 'application/pdf', buffer: Buffer.from(good) });
      await panel.getByRole('button', { name: 'Record the signed report' }).click();
      await page.getByText('Signed report recorded.').waitFor();
      assert.equal(await approvals(), 2);
      assert.equal((await upload(good)).status, 200);
      assert.equal(await approvals(), 2);
      const latest = await db.auditReportSignatureApproval.findFirstOrThrow({ where: { engagementId, signatureMethod: 'CERTIFICATE' } });
      assert.ok(Buffer.from(latest.signedReportBytes).equals(Buffer.from(good)));
      assert.deepEqual([latest.signerId, (latest.certificateEvidence as { certificateStatus: { source: string } }).certificateStatus.source], [signer, 'OCSP']);
      const check = await ok(await partner.get(`deliverables/${next.id}/signature`));
      assert.deepEqual([check.state, check.subject], ['VALID', 'CN=Pat Partner, O=Test Audit Firm, C=QA']);
      assert.match(check.message, /trusted timestamp/);

      assert.deepEqual([problems, otherProblems], [[], []]);

      // A cancelled certificate, a withdrawn provider or a withdrawn person signs nothing more.
      provider.revoke('partner');
      await refusedReason(await upload(signed()), /cancelled|revoked/i);
      await ok(await colleague.post(`${settings}/authorities/${authority}/end`, {}));
      await refusedReason(await upload(signed()), /not from a certificate provider/);
      await failure(await finance.post(`${settings}/signers/${signer}/end`, {}), 403, 'scope.denied');
      await ok(await administrator.post(`${settings}/signers/${signer}/end`, {}));
      await failure(await partner.post(copyPath, chosen), 400, 'report-signing.signer-missing');
      assert.equal((await signing()).method, 'CERTIFICATE');
      assert.equal(await approvals(), 2);
      await assert.rejects(db.reportSigner.updateMany({ data: { registryNumber: 'OTHER' } }), /never changed/);
      await assert.rejects(db.reportCertificateAuthority.deleteMany(), /never removed/);
      const actions = await db.securityEvent.groupBy({ by: ['action'], where: { action: { startsWith: 'REPORT_' } }, _count: true });
      assert.deepEqual(actions.map(a => a.action).sort(), ['REPORT_CERTIFICATE_AUTHORITY_ACCEPTED', 'REPORT_CERTIFICATE_AUTHORITY_ENDED', 'REPORT_SIGNER_CONFIRMED', 'REPORT_SIGNER_ENDED', 'REPORT_SIGNER_RECORDED']);
    } finally { await browser.close(); }
  } finally {
    for (const [key, value] of Object.entries({ REPORT_SIGNING_REQUIRED: before.required, ENTRA_SIGNING_AUTH_CONTEXT: before.context })) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    await provider.stop();
  }
}));
