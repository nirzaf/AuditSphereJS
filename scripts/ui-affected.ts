import { readdirSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

// This selects extra Angular UI coverage only. Every existing gate runs unconditionally.
export function affectsUi(paths: string[]) {
  return paths.some((path) => !/^(?:docs\/|apps\/(?:web|api|worker)\/|(?:README|AGENTS|CLAUDE)\.md$)/.test(path));
}

// Partition the same sorted source-relative paths on every runner. A rename is a deletion and an addition.
export function uiShard(files: string[], index: number) {
  if (![1, 2, 3].includes(index)) throw new Error('Expected a UI shard from 1 to 3');
  const selected = files
    .slice()
    .sort()
    .filter((_, i) => i % 3 === index - 1);
  if (!selected.length) throw new Error('Empty Angular UI shard');
  return selected;
}

function shardArguments(index: number) {
  const files = readdirSync('apps/ui/src', { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(spec|test)\.ts$/.test(file))
    .map((file) => file.replaceAll('\\', '/'));
  // Confirm that our partition covers the complete CLI inventory, including new test conventions.
  const list = spawnSync(process.execPath, ['--bun', 'run', 'test:ui', '--list-tests'], { encoding: 'utf8' });
  if (list.status !== 0) throw list.error ?? new Error(list.stderr);
  const cli = stripVTControlCharacters(list.stdout)
    .split(/\r?\n/)
    .map((line) => line.trim().replaceAll('\\', '/'))
    .filter((line) => line.startsWith('apps/ui/src/'))
    .map((line) => line.slice('apps/ui/src/'.length));
  if (JSON.stringify(cli.sort()) !== JSON.stringify(files.sort()))
    throw new Error('Angular UI inventory mismatch');
  const selected = uiShard(files, index);
  console.log(`Angular UI shard ${index}/3 runs ${selected.length} of ${files.length} files`);
  return selected.map((file) => '--include=' + file);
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
    const args = process.argv[2] === undefined ? [] : shardArguments(Number(process.argv[2]));
    const run = spawnSync(process.execPath, ['--bun', 'run', 'test:ui', ...args], { stdio: 'inherit' });
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
  } else console.log('No changes to UI sources or shared inputs.');
}
