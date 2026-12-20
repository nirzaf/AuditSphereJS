/**
 * Revision 2.3 identifier traceability register.
 *
 *   bun scripts/parity/traceability.ts --extract <path-to-AuditSphere-checkout>
 *     Rebuilds docs/parity/traceability/rev23.json from the pinned source specification
 *     and canonical decision register. The source checkout must be at SOURCE_SHA.
 *   bun scripts/parity/traceability.ts
 *     Regenerates docs/parity/traceability/README.md from rev23.json, status.json, the
 *     requirements crosswalk, the lifecycle register and acceptance-scenario test tags.
 *   bun scripts/parity/traceability.ts --check
 *     Fails when the generated summary is stale or the register is inconsistent.
 *
 * The register classifies; it never upgrades a status on code presence. A scenario is
 * "Implemented and verified" only when a committed test names its identifier in brackets,
 * for example `test('[AC-04] ...')`, and status.json records it as verified.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SOURCE_SHA = '1f452b1068fc9efd1fe51c02a2d6eb97b07c2941';
export const SPEC_PATH = 'docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md';
export const DECISIONS_PATH = 'docs/spec/completion-policy-decisions.json';

export const STATUSES = [
  'Implemented and verified',
  'Partial',
  'Missing',
  'Unverified',
  'Not applicable',
] as const;
export type Status = (typeof STATUSES)[number];

export interface ControlGroup { readonly id: string; readonly title: string; readonly family: string }
export interface Procedure { readonly id: string; readonly area: string; readonly text: string; readonly dueAt: string }
export interface Area { readonly id: string; readonly title: string; readonly owners: readonly string[]; readonly count: number }
export interface Scenario { readonly id: string; readonly controls: readonly string[]; readonly scenario: string; readonly acceptance: string }
export interface Decision { readonly id: string; readonly title: string; readonly owner: string; readonly status: string; readonly boundary: string }
export interface CanonicalState { readonly id: string; readonly phase: number; readonly phaseName: string; readonly exitEvidence: string }

export interface Rev23 {
  readonly sourceSha: string;
  readonly spec: string;
  readonly modules: readonly string[];
  readonly controls: readonly ControlGroup[];
  readonly states: readonly CanonicalState[];
  readonly areas: readonly Area[];
  readonly procedures: readonly Procedure[];
  readonly scenarios: readonly Scenario[];
  readonly decisions: readonly Decision[];
}

export interface StatusEntry { readonly status: Status; readonly note: string; readonly evidence?: readonly string[] }
export interface StatusFile {
  readonly targetBase: string;
  readonly reviewedOn: string;
  readonly states: Readonly<Record<string, StatusEntry>>;
  readonly scenarios: Readonly<Record<string, StatusEntry>>;
  readonly decisions: Readonly<Record<string, StatusEntry>>;
  readonly procedures: { readonly default: StatusEntry; readonly overrides: Readonly<Record<string, StatusEntry>> };
}

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DIR = join(ROOT, 'docs', 'parity', 'traceability');
export const REV23_FILE = join(DIR, 'rev23.json');
export const STATUS_FILE = join(DIR, 'status.json');
export const SUMMARY_FILE = join(DIR, 'README.md');
const CROSSWALK_FILE = join(ROOT, 'docs', 'parity', 'requirements-crosswalk.md');
const LIFECYCLE_FILE = join(ROOT, 'docs', 'parity', 'lifecycle.json');
const TEST_ROOTS = ['tests', 'apps/api/tests', 'packages/server/tests'];

const clean = (text: string) => text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();

export function extract(sourceRoot: string): Rev23 {
  const head = execFileSync('git', ['-C', sourceRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (head !== SOURCE_SHA) throw new Error(`Source checkout is at ${head}; expected ${SOURCE_SHA}`);
  const lines = readFileSync(join(sourceRoot, SPEC_PATH), 'utf8').split('\n');

  const controls: ControlGroup[] = [];
  for (const line of lines) {
    const m = /^### ((ARCH|CTRL|M[1-5]|SEC|OPS|UX)-\d\d) (.+)$/.exec(line);
    if (m) controls.push({ id: m[1]!, title: m[3]!.trim(), family: m[2]! });
  }

  const states: CanonicalState[] = [];
  for (const line of lines) {
    const m = /^\| (\d) ([^|]+?) \| `([A-Z_]+)` \| (.+) \|$/.exec(line);
    if (m) states.push({ id: m[3]!, phase: Number(m[1]), phaseName: m[2]!.trim(), exitEvidence: clean(m[4]!) });
  }

  const areas: Area[] = [];
  const procedures: Procedure[] = [];
  let area = '';
  lines.forEach((line, i) => {
    const a = /^### (WF-\d\d) · (.+) \((\d+) procedures · ([^)]+)\)$/.exec(line);
    if (a) {
      area = a[1]!;
      areas.push({ id: a[1]!, title: a[2]!.trim(), count: Number(a[3]), owners: a[4]!.split(',').map((s) => s.trim()) });
      return;
    }
    const p = /^\s*\d+\. <a id="(WF-\d\d-\d\d)"><\/a>\*\*\1\*\* (.+)$/.exec(line);
    if (!p) return;
    const due = lines.slice(i + 1, i + 4).map((l) => /^\s*Due at: (.+)$/.exec(l)).find(Boolean);
    if (!due) throw new Error(`No due-at for ${p[1]}`);
    procedures.push({ id: p[1]!, area, text: p[2]!.trim(), dueAt: due[1]!.trim() });
  });

  const scenarios: Scenario[] = [];
  for (const line of lines) {
    const m = /^\| <a id="(AC-\d\d)"><\/a>AC-\d\d \| (.+?) \| (.+?) \| (.+?) \|$/.exec(line);
    if (!m) continue;
    const controlIds = [...m[2]!.matchAll(/\[([A-Z0-9]+-\d\d)\]/g)].map((x) => x[1]!);
    scenarios.push({ id: m[1]!, controls: controlIds, scenario: clean(m[3]!), acceptance: clean(m[4]!) });
  }

  const register = JSON.parse(readFileSync(join(sourceRoot, DECISIONS_PATH), 'utf8')) as {
    decisions: { decisionId: string; title: string; ownerRole: string; status: string; consequence: string }[];
  };
  const decisions: Decision[] = register.decisions
    .filter((d) => /^D(0[1-9]|10)$/.test(d.decisionId))
    .map((d) => ({
      id: d.decisionId,
      title: d.title.replace(/^D\d\d: /, ''),
      owner: d.ownerRole,
      status: d.status,
      boundary: d.consequence,
    }));

  const modules = ['M1', 'M2', 'M3', 'M4', 'M5'];
  return { sourceSha: head, spec: SPEC_PATH, modules, controls, states, areas, procedures, scenarios, decisions };
}

export const EXPECTED_COUNTS = {
  lifecycleSteps: 24,
  modules: 5,
  functionalGroups: 34,
  controlGroups: 50,
  phases: 7,
  states: 11,
  areas: 20,
  procedures: 165,
  scenarios: 54,
  decisions: 10,
} as const;

export function counts(rev: Rev23, lifecycleSteps: number) {
  return {
    lifecycleSteps,
    modules: rev.modules.length,
    functionalGroups: rev.controls.filter((c) => /^M[1-5]$/.test(c.family)).length,
    controlGroups: rev.controls.length,
    phases: new Set(rev.states.map((s) => s.phase)).size,
    states: rev.states.length,
    areas: rev.areas.length,
    procedures: rev.procedures.length,
    scenarios: rev.scenarios.length,
    decisions: rev.decisions.length,
  };
}

type Classified = { readonly id: string; readonly status: Status; readonly note: string };

/** Crosswalk Evidence column → status. Only an explicit verified claim may become verified. */
export function crosswalkStatus(evidence: string): Status {
  const text = evidence.trim();
  if (/^Unverified$/i.test(text)) return 'Unverified';
  if (/^Not applicable/i.test(text)) return 'Not applicable';
  if (/^Missing/i.test(text)) return 'Missing';
  if (/^Implemented and verified/i.test(text)) return 'Implemented and verified';
  return 'Partial';
}

export function readCrosswalk(): Classified[] {
  const out: Classified[] = [];
  for (const line of readFileSync(CROSSWALK_FILE, 'utf8').split('\n')) {
    const cells = line.split(' | ');
    const m = /^\| ((ARCH|CTRL|M[1-5]|SEC|OPS|UX|WF)-\d\d)$/.exec(cells[0] ?? '');
    if (!m || cells.length < 7) continue;
    const evidence = cells.slice(6).join(' | ').replace(/\s*\|$/, '');
    out.push({ id: m[1]!, status: crosswalkStatus(evidence), note: clean(evidence) });
  }
  return out;
}

export function readLifecycle(): Classified[] {
  const steps = JSON.parse(readFileSync(LIFECYCLE_FILE, 'utf8')) as { step: string; name: string; status: string; remaining: string }[];
  const map: Record<string, Status> = {
    verified: 'Implemented and verified',
    partial: 'Partial',
    missing: 'Missing',
    unverified: 'Unverified',
  };
  return steps.map((s) => ({ id: s.step, status: map[s.status] ?? 'Unverified', note: `${s.name}. Remaining: ${s.remaining}` }));
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : /\.ts$/.test(name) ? [path] : [];
  });
}

/** Scenario id → test files that tag it as `[AC-nn]` in a test or describe title. */
export function scenarioTags(): Map<string, string[]> {
  const tags = new Map<string, string[]>();
  for (const file of TEST_ROOTS.flatMap((r) => walk(join(ROOT, r)))) {
    const text = readFileSync(file, 'utf8');
    // A test title may carry several scenario tags, e.g. test('[AC-12] [AC-22] ...').
    for (const title of text.matchAll(/(?:test|it|describe)\(\s*['"`]([^'"`]*)['"`]/g)) {
      for (const m of title[1]!.matchAll(/\[(AC-\d\d)\]/g)) {
        const list = tags.get(m[1]!) ?? [];
        const rel = relative(ROOT, file).replaceAll('\\', '/');
        if (!list.includes(rel)) list.push(rel);
        tags.set(m[1]!, list);
      }
    }
  }
  // Directory enumeration order differs across filesystems and fresh checkouts.
  for (const files of tags.values()) files.sort();
  return tags;
}

export function problems(
  rev: Rev23,
  status: StatusFile,
  tags: ReadonlyMap<string, readonly string[]> = scenarioTags(),
): string[] {
  const issues: string[] = [];
  const lifecycle = readLifecycle();
  const actual = counts(rev, lifecycle.length);
  for (const [key, expected] of Object.entries(EXPECTED_COUNTS)) {
    const got = actual[key as keyof typeof actual];
    if (got !== expected) issues.push(`${key}: expected ${expected}, found ${got}`);
  }
  if (rev.sourceSha !== SOURCE_SHA) issues.push(`rev23.json pinned at ${rev.sourceSha}, expected ${SOURCE_SHA}`);

  const crosswalk = new Set(readCrosswalk().map((c) => c.id));
  for (const id of [...rev.controls.map((c) => c.id), ...rev.areas.map((a) => a.id)]) {
    if (!crosswalk.has(id)) issues.push(`${id} is missing from the requirements crosswalk`);
  }

  const groups: [string, readonly string[], Readonly<Record<string, StatusEntry>>][] = [
    ['state', rev.states.map((s) => s.id), status.states],
    ['scenario', rev.scenarios.map((s) => s.id), status.scenarios],
    ['decision', rev.decisions.map((d) => d.id), status.decisions],
  ];
  for (const [kind, ids, entries] of groups) {
    for (const id of ids) if (!entries[id]) issues.push(`${kind} ${id} has no status`);
    for (const id of Object.keys(entries)) if (!ids.includes(id)) issues.push(`${kind} ${id} is not a Revision 2.3 identifier`);
  }
  const procIds = new Set(rev.procedures.map((p) => p.id));
  for (const id of Object.keys(status.procedures.overrides)) if (!procIds.has(id)) issues.push(`procedure ${id} is unknown`);

  const all: [string, StatusEntry][] = [
    ...Object.entries(status.states),
    ...Object.entries(status.scenarios),
    ...Object.entries(status.decisions),
    ...Object.entries(status.procedures.overrides),
    ['procedure default', status.procedures.default],
  ];
  for (const [id, entry] of all) {
    if (!STATUSES.includes(entry.status)) issues.push(`${id}: status "${entry.status}" is not permitted`);
    if (!entry.note.trim()) issues.push(`${id}: a classification needs a note`);
    for (const path of entry.evidence ?? []) if (!existsSync(join(ROOT, path))) issues.push(`${id}: evidence ${path} does not exist`);
    if (entry.status === 'Implemented and verified' && !(entry.evidence ?? []).length) {
      issues.push(`${id}: verified without evidence`);
    }
  }

  for (const [id, entry] of Object.entries(status.scenarios)) {
    if (entry.status !== 'Implemented and verified') continue;
    const tagged = tags.get(id) ?? [];
    if (!tagged.length) issues.push(`${id}: verified but no test is tagged [${id}]`);
    for (const path of entry.evidence ?? []) {
      if (/\.ts$/.test(path) && !tagged.includes(path)) issues.push(`${id}: ${path} does not tag [${id}]`);
    }
  }
  return issues;
}

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : '0%');
const esc = (text: string) => text.replace(/\|/g, '\\|');

function tally(rows: readonly { status: Status }[]) {
  const t = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
  for (const r of rows) t[r.status] += 1;
  return t;
}

export function summary(rev: Rev23, status: StatusFile): string {
  const lifecycle = readLifecycle();
  const crosswalk = new Map(readCrosswalk().map((c) => [c.id, c]));
  const controls = rev.controls.map((c) => ({ id: c.id, title: c.title, ...(crosswalk.get(c.id) ?? { status: 'Unverified' as Status, note: '' }) }));
  const procedures = rev.procedures.map((p) => ({ ...p, ...(status.procedures.overrides[p.id] ?? status.procedures.default) }));
  const scenarios = rev.scenarios.map((s) => ({ ...s, ...status.scenarios[s.id]! }));
  const decisions = rev.decisions.map((d) => ({ ...d, sourceStatus: d.status, ...status.decisions[d.id]! }));
  const states = rev.states.map((s) => ({ ...s, ...status.states[s.id]! }));
  const tags = scenarioTags();

  const families: [string, readonly { status: Status }[]][] = [
    ['Lifecycle steps A–X', lifecycle],
    ['Control groups (ARCH, CTRL, M1–M5, SEC, OPS, UX)', controls],
    ['Canonical audit states', states],
    ['Audit procedures (WF-01 to WF-20)', procedures],
    ['Acceptance scenarios', scenarios],
    ['Decision references', decisions],
  ];
  const total = families.reduce((n, [, rows]) => n + rows.length, 0);
  const verified = families.reduce((n, [, rows]) => n + rows.filter((r) => r.status === 'Implemented and verified').length, 0);
  const notApplicable = families.reduce((n, [, rows]) => n + rows.filter((r) => r.status === 'Not applicable').length, 0);
  const partial = families.reduce((n, [, rows]) => n + rows.filter((r) => r.status === 'Partial').length, 0);

  const out: string[] = [];
  out.push('# Revision 2.3 traceability register', '');
  out.push('Generated by `bun scripts/parity/traceability.ts` from [rev23.json](rev23.json), [status.json](status.json), the [requirements crosswalk](../requirements-crosswalk.md), the [lifecycle register](../lifecycle.json) and `[AC-nn]` test tags. Do not edit by hand.', '');
  out.push(`Source: AuditSphere \`${rev.sourceSha}\`, [${rev.spec}](https://github.com/nirzaf/AuditSphere/blob/${rev.sourceSha}/${rev.spec}). Status reviewed against AuditSphereJS \`${status.targetBase}\` on ${status.reviewedOn}.`, '');
  out.push('Each identifier is classified as Implemented and verified, Partial, Missing, Unverified or Not applicable. A classification never rests on code presence alone: control groups take their status from the crosswalk, lifecycle steps from the lifecycle register, and a scenario is verified only when a committed test is tagged with its identifier.', '');
  out.push('## Progress', '');
  out.push(`Denominator: ${total} identifiers (24 lifecycle steps, 50 control groups, 11 states, 165 procedures, 54 scenarios, 10 decisions). Modules, the 34 functional groups and the 7 phases are subsets of these and are not counted twice.`, '');
  out.push(`- Implemented and verified: ${verified} of ${total - notApplicable} applicable (${pct(verified, total - notApplicable)})`);
  out.push(`- Partial: ${partial} (${pct(partial, total - notApplicable)})`, '');
  out.push(`| Family | Total | ${STATUSES.join(' | ')} |`, `|---|---:|${STATUSES.map(() => '---:').join('|')}|`);
  for (const [name, rows] of families) {
    const t = tally(rows);
    out.push(`| ${name} | ${rows.length} | ${STATUSES.map((s) => t[s]).join(' | ')} |`);
  }
  out.push('');

  out.push('## Coverage counts', '', '| Requirement | Target | Register |', '|---|---:|---:|');
  const c = counts(rev, lifecycle.length);
  const labels: Record<keyof typeof EXPECTED_COUNTS, string> = {
    lifecycleSteps: 'Lifecycle steps A–X', modules: 'Business modules', functionalGroups: 'Functional requirement groups',
    controlGroups: 'Total control groups', phases: 'Display phases', states: 'Derived audit lifecycle states',
    areas: 'Audit work programme areas', procedures: 'Individual audit procedures', scenarios: 'Acceptance scenarios',
    decisions: 'Decision references',
  };
  for (const key of Object.keys(EXPECTED_COUNTS) as (keyof typeof EXPECTED_COUNTS)[]) {
    out.push(`| ${labels[key]} | ${EXPECTED_COUNTS[key]} | ${c[key]} |`);
  }
  out.push('');

  out.push('## Canonical states and phases', '', '| Phase | State | Status | Note |', '|---|---|---|---|');
  for (const s of states) out.push(`| ${s.phase} ${s.phaseName} | \`${s.id}\` | ${s.status} | ${esc(s.note)} |`);
  out.push('');

  out.push('## Acceptance scenarios', '', '| Scenario | Controls | Status | Tagged tests | Note |', '|---|---|---|---|---|');
  for (const s of scenarios) {
    const tagged = (tags.get(s.id) ?? []).map((p) => `\`${p}\``).join('<br>') || '—';
    out.push(`| ${s.id} | ${s.controls.join(', ')} | ${s.status} | ${tagged} | ${esc(s.note)} |`);
  }
  out.push('');

  out.push('## Decision references', '', 'All ten are pending in the source register. JavaScript must hold the safe interim boundary until the named owner decides.', '');
  out.push('| Decision | Title | Owner | Source status | Status | Note |', '|---|---|---|---|---|---|');
  for (const d of decisions) out.push(`| ${d.id} | ${esc(d.title)} | ${esc(d.owner)} | ${d.sourceStatus} | ${d.status} | ${esc(d.note)} |`);
  out.push('');

  out.push('## Control groups', '', 'Status comes from the [requirements crosswalk](../requirements-crosswalk.md).', '');
  out.push('| Control | Title | Status |', '|---|---|---|');
  for (const ctl of controls) out.push(`| ${ctl.id} | ${esc(ctl.title)} | ${ctl.status} |`);
  out.push('');

  out.push('## Audit procedures', '', `Default: ${status.procedures.default.status}. ${status.procedures.default.note}`, '');
  out.push('| Procedure | Due at | Status | Text |', '|---|---|---|---|');
  for (const p of procedures) out.push(`| ${p.id} | ${p.dueAt} | ${p.status} | ${esc(p.text)} |`);
  out.push('');
  return out.join('\n');
}

export function load(): { rev: Rev23; status: StatusFile } {
  return {
    rev: JSON.parse(readFileSync(REV23_FILE, 'utf8')) as Rev23,
    status: JSON.parse(readFileSync(STATUS_FILE, 'utf8')) as StatusFile,
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === '--extract') {
    if (!args[1]) throw new Error('Pass the path of an AuditSphere checkout');
    writeFileSync(REV23_FILE, `${JSON.stringify(extract(args[1]), null, 2)}\n`);
  } else {
    const { rev, status } = load();
    const issues = problems(rev, status);
    if (issues.length) {
      console.error(issues.join('\n'));
      process.exit(1);
    }
    const text = summary(rev, status);
    if (args[0] === '--check') {
      if (readFileSync(SUMMARY_FILE, 'utf8') !== text) {
        console.error('docs/parity/traceability/README.md is stale; run bun scripts/parity/traceability.ts');
        process.exit(1);
      }
    } else {
      writeFileSync(SUMMARY_FILE, text);
    }
  }
}
