import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

// This selects extra Angular UI coverage only. Every existing gate runs unconditionally.
export function affectsUi(paths: string[]) {
  return paths.some((path) => !/^(?:docs\/|apps\/(?:web|api|worker)\/|(?:README|AGENTS|CLAUDE)\.md$)/.test(path));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.env.UI_BASE_SHA;
  const diff =
    base && /^[a-f0-9]{40}$/.test(base)
      ? spawnSync('git', ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD', '--'], { encoding: 'utf8' })
      : undefined;
  // Shallow history, dispatch and unknown inputs all select the full UI suite.
  const affected = diff?.status !== 0 || affectsUi(diff.stdout.split('\0').filter(Boolean));
  if (affected) {
    const run = spawnSync(process.execPath, ['--bun', 'run', 'test:ui'], { stdio: 'inherit' });
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
  } else console.log('No changes to UI sources or shared inputs.');
}
