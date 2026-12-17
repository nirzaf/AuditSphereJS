import { expect, test } from 'bun:test';
import { localSimulationPolicy } from '../src/modules/practice/native-pbc-simulation-profile.js';

const policyId = 'dc39909d-b7a7-4cda-b028-6a030c65a972';
const dev = { NODE_ENV: 'development', DEV_AUTH_ENABLED: 'true', NATIVE_PBC_LOCAL_SIMULATION_POLICY_ID: policyId };

test('PBC simulation is unavailable in production or an unspecified runtime, even with test injection', () => {
  for (const NODE_ENV of ['production', '', 'qa', 'Development']) {
    expect(localSimulationPolicy({ ...dev, NODE_ENV })).toBeUndefined();
    expect(localSimulationPolicy({ ...dev, NODE_ENV }, { policyId })).toBeUndefined();
  }
  expect(localSimulationPolicy({})).toBeUndefined();
});

test('PBC simulation separates test injection from deliberate local development opt-in', () => {
  expect(localSimulationPolicy(dev)).toBe(policyId);
  expect(localSimulationPolicy({ ...dev, DEV_AUTH_ENABLED: 'false' })).toBeUndefined();
  expect(localSimulationPolicy(dev, { policyId })).toBeUndefined();
  expect(localSimulationPolicy({ ...dev, NODE_ENV: 'test' })).toBeUndefined();
  expect(localSimulationPolicy({ NODE_ENV: 'test' }, { policyId })).toBe(policyId);
  for (const candidate of ['', 'bad', '00000000-0000-0000-0000-000000000000']) {
    expect(localSimulationPolicy({ ...dev, NATIVE_PBC_LOCAL_SIMULATION_POLICY_ID: candidate })).toBeUndefined();
    expect(localSimulationPolicy({ NODE_ENV: 'test' }, { policyId: candidate })).toBeUndefined();
  }
});
