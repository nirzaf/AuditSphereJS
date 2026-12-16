import { expect, test } from 'bun:test';
import { chromiumDependencyPackages } from '../scripts/install-ci-chromium.ts';

const deps = 'libatk1.0-0t64 libx11-6 libxcb1 fonts-noto-color-emoji';
const aptPlan = 'apt-get update&& apt-get install -y --no-install-recommends ';

test('reads the pinned Playwright plan as package names without interpreting shell syntax', () => {
  expect(chromiumDependencyPackages(`sudo -- sh -c "${aptPlan}${deps}"\n`)).toEqual(deps.split(' '));
  expect(chromiumDependencyPackages(`sh -c '${aptPlan}${deps}'`)).toEqual(deps.split(' '));
  expect(chromiumDependencyPackages(`su root -c "${aptPlan}${deps}"`)).toEqual(deps.split(' '));
});

test('fails closed on absent, changed, or widened dependency plans', () => {
  for (const unsuitable of [
    '',
    `sudo -- sh -c "${aptPlan}"`,
    `sudo -- sh -c "${aptPlan}--no-install-recommends"`,
    `sudo -- sh -c "${aptPlan}${deps}"\nunexpected output`,
    `sudo -- sh -c "${aptPlan}${deps} libx11-6"`,
  ]) expect(() => chromiumDependencyPackages(unsuitable)).toThrow();
});
