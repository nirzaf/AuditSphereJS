import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const repository = 'nirzaf/AuditSphereJS';
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const id = z.number().int().positive();
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const required = new Map<string, string[]>([
  ['static', ['Run bun --bun run lint', 'Run bun --bun run typecheck:built', 'Run bun --bun run contracts:check', 'Run bun audit --audit-level=moderate']],
  ['unit', ['Run bun --bun run test:unit']],
  ['e2e', ['Run bun --bun run test:e2e']],
  ['image', ['Run bun --bun run smoke:linux', 'Package verified build']],
  ['publish-web-assets', ['Publish public web assets']],
]);
for (const shard of [1, 2, 3]) required.set(`ui (${shard})`, ['Test affected Angular UI and shared dependencies']);
for (const shard of ['browser', 2, 3, 4, 5, 6, 7]) required.set(`integration (${shard})`, ['Run integration shard']);

function requireEvidence(condition: unknown, field: string): asserts condition {
  if (!condition) throw new Error('Missing or inconsistent candidate evidence: ' + field);
}

export function verifyJobs(commit: string, run: number, attempt: number, input: unknown) {
  const job = z.object({ id, name: z.string(), run_id: z.literal(run), head_sha: z.literal(commit),
    run_attempt: id.max(attempt), status: z.literal('completed'), conclusion: z.literal('success'),
    steps: z.array(z.object({ name: z.string(), conclusion: z.string() })) });
  const { jobs, total_count } = z.object({ jobs: z.array(job), total_count: id }).parse(input);
  requireEvidence(total_count === required.size && jobs.length === total_count && new Set(jobs.map(j => j.id)).size === total_count, 'job inventory');
  requireEvidence(jobs.some(job => job.run_attempt === attempt), 'latest attempt');
  return Array.from(required, ([name, steps]) => {
    const match = jobs.find(j => j.name === name);
    requireEvidence(match && steps.every(step => match.steps.some(s => s.name === step && s.conclusion === 'success')), name);
    return { name, id: match.id, attempt: match.run_attempt, steps };
  });
}

export function verifyUi(log: string, shard: number, total: number) {
  const text = stripVTControlCharacters(log);
  const count = Math.ceil((total - shard + 1) / 3);
  const plans = [...text.matchAll(/Angular UI shard (\d+)\/3 runs (\d+) of (\d+) files/g)];
  const results = [...text.matchAll(/Test Files\s+(\d+) passed \((\d+)\)/g)];
  requireEvidence(count > 0 && plans.length === 1 && plans[0].slice(1).join(',') === [shard, count, total].join(',') &&
    results.length === 1 && results[0].slice(1).every(value => Number(value) === count), 'UI shard ' + shard);
  return { shard, passedFiles: count };
}

export function verifyArtifacts(commit: string, run: number, input: unknown) {
  const { total_count, artifacts } = z.object({ total_count: id, artifacts: z.array(z.object({ name: z.string() }).passthrough()) }).parse(input);
  requireEvidence(total_count === artifacts.length, 'artifact inventory');
  return ['verified-build', 'compatibility-image'].map(prefix => {
    const name = prefix + '-' + commit;
    const matches = artifacts.filter(item => item.name === name);
    requireEvidence(matches.length === 1, prefix);
    return z.object({ id, name: z.literal(name), digest, expired: z.literal(false), size_in_bytes: id,
      workflow_run: z.object({ id: z.literal(run), head_sha: z.literal(commit) }) }).parse(matches[0]);
  });
}

export function verifyPublication(commit: string, tag: unknown, release: unknown) {
  const name = 'build-' + commit;
  z.object({ ref: z.literal('refs/tags/' + name), object: z.object({ type: z.literal('commit'), sha: z.literal(commit) }) }).parse(tag);
  const receipt = z.object({ id, draft: z.literal(false), prerelease: z.literal(true), tag_name: z.literal(name),
    target_commitish: z.literal(commit), assets: z.array(z.object({ name: z.string(), digest, size: id })).length(2) }).parse(release);
  const web = receipt.assets.find(asset => asset.name === 'web.tar.gz');
  const checksum = receipt.assets.find(asset => asset.name === 'web-SHA256SUMS');
  requireEvidence(web && checksum, 'published files');
  const line = web.digest.slice(7) + '  web.tar.gz\n';
  requireEvidence(checksum.size === line.length && checksum.digest === 'sha256:' + createHash('sha256').update(line).digest('hex'),
    'published checksum');
  return receipt;
}

// Never forward raw job logs, command errors or private environment values into the receipt.
function read(command: string, ...args: string[]) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 60_000 });
  requireEvidence(result.status === 0, command + ' read');
  return result.stdout;
}
function collect(run: number) {
  const git = (...args: string[]) => read('git', ...args);
  const commit = sha.parse(git('rev-parse', 'HEAD').trim());
  const api = (path: string) => read('gh', 'api', '--hostname', 'github.com', 'repos/' + repository + '/' + path, '--allow-escape-sequences');
  const base = 'actions/runs/' + run;
  const metadata = () => z.object({ id: z.literal(run), head_sha: z.literal(commit), head_branch: z.literal('main'),
    repository: z.object({ full_name: z.literal(repository) }), path: z.literal('.github/workflows/ci.yml'),
    event: z.enum(['push', 'workflow_dispatch']), status: z.literal('completed'), conclusion: z.literal('success'), run_attempt: id,
  }).parse(JSON.parse(api(base)));
  const workflow = metadata();
  const jobs = verifyJobs(commit, run, workflow.run_attempt, JSON.parse(api(base + '/jobs?filter=latest&per_page=100')));
  const total = git('ls-tree', '-r', '--name-only', commit, 'apps/ui/src').split('\n').filter(file => /\.(spec|test)\.ts$/.test(file)).length;
  const ui = [1, 2, 3].map(shard => {
    const job = jobs.find(item => item.name === `ui (${shard})`)!;
    return verifyUi(api('actions/jobs/' + job.id + '/logs'), shard, total);
  });
  const artifacts = verifyArtifacts(commit, run, JSON.parse(api(base + '/artifacts?per_page=100')));
  const publication = verifyPublication(commit, JSON.parse(api('git/ref/tags/build-' + commit)), JSON.parse(api('releases/tags/build-' + commit)));
  const migrations = git('ls-tree', '-r', '--name-only', commit, 'prisma/migrations').split('\n').filter(path => path.endsWith('/migration.sql'));
  requireEvidence(migrations.length, 'migration scripts');
  const inputs = ['requirements.html', 'package.json', '.node-version', 'bun.lock', 'skills-lock.json', 'prisma/migrations/migration_lock.toml', 'prisma/schema.prisma', '.github/workflows/ci.yml'];
  const files = Object.fromEntries(inputs.map(file => [file, createHash('sha256').update(git('show', commit + ':' + file)).digest('hex')]));
  const tree = sha.parse(git('rev-parse', commit + ':prisma/migrations').trim());
  requireEvidence(metadata().run_attempt === workflow.run_attempt, 'run attempt changed');
  return { commit, workflow, jobs, ui, artifacts, publication, sha256: files, migrations: { gitTree: tree, scripts: migrations.length },
    externalProviders: 'unverified', professionalApproval: 'unverified', productionRelease: 'not authorized' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const value = process.argv[2] ?? '';
    requireEvidence(/^[1-9]\d*$/.test(value), 'GitHub Actions run ID');
    console.log(JSON.stringify(collect(id.parse(Number(value))), null, 2));
  } catch (error) {
    console.error(error instanceof Error && error.message.startsWith('Missing or inconsistent candidate evidence:')
      ? error.message : 'Candidate evidence could not be verified. Check the commit, run, job steps and artifact metadata.');
    process.exitCode = 1;
  }
}
