import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolveSettings } from '../src/platform/firm-settings.js';
import { SETTING_CATEGORIES, SETTINGS, settingPairs, settingsOf, settingText } from '../src/platform/settings-catalogue.js';

describe('business settings', () => {
  it('gives every setting a recommended value within its limits, with a reason and an effect', () => {
    for (const category of SETTING_CATEGORIES) {
      for (const [key, setting] of Object.entries(settingsOf(category))) {
        for (const value of [setting.standard, setting.min, setting.max]) expect(settingText(setting).test(value), key).toBe(true);
        expect(Number(setting.min) <= Number(setting.standard) && Number(setting.standard) <= Number(setting.max), key).toBe(true);
        for (const text of [setting.label, setting.description, setting.impact, setting.reason, setting.unit]) expect(text.length, key).toBeGreaterThan(0);
        expect(setting.levels.includes('FIRM'), key).toBe(true);
      }
      for (const pair of settingPairs(category)) for (const key of pair) expect(Object.hasOwn(settingsOf(category), key)).toBe(true);
    }
  });

  it('has the same limits in the database', () => {
    // Later migrations add rows. Together they are the list of the application.
    const sql = readdirSync('prisma/migrations').filter(name => name >= '202612240015' && name !== 'migration_lock.toml')
      .map(name => readFileSync(`prisma/migrations/${name}/migration.sql`, 'utf8')).join('\n');
    const rows = [...sql.matchAll(/^  \('(\w+)', '(\w+)', ([\d.]+), ([\d.]+), (\d), '\{([A-Z,]+)\}'\)/gm)].map(([, ...row]) => row.join(' '));
    expect(rows.sort()).toEqual(SETTING_CATEGORIES.flatMap(category => Object.entries(settingsOf(category)).map(([key, { min, max, kind, levels }]) =>
      [category, key, min, max, kind === 'percent' ? 4 : 0, levels.join(',')].join(' '))).sort());
  });

  it('is described in the settings guide', () => {
    const { status, stderr } = spawnSync(process.execPath, ['scripts/settings-reference.ts', '--check'], { encoding: 'utf8' });
    expect([status, stderr]).toEqual([0, '']);
  });

  it('takes the narrowest value that exists, then the recommended one', () => {
    const firm = { minFieldworkDays: '20', reminderDays: '10' }, service = { minFieldworkDays: '30' };
    expect(resolveSettings('PLANNING', [undefined, service, firm])).toMatchObject({ minFieldworkDays: '30', reminderDays: '10', minReviewDays: SETTINGS.PLANNING.settings.minReviewDays.standard });
    expect(resolveSettings('PLANNING', [{}, undefined, firm]).minFieldworkDays).toBe('20');
    expect(resolveSettings('PLANNING', []).minFieldworkDays).toBe('14');
  });
});
