import { readFileSync, writeFileSync } from 'node:fs';
import { SETTING_CATEGORIES, SETTINGS, settingsOf, type SettingLevel } from '../packages/server/src/platform/settings-catalogue.js';

/** Writes the table of docs/guides/16-settings.md from the list the application uses. With --check it only compares. */
const FILE = 'docs/guides/16-settings.md', START = '<!-- settings:start -->', END = '<!-- settings:end -->';
const LEVELS: Record<SettingLevel, string> = { FIRM: 'firm', SERVICE: 'service', ENGAGEMENT: 'engagement' };
const table = SETTING_CATEGORIES.map(category => [
  `### ${SETTINGS[category].label}`, '',
  `Approved by a firm-wide ${SETTINGS[category].approver === 'PARTNER' ? 'Partner, or for one engagement by its Engagement Partner' : 'administrator'}.`, '',
  '| Setting | Recommended | Allowed | Where | What it does | Why this value |', '| :--- | :--- | :--- | :--- | :--- | :--- |',
  ...Object.values(settingsOf(category)).map(item =>
    `| ${item.label} | ${item.standard} ${item.unit} | ${item.min} to ${item.max} | ${item.levels.map(level => LEVELS[level]).join(', ')} | ${item.description} ${item.impact} | ${item.reason} |`),
].join('\n')).join('\n\n');
const text = readFileSync(FILE, 'utf8'), from = text.indexOf(START) + START.length, to = text.indexOf(END);
if (from < START.length || to < from) throw new Error(`${FILE} has no place for the settings`);
const next = `${text.slice(0, from)}\n\n${table}\n\n${text.slice(to)}`;
if (process.argv.includes('--check')) { if (next !== text) throw new Error(`${FILE} is out of date. Run bun scripts/settings-reference.ts`); console.log('Settings reference is current'); }
else writeFileSync(FILE, next);
