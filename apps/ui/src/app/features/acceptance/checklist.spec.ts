import { describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { BehaviorSubject } from 'rxjs';
import { SessionService } from '../../core/session';
import { AcceptanceChecklist, decodeChecklist, supportedEvidence } from './checklist';
const context = {
  clientId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  generation: '9007199254740993',
  path: 'NEW_CLIENT',
  currentDecision: null,
  priorDecision: null,
  ready: false,
  canEdit: true,
  canReview: false,
  canDecide: false,
  canStartContinuance: false,
  questions: [],
  clearances: [],
  blockers: [{ kind: 'no-questions', message: 'No bank loaded', questionCode: null }],
};
describe('Acceptance workspace contract', () => {
  it('preserves exact generations and explicit blockers', () => {
    expect(decodeChecklist(context).generation).toBe('9007199254740993');
    expect(decodeChecklist(context).ready).toBe(false);
  });
  it('keeps legacy responses fail-closed and distinguishes skipped, negative and not-applicable answers', () => {
    const baseline = decodeChecklist(context);
    expect(baseline.evaluation.status).toBe('AMBER');
    expect(baseline.evaluation.score).toBeNull();
    expect(baseline.canManageScoring).toBe(false);
    const question = {
      code: 'CE-001', section: 'A', prompt: 'Question', category: 'Identity', answerType: 'BOOLEAN',
      templateVersion: '1', requiresEvidence: false, escalatesOnChange: false, adverse: false,
      revision: '0', evidence: null, priorAnswer: null, priorEvidence: null, answeredBy: null,
    };
    const decoded = decodeChecklist({
      ...context,
      questions: [
        { ...question, answer: null, answerState: 'UNANSWERED', applicabilityReason: null },
        { ...question, code: 'CE-002', answer: 'No', answerState: 'ANSWERED', applicabilityReason: null },
        { ...question, code: 'CE-003', answer: null, answerState: 'NOT_APPLICABLE', applicabilityReason: 'Outside scope' },
      ],
    });
    expect(decoded.questions.map((item) => item.answerState)).toEqual(['UNANSWERED', 'ANSWERED', 'NOT_APPLICABLE']);
    expect(decoded.questions[1].answer).toBe('No');
    expect(decoded.questions[2].applicabilityReason).toBe('Outside scope');
  });
  it('rejects numeric generations and malformed evidence', () => {
    expect(() => decodeChecklist({ ...context, generation: 1 })).toThrow();
    expect(() =>
      decodeChecklist({
        ...context,
        questions: [
          {
            code: 'CE-001',
            section: 'A',
            prompt: 'Question',
            category: 'Identity',
            answerType: 'BOOLEAN',
            requiresEvidence: true,
            escalatesOnChange: true,
            adverse: false,
            revision: '0',
            answer: 'Yes',
            evidence: {},
            priorAnswer: null,
            priorEvidence: null,
            answeredBy: null,
          },
        ],
      }),
    ).toThrow();
  });
  it('preserves a bounded prior-cycle evidence reference', () => {
    const question = {
      code: 'RV-001',
      section: 'R.1',
      prompt: 'Did management change?',
      category: 'Continuance',
      answerType: 'BOOLEAN',
      requiresEvidence: false,
      escalatesOnChange: true,
      adverse: false,
      revision: '0',
      answer: null,
      evidence: null,
      priorAnswer: 'No',
      priorEvidence: 'PRIOR-CYCLE-REVIEW-17',
      answeredBy: null,
    };
    expect(decodeChecklist({ ...context, questions: [question] }).questions[0].escalatesOnChange).toBe(true);
    expect(() => decodeChecklist({ ...context, questions: [{ ...question, escalatesOnChange: 'true' }] })).toThrow();
    expect(decodeChecklist({ ...context, questions: [question] }).questions[0].priorEvidence).toBe(
      'PRIOR-CYCLE-REVIEW-17',
    );
    expect(() =>
      decodeChecklist({
        ...context,
        questions: [{ ...question, priorEvidence: 'x'.repeat(501) }],
      }),
    ).toThrow();
  });
  it('decodes source policy and a resumable attachment deferral distinctly from answer state', () => {
    const question = {
      code: 'CE-001', section: 'A.1', prompt: 'Verify legal existence', category: 'Identity', answerType: 'BOOLEAN',
      templateVersion: '1.1', requiresEvidence: true, escalatesOnChange: false, adverse: false,
      answer: null, answerState: 'UNANSWERED', evidence: null, applicabilityReason: null,
      revision: '0', priorAnswer: null, priorEvidence: null, answeredBy: null,
      questionRequirement: 'REQUIRED', attachmentRequirement: 'REQUIRED',
      answerRiskTreatment: 'MANDATORY_FAVORABLE_RED', evidenceRevision: '1',
      attachment: {
        id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', revision: '1', action: 'SKIPPED', fileName: null,
        contentSha256: null, byteCount: null, skipReason: 'Registry extract will be attached after client follow-up.',
        createdAt: '2026-12-14T12:00:00Z',
      },
    };
    const decoded = decodeChecklist({ ...context, questions: [question] });
    expect(decoded.questions[0].questionRequirement).toBe('REQUIRED');
    expect(decoded.questions[0].attachmentRequirement).toBe('REQUIRED');
    expect(decoded.questions[0].answerRiskTreatment).toBe('MANDATORY_FAVORABLE_RED');
    expect(decoded.questions[0].answerState).toBe('UNANSWERED');
    expect(decoded.questions[0].attachment?.action).toBe('SKIPPED');
    expect(decoded.questions[0].attachment?.skipReason).toContain('after client follow-up');
    expect(() => decodeChecklist({ ...context, questions: [{ ...question, attachmentRequirement: 'RECOMMENDED' }] })).toThrow();
  });
});

describe('Assessment context bounds', () => {
  it.each(['0', '01', '9223372036854775808', '9999999999999999999'])(
    'refuses unsafe generation %s',
    (generation) => {
      expect(() => decodeChecklist({ ...context, generation })).toThrow();
    },
  );
  it('refuses unsupported professional decisions', () => {
    expect(() =>
      decodeChecklist({ ...context, currentDecision: 'AutomaticallyAccepted' }),
    ).toThrow();
  });
});

describe('Question evidence selection', () => {
  it.each([
    ['certificate.pdf', 'application/pdf'], ['legacy.doc', 'application/msword'], ['registry.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['entry.JPG', 'image/jpeg'], ['scan.jpeg', 'image/jpeg'], ['image.png', 'image/png'], ['image.png', ''],
  ])('accepts %s for server verification', (name, type) => {
    expect(supportedEvidence(new File(['fixture'], name, { type }))).toBe(true);
  });
  it('rejects unsupported types, misleading names, empty files, and files above 10 MiB', () => {
    for (const name of ['macro.docm', 'template.dot', 'vector.svg', 'data.zip', 'pdf', 'image.jpg.exe'])
      expect(supportedEvidence(new File(['fixture'], name))).toBe(false);
    expect(supportedEvidence(new File(['test'], 'file.pdf', { type: 'image/png' }))).toBe(false);
    expect(supportedEvidence(new File([], 'file.pdf'))).toBe(false);
    expect(supportedEvidence(new File([new Uint8Array(10 * 1024 * 1024)], 'file.png'))).toBe(true);
    expect(supportedEvidence(new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'file.png'))).toBe(false);
  });
});

describe('Question evidence requirements, deferral and later attachment', () => {
  const client = '33333333-3333-4333-8333-333333333333', evidenceId = '44444444-4444-4444-8444-444444444444';
  const answers = '/api/ui/clients/' + client + '/acceptance/answers/';
  const base = {
    section: 'A.1', prompt: 'Synthetic question', category: 'Identity', answerType: 'BOOLEAN', templateVersion: '1.1',
    escalatesOnChange: false, adverse: false, answer: null, answerState: 'UNANSWERED', evidence: null,
    applicabilityReason: null, revision: '0', priorAnswer: null, priorEvidence: null, answeredBy: null,
    questionRequirement: 'REQUIRED', answerRiskTreatment: 'PARTNER_REVIEW_IF_UNFAVORABLE_AMBER', evidenceRevision: '0', attachment: null,
  };
  const attachment = (action: 'SKIPPED' | 'ATTACHED') => ({
    id: evidenceId, revision: '1', action, createdAt: '2026-12-17T08:00:00Z',
    fileName: action === 'ATTACHED' ? 'registry-extract-' + 'x'.repeat(120) + '.pdf' : null,
    contentSha256: action === 'ATTACHED' ? 'c'.repeat(64) : null, byteCount: action === 'ATTACHED' ? 2048 : null,
    skipReason: action === 'SKIPPED' ? 'Registry extract follows from the client.' : null,
  });
  function sheet(required: Record<string, unknown> = {}) {
    const first = { ...base, code: 'CE-001', requiresEvidence: true, attachmentRequirement: 'REQUIRED', ...required };
    const attached = (first as { attachment: { action: string } | null }).attachment?.action === 'ATTACHED';
    const answered = first.answerState === 'ANSWERED' ? 1 : 0;
    return {
      client: { id: client, legalName: 'Synthetic evidence client', registrationNumber: null, status: 'PROSPECT' },
      selectedDecision: null, historical: false, repository: null, answered, total: 3,
      clearedReviews: 0, totalReviews: 0, sections: [{ section: 'A.1', answered, total: 3 }], specialistTimeline: [],
      checklist: {
        clientId: client, generation: '7', path: 'NEW_CLIENT', currentDecision: null, priorDecision: null,
        ready: false, canEdit: true, canReview: false, canDecide: false, canStartContinuance: false, clearances: [],
        blockers: attached ? [] : [{ kind: 'evidence-missing', message: 'CE-001 requires evidence.', questionCode: 'CE-001' }],
        questions: [
          first,
          { ...base, code: 'CE-002', requiresEvidence: false, attachmentRequirement: 'OPTIONAL' },
          { ...base, code: 'CE-003', requiresEvidence: false, attachmentRequirement: 'NONE' },
        ],
        evaluation: {
          status: 'AMBER', score: null, ruleSetVersion: null, ruleSetRevisionId: null, reasons: [], risks: [],
          unansweredQuestions: answered ? ['CE-002', 'CE-003'] : ['CE-001', 'CE-002', 'CE-003'],
          missingEvidence: attached ? [] : ['CE-001'],
        },
      },
    };
  }
  beforeEach(() => {
    sessionStorage.clear();
    const ids = new BehaviorSubject(convertToParamMap({ id: client }));
    const queries = new BehaviorSubject(convertToParamMap({}));
    TestBed.configureTestingModule({
      imports: [AcceptanceChecklist],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), {
        provide: ActivatedRoute,
        useValue: { paramMap: ids, queryParamMap: queries, snapshot: { paramMap: ids.value, queryParamMap: queries.value } },
      }],
    });
    TestBed.inject(SessionService).current.set({ userId: client, firmId: client, generation: '1', staff: true });
  });
  afterEach(() => {
    TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true });
    TestBed.resetTestingModule();
    sessionStorage.clear();
  });
  function read(value: Record<string, unknown>) {
    const pending = TestBed.inject(HttpTestingController)
      .match(r => r.method === 'GET' && !r.url.includes('/receipts/')).filter(r => !r.cancelled);
    expect(pending).toHaveLength(1);
    pending[0].flush(value);
    TestBed.tick();
  }
  function open(value: Record<string, unknown>) {
    const fixture = TestBed.createComponent(AcceptanceChecklist);
    fixture.detectChanges();
    TestBed.tick();
    read(value);
    fixture.detectChanges();
    return fixture;
  }
  const section = (host: HTMLElement, code: string) =>
    host.querySelector<HTMLElement>(`[aria-label="${code} assessment question"]`)!;
  const summary = (host: HTMLElement) => host.querySelector<HTMLElement>('[aria-label="Consolidated evaluation review"]')!;
  const buttons = (root: HTMLElement) => [...root.querySelectorAll('button')].map(b => b.textContent?.trim());

  it('labels required, optional and unneeded evidence and offers deferral only where evidence is required', () => {
    const host = open(sheet()).nativeElement as HTMLElement;
    const [required, optional, none] = ['CE-001', 'CE-002', 'CE-003'].map(code => section(host, code));
    expect(required.textContent).toContain('Attachment requirement: Required');
    expect(optional.textContent).toContain('Attachment requirement: Optional');
    expect(optional.textContent).not.toContain('Optional upload available');
    expect(none.textContent).toContain('Attachment requirement: Optional upload available');
    expect(required.querySelector('.outstanding')?.textContent).toBe('Required evidence outstanding');
    for (const item of [optional, none]) {
      expect(item.querySelector('.outstanding')).toBeNull();
      expect(buttons(item)).not.toContain('Skip for now');
      const input = item.querySelector<HTMLInputElement>('input[type="file"]')!;
      expect(input.accept.split(',')).toEqual(expect.arrayContaining(['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png']));
      expect(host.querySelector(`label[for="${input.id}"]`)?.textContent).toContain('PDF, Word, JPG or PNG, up to 10 MB');
    }
    expect(buttons(required)).toContain('Skip for now');
    const skip = [...required.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Skip for now')!;
    expect(host.querySelector('#' + skip.getAttribute('aria-describedby'))?.textContent)
      .toContain('Attach the required evidence before acceptance.');
    expect(host.querySelector(`label[for="CE-001-defer-reason"]`)).toBeTruthy();
    expect(summary(host).textContent).toContain('Required evidence outstanding');
    expect(buttons(summary(host))).toEqual(['CE-001']);
  });

  it('returns keyboard focus from the outstanding summary to the question file input', () => {
    const fixture = open(sheet());
    const host = fixture.nativeElement as HTMLElement;
    const back = host.querySelector<HTMLButtonElement>('[aria-label="Return to evidence for CE-001"]')!;
    expect(back.type).toBe('button');
    back.focus();
    back.click();
    expect(document.activeElement?.id).toBe('CE-001-attachment');
  });

  it('ties an unsupported file message to its file input', () => {
    const fixture = open(sheet());
    const component = fixture.componentInstance, host = fixture.nativeElement as HTMLElement;
    const input = host.querySelector<HTMLInputElement>('#CE-003-attachment')!;
    expect(input.getAttribute('aria-describedby')).toBeNull();
    component.selectEvidenceFile(component.data()!.questions[2],
      { target: { files: [new File(['x'], 'macro.docm')], value: 'macro.docm' } } as unknown as Event);
    fixture.detectChanges();
    const message = host.querySelector('#' + input.getAttribute('aria-describedby'));
    expect(message?.getAttribute('role')).toBe('alert');
    expect(message?.textContent).toBe('Choose a nonempty PDF, Word, JPG or PNG file up to 10 MB.');
    expect(component.canUploadQuestionEvidence(component.data()!.questions[2])).toBe(false);
  });

  it('keeps a saved answer through deferral and clears the outstanding state only after a later attachment', async () => {
    const fixture = open(sheet());
    const component = fixture.componentInstance, http = TestBed.inject(HttpTestingController);
    const host = fixture.nativeElement as HTMLElement;
    let item = component.data()!.questions[0];
    component.setAnswerState(item, 'ANSWERED');
    component.setAnswerField(item, 'answer', 'Yes');
    component.setEvidenceSkipReason(item, 'ab');
    expect(component.canSkipQuestionEvidence(item)).toBe(false);
    component.setEvidenceSkipReason(item, 'Registry extract follows from the client.');
    expect(component.canSkipQuestionEvidence(item)).toBe(true);
    const skip = component.skipQuestionEvidence(item);
    const deferral = http.expectOne(answers + 'CE-001/evidence/skip');
    expect(deferral.request.body).toMatchObject({
      generation: '7', evidenceRevision: '0', reason: 'Registry extract follows from the client.',
      response: { revision: '0', answer: 'Yes', evidence: null },
    });
    deferral.flush(null);
    await skip;
    read(sheet({ answer: 'Yes', answerState: 'ANSWERED', revision: '1', answeredBy: 'Synthetic preparer',
      evidenceRevision: '1', attachment: attachment('SKIPPED') }));
    fixture.detectChanges();
    let required = section(host, 'CE-001');
    expect(host.textContent).toContain('Required evidence still blocks acceptance until attached.');
    expect(required.textContent).toContain('Recorded: Yes');
    expect(required.textContent).toContain('Evidence deferred on 2026-12-17T08:00:00Z. Registry extract follows from the client.');
    expect(required.querySelector('.outstanding')).toBeTruthy();
    expect(buttons(summary(host))).toEqual(['CE-001']);
    expect(host.textContent).toContain('Checklist blocked');

    item = component.data()!.questions[0];
    const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'registry.pdf', { type: 'application/pdf' });
    component.selectEvidenceFile(item, { target: { files: [file], value: 'registry.pdf' } } as unknown as Event);
    expect(component.canUploadQuestionEvidence(item)).toBe(true);
    const upload = component.uploadQuestionEvidence(item);
    const sent = http.expectOne(answers + 'CE-001/evidence');
    const form = sent.request.body as FormData;
    expect([form.get('generation'), form.get('evidenceRevision'), (form.get('file') as File).name]).toEqual(['7', '1', 'registry.pdf']);
    sent.flush({ id: evidenceId });
    await upload;
    read(sheet({ answer: 'Yes', answerState: 'ANSWERED', revision: '1', answeredBy: 'Synthetic preparer',
      evidenceRevision: '2', attachment: attachment('ATTACHED') }));
    fixture.detectChanges();
    required = section(host, 'CE-001');
    expect(required.textContent).toContain('Recorded: Yes');
    expect(required.textContent).toContain('Evidence attached: registry-extract-');
    expect(required.querySelector('.outstanding')).toBeNull();
    expect(buttons(required)).not.toContain('Skip for now');
    expect(summary(host).textContent).toContain('All required evidence is attached.');
    expect(summary(host).querySelector('.outstanding-list')).toBeNull();
  });
});
