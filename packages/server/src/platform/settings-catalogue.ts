/**
 * Every business setting that a firm may change without a developer (D33, docs/parity D-P80). Limits come from the
 * requirements, so a setting can never switch off a mandatory control; PostgreSQL holds the same limits. The settings page,
 * the server, the worker and docs/guides/16-settings.md all read this list.
 */
export type SettingLevel = 'FIRM' | 'SERVICE' | 'ENGAGEMENT';
export type SettingApprover = 'PARTNER' | 'ADMINISTRATOR';
type Setting = {
  label: string; description: string; unit: string;
  /** Percentages allow four decimals and travel as text. Everything else is a whole number. */
  kind: 'percent' | 'whole';
  standard: string; min: string; max: string;
  /** Where it can be set, from wide to narrow. The narrowest value that exists applies. */
  levels: readonly SettingLevel[];
  /** What a change does, and since when. */
  impact: string;
  /** Why the recommended value was chosen. */
  reason: string;
};
type Category = { label: string; approver: SettingApprover; settings: Record<string, Setting>; pairs?: readonly (readonly [string, string])[] };

const ALL = ['FIRM', 'SERVICE', 'ENGAGEMENT'] as const, FIRM = ['FIRM'] as const, SERVICE = ['FIRM', 'SERVICE'] as const;
const NEW_CALCULATIONS = 'New calculations must stay within it. Calculations made before keep the values of their day.';
const range = (key: string, label: string, min: string, max: string, reason: string) => ({
  [`${key}Min`]: { label: `${label}: lowest`, description: 'The lowest percentage the team may choose.', unit: '%', kind: 'percent', standard: min, min, max, levels: ALL, impact: NEW_CALCULATIONS, reason },
  [`${key}Max`]: { label: `${label}: highest`, description: 'The highest percentage the team may choose.', unit: '%', kind: 'percent', standard: max, min, max, levels: ALL, impact: NEW_CALCULATIONS, reason },
}) as Record<string, Setting>;
const whole = (label: string, unit: string, standard: number, min: number, max: number, levels: readonly SettingLevel[], description: string, impact: string, reason: string): Setting =>
  ({ label, unit, kind: 'whole', standard: String(standard), min: String(min), max: String(max), levels, description, impact, reason });
const CURRENT = 'Range of the approved requirements (section 4.2.4).';

export const SETTINGS = {
  MATERIALITY: {
    label: 'Materiality', approver: 'PARTNER',
    settings: {
      ...range('revenue', 'Overall materiality from revenue', '0.5', '2', CURRENT),
      ...range('profit', 'Overall materiality from profit before tax', '5', '10', CURRENT),
      ...range('assets', 'Overall materiality from total assets', '0.5', '1', CURRENT),
      ...range('netAssets', 'Overall materiality from net assets', '1', '2', CURRENT),
      ...range('performance', 'Performance materiality, of overall', '50', '75', CURRENT),
      ...range('trivial', 'Clearly trivial, of overall', '3', '5', CURRENT),
    },
    pairs: [['revenueMin', 'revenueMax'], ['profitMin', 'profitMax'], ['assetsMin', 'assetsMax'], ['netAssetsMin', 'netAssetsMax'],
      ['performanceMin', 'performanceMax'], ['trivialMin', 'trivialMax']],
  },
  QUALITY: {
    label: 'Quality and audit files', approver: 'PARTNER',
    settings: {
      fileTargetDays: whole('Day by which the team should close the file', 'days after the report', 45, 1, 60, ALL,
        'A reminder on the completion page. The file closes by itself after 60 days.', 'Open files show the new date at once.', 'Leaves 15 days for corrections before the 60-day limit of ISA 230.'),
      keepYears: whole('How long audit files are kept', 'years', 10, 10, 50, FIRM,
        'Shown on every closed file. AuditSphere never deletes a file by itself.', 'The text on closed files changes at once.', 'Adopted by the firm on 2026-12-23 (R23-D02).'),
      reviewerBreakYears: whole('Break before a former Partner may review the client', 'years', 2, 2, 10, FIRM,
        'A former Engagement Partner cannot be the quality reviewer of the same client before it ends.', 'Counts at once, also for reviewers already appointed.', 'Adopted by the firm on 2026-12-23 (R23-D09) and the minimum of ISQM 2.'),
      feeSharePercent: whole('Share of all fees from one client that needs a quality review', '%', 15, 1, 15, FIRM,
        'The quality Partner checks it when deciding on a quality review.', 'Shown with the next decision.', 'Adopted by the firm on 2026-12-23 (R23-D09).'),
      acceptancePeople: whole('People needed to accept a client', 'people', 1, 1, 2, FIRM,
        'With 2, the Partner who accepts a client has answered no question of the evaluation. Somebody else fills it in.', 'Counts for the next decision.',
        'The requirements ask for the decision of a Partner. A firm with several Partners or managers should choose 2.'),
      signedFileHours: whole('Time to upload a report after signing it', 'hours', 24, 1, 24, FIRM,
        'An older signature is refused, so the report has to be signed again.', 'Counts for the next upload.', 'One working day is enough, and an old signature may cover changed facts.'),
    },
  },
  PLANNING: {
    label: 'Planning and reminders', approver: 'PARTNER',
    settings: {
      minFieldworkDays: whole('Shortest fieldwork without a warning', 'days', 14, 1, 120, SERVICE,
        'A shorter plan needs a written reason.', 'Counts for the next saved schedule.', 'Default of the original system.'),
      minReviewDays: whole('Shortest review without a warning', 'days', 7, 1, 60, SERVICE,
        'Days between the draft and the final report. A shorter plan needs a written reason.', 'Counts for the next saved schedule.', 'Default of the original system.'),
      minFilingBufferDays: whole('Shortest time before the filing date without a warning', 'days', 5, 1, 60, SERVICE,
        'Days between the final report and the statutory filing date.', 'Counts for the next saved schedule.', 'Default of the original system.'),
      reminderDays: whole('How early a task or milestone is shown as due soon', 'days', 7, 1, 60, SERVICE,
        'Reminders on the engagement page.', 'Reminders change at once.', 'One week gives time to act.'),
      renewalDays: whole('How early a yearly engagement appears for renewal', 'days', 90, 30, 365, FIRM,
        'The list of renewals in the opportunity pipeline.', 'The list changes at once.', 'Three months cover acceptance, proposal and letter.'),
      weeklyHours: whole('Most hours a person can be planned in a week', 'hours', 80, 20, 80, FIRM,
        'Limits capacity and planned hours per person.', 'Counts for new plans. Saved plans stay.', 'Technical limit of the original system. Set it lower to protect the team.'),
    },
  },
  SECURITY: {
    label: 'Sign-in and security', approver: 'ADMINISTRATOR',
    settings: {
      staffSessionHours: whole('Staff sign-in lasts', 'hours', 8, 1, 8, FIRM,
        'Afterwards the person signs in again.', 'Counts from the next sign-in.', 'One working day.'),
      clientSessionHours: whole('Client sign-in lasts', 'hours', 8, 1, 8, FIRM,
        'Afterwards the contact signs in again.', 'Counts from the next sign-in.', 'One working day.'),
      invitationDays: whole('A client sign-in link works for', 'days', 7, 1, 7, FIRM,
        'The first link a client contact gets by e-mail.', 'Counts for new links.', 'Covers a week of absence.'),
      resetMinutes: whole('A password reset link works for', 'minutes', 30, 5, 30, FIRM,
        'Afterwards the contact asks for a new one.', 'Counts for new links.', 'Short, because the link opens the account.'),
      signingMinutes: whole('A Partner confirms their identity again after', 'minutes', 15, 1, 15, FIRM,
        'Multi-factor sign-in before a report is signed.', 'Counts at once.', 'Adopted by the firm on 2026-12-23 (R23-D06).'),
      codeAttempts: whole('Wrong sign-in codes before a pause', 'codes', 5, 3, 5, FIRM,
        'Codes from the sign-in app of a client contact.', 'Counts at once.', 'Allows for typing mistakes and stops guessing.'),
      codePauseMinutes: whole('Pause after too many wrong codes', 'minutes', 15, 15, 240, FIRM,
        'No code counts during the pause.', 'Counts at once.', 'Makes guessing useless without locking people out for a day.'),
    },
  },
} as const satisfies Record<string, Category>;

export type SettingCategory = keyof typeof SETTINGS;
type KeysOf<C extends SettingCategory> = C extends 'MATERIALITY'
  ? `${'revenue' | 'profit' | 'assets' | 'netAssets' | 'performance' | 'trivial'}${'Min' | 'Max'}` : Extract<keyof (typeof SETTINGS)[C]['settings'], string>;
export type SettingKey<C extends SettingCategory> = KeysOf<C>;
export const SETTING_CATEGORIES = Object.keys(SETTINGS) as SettingCategory[];
export const settingsOf = (category: SettingCategory): Readonly<Record<string, Setting>> => SETTINGS[category].settings;
export const settingPairs = (category: SettingCategory): readonly (readonly [string, string])[] => (SETTINGS[category] as Category).pairs ?? [];
/** What a person writes: at most four decimals, no sign, no exponent. */
export const settingText = (setting: Setting) => setting.kind === 'percent' ? /^\d{1,3}(\.\d{1,4})?$/ : /^\d{1,4}$/;
