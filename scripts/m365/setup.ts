/**
 * bun run setup:m365 --tenant <tenant ID> --web-origin https://audit.example.com --site https://contoso.sharepoint.com/sites/audit
 *   [--control-site https://contoso.sharepoint.com/sites/other] [--sender audit@contoso.com] [--env-file .env] [--apply] [--rotate-secrets]
 *
 * Signs a tenant administrator in, shows every change, and makes them only after the administrator confirms (or with
 * --apply when no one is at the keyboard). Secrets go only to the environment file, which is kept private to its owner.
 * See docs/microsoft365/tenant-setup.md.
 */
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { Graph, SetupError, effectiveControlSite, parseEnvText, parseSetupArgs, reconcileTenant, signInAdministrator, updateEnvText } from './setup-lib.ts';

async function confirm(count: number): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await prompt.question(`Type apply to make these ${count} changes, or anything else to stop: `)).trim() === 'apply'; }
  finally { prompt.close(); }
}

function writePrivate(path: string, text: string): void {
  const temporary = join(dirname(path), `.${randomBytes(8).toString('hex')}.setup-m365.tmp`);
  writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' });
  chmodSync(temporary, 0o600);
  renameSync(temporary, path);
}

async function main(): Promise<void> {
  const options = parseSetupArgs(process.argv.slice(2));
  if (!existsSync(options.envFile)) throw new SetupError(`${options.envFile} does not exist; run bun run setup:local first, or name the file with --env-file`);
  const current = parseEnvText(readFileSync(options.envFile, 'utf8'));
  options.controlSiteUrl = effectiveControlSite(options, current);
  const token = await signInAdministrator(options, fetch, line => console.log(line));
  const graph = new Graph(options.graphRoot, token, fetch);
  const plan = await reconcileTenant(graph, { ...options, apply: false }, current);
  console.log(plan.changes.length ? `\nChanges in tenant ${options.tenantId}:\n${plan.changes.map(change => `- ${change}`).join('\n')}` : '\nThe tenant already matches. Nothing to change in Microsoft 365.');
  let result = plan;
  if (plan.changes.length) {
    if (!options.apply && !(await confirm(plan.changes.length))) { console.log('Stopped. Nothing was changed.'); return; }
    result = await reconcileTenant(graph, { ...options, apply: true }, current);
    if (!result.complete) throw new SetupError('Setup could not finish; run it again to see what is left');
  }
  const updates = { ...result.env, ...result.secrets };
  const before = readFileSync(options.envFile, 'utf8');
  const after = updateEnvText(before, updates);
  if (after !== before) writePrivate(options.envFile, after);
  console.log(`\nUpdated ${options.envFile}: ${Object.keys(updates).sort().join(', ') || 'nothing'}. Secret values were not shown.`);
  for (const note of result.notes) console.log(`\n${note}`);
  console.log('\nRestart the API and worker so they read the new settings.');
}

main().catch(error => {
  console.error(error instanceof SetupError ? error.message : 'Setup stopped on an unexpected error. Nothing more was changed.');
  process.exit(1);
});
