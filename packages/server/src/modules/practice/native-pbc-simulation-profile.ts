import { z } from 'zod';

const id = z.guid().toLowerCase().refine(value => value !== '00000000-0000-0000-0000-000000000000');
type LocalProfile = Readonly<{ NODE_ENV?: string | undefined; DEV_AUTH_ENABLED?: string | undefined; NATIVE_PBC_LOCAL_SIMULATION_POLICY_ID?: string | undefined }>;

/** Only chooses a rehearsal profile. All permission and policy checks remain mandatory in PostgreSQL. */
export function localSimulationPolicy(env: LocalProfile, fixture?: Readonly<{ policyId: string }>): string | undefined {
  const candidate = env.NODE_ENV === 'test'
    ? fixture?.policyId
    : env.NODE_ENV === 'development' && env.DEV_AUTH_ENABLED === 'true' && !fixture
      ? env.NATIVE_PBC_LOCAL_SIMULATION_POLICY_ID
      : undefined;
  const valid = id.safeParse(candidate);
  return valid.success ? valid.data : undefined;
}
