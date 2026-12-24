const args = process.argv.slice(2);
const integration = args[0] === '--integration';
const roots = ['tests', 'apps/api/tests', 'packages/server/tests'];
const pattern = new Bun.Glob('**/*.test.ts');
function units(dir: string) {
  return Array.from(pattern.scanSync({ cwd: dir, dot: true }), (file) => dir + '/' + file);
}
const files = integration ? args.slice(1) : args.length ? args : roots.flatMap(units).sort();
if (!files.length) throw new Error('No explicit Bun test files were selected');
if (
  files.some(
    (file) =>
      !/^(?:tests|apps\/api\/tests|packages\/server\/tests)\/[\w./-]+\.ts$/.test(file) ||
      file.split('/').includes('..'),
  )
) {
  throw new Error('A test path is outside the test roots');
}
// Requests and worker jobs in an integration suite run with the rights of the deployed logins, not the owner's.
const loginRights = './packages/server/tests/deployed-login-rights.ts';
// Only `auditsphere_setup` may write the Microsoft 365 setup (docs/microsoft365/permission-matrix.md), so requests in these use it.
const microsoft365Setup = ['admin-m365-pbc-records-copies-ui', 'm365-installation-bootstrap', 'm365-selected-resources', 'm365-tenant-connection']
  .map((name) => `apps/api/tests/${name}.integration.ts`);
// Each integration file gets a fresh process, matching the isolation of the prior runner.
const groups = integration ? files.map((file) => [file]) : [files];
let failed = false;
for (const group of groups) {
  // Only this isolated hosted scenario inherits the integration job watchdog.
  const hostedFeeJob = integration && process.env.GITHUB_ACTIONS === 'true' &&
    group[0] === 'apps/api/tests/fee-payments-ui.integration.ts';
  const env = { ...process.env };
  delete env.AUDITSPHERE_FEE_HOSTED_JOB_WATCHDOG;
  delete env.REQUEST_LOGIN;
  if (integration && microsoft365Setup.includes(group[0]!)) env.REQUEST_LOGIN = 'auditsphere_setup';
  if (hostedFeeJob) env.AUDITSPHERE_FEE_HOSTED_JOB_WATCHDOG = '1';
  const result = Bun.spawn(
    [
      process.execPath,
      'test',
      ...(integration ? ['--preload', loginRights] : []),
      '--tsconfig-override=tsconfig.tests.json',
      '--max-concurrency=1',
      ...(hostedFeeJob ? ['--timeout', '0'] : []),
      ...group.map((file) => `./${file}`),
    ],
    { env, stdio: ['inherit', 'inherit', 'inherit'] },
  );
  const status = await result.exited;
  if (status !== 0 || result.signalCode) failed = true;
}
if (failed) process.exitCode = 1;
