import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { verifyArtifacts, verifyJobs, verifyPublication, verifyUi } from '../scripts/candidate-evidence.js';

const commit = 'a'.repeat(40);
const run = 123;
const hash = 'b'.repeat(64);

test('[AC-53] a successful UI job must actually run the complete assigned shard', () => {
  const plan = 'Angular UI shard 1/3 runs 88 of 262 files';
  const summary = 'Test Files  \x1b[32m88 passed\x1b[0m (88)';
  const log = plan + '\n' + summary;
  expect(verifyUi(log, 1, 262).passedFiles).toBe(88);
  for (const incomplete of ['No changes to UI sources or shared inputs.', plan, summary, log + '\n' + log,
    log.replace('88 passed', '87 passed'), log.replace('262', '261')]) {
    expect(() => verifyUi(incomplete, 1, 262)).toThrow();
  }
  expect(() => verifyUi(log, 2, 262)).toThrow();
});

test('[AC-53] partial attempts, skipped steps and mixed commits cannot supply a green job inventory', () => {
  const gates = [
    ['static', 'Run bun --bun run lint', 'Run bun --bun run typecheck:built', 'Run bun --bun run contracts:check', 'Run bun audit --audit-level=moderate'],
    ['unit', 'Run bun --bun run test:unit'], ['e2e', 'Run bun --bun run test:e2e'],
    ['image', 'Run bun --bun run smoke:linux', 'Package verified build'], ['publish-web-assets', 'Publish public web assets'],
    ...[1, 2, 3].map(n => [`ui (${n})`, 'Test affected Angular UI and shared dependencies']),
    ...['browser', 2, 3, 4, 5, 6, 7].map(n => [`integration (${n})`, 'Run integration shard']),
  ];
  const jobs = gates.map(([name, ...steps], i) => ({ id: i + 1, name, run_id: run, head_sha: commit, run_attempt: i === 3 ? 2 : 1,
    status: 'completed', conclusion: 'success', steps: steps.map(name => ({ name, conclusion: 'success' })) }));
  const check = () => verifyJobs(commit, run, 2, { total_count: 15, jobs });
  expect(check().find(job => job.name === 'image')?.attempt).toBe(2);
  for (const change of [{ name: 'unit' }, { head_sha: 'c'.repeat(40) }, { run_id: 321 }, { run_attempt: 3 },
    { conclusion: 'failure' }, { steps: [{ name: 'Run integration shard', conclusion: 'skipped' }] }]) {
    const original = jobs[14];
    jobs[14] = { ...original, ...change };
    expect(check).toThrow();
    jobs[14] = original;
  }
  jobs.pop();
  expect(check).toThrow();
});

test('[AC-53] require both unexpired build artifacts from the selected run', () => {
  const artifacts = ['verified-build', 'compatibility-image'].map((prefix, i) => ({ id: i + 1, name: prefix + '-' + commit,
    digest: 'sha256:' + hash, size_in_bytes: 42, expired: false, workflow_run: { id: run, head_sha: commit } }));
  const check = () => verifyArtifacts(commit, run, { total_count: artifacts.length, artifacts });
  expect(check()).toHaveLength(2);
  for (const change of [{ expired: true }, { digest: '' }, { workflow_run: { id: 456, head_sha: commit } }, { size_in_bytes: 0 }]) {
    const original = artifacts[0];
    artifacts[0] = { ...original, ...change };
    expect(check).toThrow();
    artifacts[0] = original;
  }
  artifacts.pop();
  expect(check).toThrow();
});

test('[AC-53] published checksum must describe the web asset at the exact commit tag', () => {
  const tag = { ref: 'refs/tags/build-' + commit, object: { type: 'commit', sha: commit } };
  const line = hash + '  web.tar.gz\n';
  const release = { id: 1, tag_name: 'build-' + commit, draft: false, prerelease: true, target_commitish: commit,
    assets: [{ name: 'web.tar.gz', size: 123, digest: 'sha256:' + hash },
      { name: 'web-SHA256SUMS', size: line.length, digest: 'sha256:' + createHash('sha256').update(line).digest('hex') }] };
  expect(verifyPublication(commit, tag, release).id).toBe(1);
  expect(() => verifyPublication(commit, tag, { ...release, draft: true })).toThrow();
  expect(() => verifyPublication(commit, { ...tag, object: { type: 'commit', sha: 'd'.repeat(40) } }, release)).toThrow();
  release.assets[0].digest = 'sha256:' + 'e'.repeat(64);
  expect(() => verifyPublication(commit, tag, release)).toThrow();
});
