import { describe, expect, it } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, frontmatter } from '../scripts/verify-agent-skills.ts';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'skills-'));
  cpSync('.claude/skills', join(root, '.claude/skills'), { recursive: true });
  cpSync('skills-lock.json', join(root, 'skills-lock.json'));
  return root;
}

describe('project agent skills', () => {
  it('lists exactly the pinned, approved and discoverable skills', () => {
    expect(check()).toBe(10);
  });

  it('parses quoted and plain frontmatter fields', () => {
    expect(frontmatter('---\nname: a-b\ndescription: "Quoted text here"\n---\nbody')).toEqual({ name: 'a-b', description: 'Quoted text here' });
    expect(frontmatter('no frontmatter')).toBeNull();
  });

  it('rejects an unapproved source, an unpinned commit, a renamed skill and an unlisted folder', () => {
    const cases = [
      (root: string) => { const lock = JSON.parse(readFileSync(join(root, 'skills-lock.json'), 'utf8')); lock.skills.nestjs.source = 'someone/else'; writeFileSync(join(root, 'skills-lock.json'), JSON.stringify(lock)); },
      (root: string) => { const lock = JSON.parse(readFileSync(join(root, 'skills-lock.json'), 'utf8')); lock.skills.impeccable.commit = 'main'; writeFileSync(join(root, 'skills-lock.json'), JSON.stringify(lock)); },
      (root: string) => { const file = join(root, '.claude/skills/nestjs/SKILL.md'); writeFileSync(file, readFileSync(file, 'utf8').replace('name: nestjs', 'name: nest')); },
      (root: string) => { mkdirSync(join(root, '.claude/skills/stray')); writeFileSync(join(root, '.claude/skills/stray/SKILL.md'), '---\nname: stray\ndescription: an unreviewed extra skill\n---'); },
    ];
    for (const mutate of cases) {
      const root = fixture();
      try {
        mutate(root);
        expect(() => check(root)).toThrow();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
});
