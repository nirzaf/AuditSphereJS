// Verifies the project-scoped Claude Code agent skills under .claude/skills against
// skills-lock.json: every skill comes from an approved upstream at a pinned commit, is
// discoverable (SKILL.md frontmatter `name` equals its folder and has a description),
// and no unlisted or duplicate skill folders exist. See docs/guides/15-agent-skills.md.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const APPROVED_SOURCES = new Map([
  ['angular/skills', ['angular-developer']],
  ['nestjs/agent-skills', ['nestjs', 'nestjs-auth', 'nestjs-data', 'nestjs-feature', 'nestjs-production', 'nestjs-testing']],
  ['microsoft/playwright-cli', ['playwright-cli']],
  ['pbakaus/impeccable', ['impeccable']],
  ['vercel-labs/agent-skills', ['web-design-guidelines']],
]);

export function frontmatter(text: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return null;
  const fields: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const field = /^([a-z][\w-]*):\s*(.*)$/.exec(line);
    if (field) fields[field[1]] = field[2].replace(/^["']|["']$/g, '').trim();
  }
  return fields;
}

export function check(root = '.') {
  const lock: { skills: Record<string, { source: string; sourceType: string; commit: string; installMode: string }> } = JSON.parse(readFileSync(`${root}/skills-lock.json`, 'utf8'));
  const entries = Object.entries(lock.skills ?? {});
  const expected = [...APPROVED_SOURCES.values()].flat().sort();
  assert.deepEqual(entries.map(([name]) => name).sort(), expected, 'skills-lock.json must list exactly the approved skills');
  for (const [name, entry] of entries) {
    const allowed = APPROVED_SOURCES.get(entry.source);
    assert.ok(allowed?.includes(name), `${name} must come from its approved upstream, not ${entry.source}`);
    assert.equal(entry.sourceType, 'github', `${name} must be pinned to a GitHub source`);
    assert.match(entry.commit ?? '', /^[0-9a-f]{40}$/, `${name} must be pinned to a full commit SHA`);
    assert.equal(entry.installMode, 'copy', `${name} must be vendored as a reviewed copy, not a symlink`);
    const skillFile = `${root}/.claude/skills/${name}/SKILL.md`;
    assert.ok(existsSync(skillFile), `${skillFile} is missing; restore it with bunx --bun skills@1.11.0 install --frozen-lockfile`);
    const fields = frontmatter(readFileSync(skillFile, 'utf8'));
    assert.ok(fields, `${skillFile} has no YAML frontmatter, so Claude Code cannot discover it`);
    assert.equal(fields.name, name, `${skillFile} frontmatter name must equal its folder name`);
    assert.ok((fields.description ?? '').length >= 20, `${skillFile} needs a description for skill selection`);
  }
  const folders = readdirSync(`${root}/.claude/skills`).filter((entry) => statSync(`${root}/.claude/skills/${entry}`).isDirectory()).sort();
  assert.deepEqual(folders, expected, '.claude/skills must contain only locked skills (remove obsolete or conflicting ones)');
  for (const other of ['.agents/skills', 'skills']) assert.ok(!existsSync(`${root}/${other}`), `${other} would duplicate the Claude Code skills; keep one copy in .claude/skills`);
  return entries.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(`Agent skills verified: ${check()} skills from ${APPROVED_SOURCES.size} pinned upstreams.`);
}
