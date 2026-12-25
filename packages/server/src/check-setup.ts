import 'dotenv/config';
import { checkSetup } from './platform/setup-check.js';

/** `bun run setup:check`, or in the container `bun packages/server/dist/check-setup.js`. Ends with 1 when something needs repair. */
const findings = await checkSetup();
const sign = { ok: 'OK      ', off: 'OFF     ', problem: 'PROBLEM ' } as const;
for (const { item, state, text } of findings) console.log(`${sign[state]} ${item}: ${text}`);
const open = findings.filter(finding => finding.state === 'problem').length;
console.log(open ? `\n${open} ${open === 1 ? 'problem needs' : 'problems need'} repair. docs/EXTERNAL-CONFIGURATION.md explains each setting.` : '\nThe installation is ready to start.');
process.exit(open ? 1 : 0);
