import { existsSync } from 'node:fs';

// Check tracked files in CI. A source archive can run the same check without Git metadata.
const forbidden =
  /(?:\.(?:[cm]?js|jsx)$|(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$)/;
function paths() {
  if (existsSync('.git')) {
    const result = Bun.spawnSync(['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard']);
    if (result.exitCode !== 0) throw new Error('Unable to inventory workspace');
    return result.stdout.toString().split('\0');
  }
  return [...new Bun.Glob('**/*').scanSync({ dot: true })].filter(
    (path) => !/(^|\/)(node_modules|dist|\.angular|\.git|test-results|playwright-report|tmp)(\/|$)/.test(path),
  );
}
const unexpected = paths().filter(
  (path) => path !== 'bun.lock' && !/^\.(claude|agents)\/skills\//.test(path) && forbidden.test(path),
);
if (unexpected.length)
  throw new Error('Use TypeScript and one root bun.lock. Unexpected files: ' + unexpected.join(', '));
if (!(await Bun.file('bun.lock').exists())) throw new Error('Missing bun.lock');
