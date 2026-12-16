import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const sourceList = '/etc/apt/sources.list.d/ubuntu.sources';
const aptOptions = [
  '-o', `Dir::Etc::sourcelist=${sourceList}`,
  '-o', 'Dir::Etc::sourceparts=-',
  '-o', 'APT::Update::Error-Mode=any',
  '-o', 'Acquire::Retries=2',
];

export function chromiumDependencyPackages(dryRun: string): string[] {
  // Playwright's pinned Linux install-deps dry run prints one proposed command.
  // Consume only Debian package names; never execute that shell command.
  const match = /^(?:(?:sudo -- )?sh|su root) -c (["'])apt-get update *&& *apt-get install -y --no-install-recommends ([a-z0-9][a-z0-9+.-]*(?: +[a-z0-9][a-z0-9+.-]*)*)\1$/
    .exec(dryRun.trim());
  if (!match) throw new Error('Unrecognized pinned Playwright Chromium dependency plan');
  const packages = match[2].split(/ +/);
  if (new Set(packages).size !== packages.length) throw new Error('Duplicate Chromium dependency names');
  return packages;
}

if (import.meta.main) {
  const { GITHUB_ACTIONS, RUNNER_ENVIRONMENT, RUNNER_OS } = process.env;
  if (GITHUB_ACTIONS !== 'true' || RUNNER_ENVIRONMENT !== 'github-hosted' || RUNNER_OS !== 'Linux' ||
      !/^VERSION_CODENAME=noble$/m.test(readFileSync('/etc/os-release', 'utf8')) ||
      !statSync(sourceList).isFile()) {
    throw new Error('Chromium CI installer requires a hosted Ubuntu 24.04 runner');
  }
  const bun = process.execPath;
  const plan = execFileSync(bun, ['--bun', 'run', '--silent', 'playwright', 'install-deps', '--dry-run', 'chromium'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  });
  const packages = chromiumDependencyPackages(plan);
  // The GitHub image's unrelated Microsoft product feed can fail apt update
  // before Playwright installs anything. Use the runner's signed Ubuntu source
  // only for these commands, without editing global apt configuration.
  for (const args of [['update'], ['install', '-y', '--no-install-recommends', ...packages]]) {
    execFileSync('sudo', ['-n', 'apt-get', ...aptOptions, ...args], { stdio: 'inherit' });
  }
  execFileSync(bun, ['--bun', 'run', 'playwright', 'install', '--only-shell', 'chromium'], { stdio: 'inherit' });
}
