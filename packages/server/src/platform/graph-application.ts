/** Check application identity on a direct client-credentials response. Each adapter enforces its own roles. */
export function matchesGraphApplication(claims: Record<string, unknown>, clientId: string) {
  // Either token version may identify the client. Every supplied identifier must agree.
  const clients = [claims.appid, claims.azp].filter(value => value !== undefined);
  return clients.length > 0 && clients.every(value => typeof value === 'string' && value.toLowerCase() === clientId.toLowerCase())
    && claims.scp === undefined && (claims.idtyp === undefined || claims.idtyp === 'app');
}

const graphAudiences = ['https://graph.microsoft.com', '00000003-0000-0000-c000-000000000000'];

/** Return the absolute expiry in milliseconds only for a currently usable Graph response. */
export function graphTokenExpiry(claims: Record<string, unknown>): number | null {
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.aud !== 'string' || !graphAudiences.includes(claims.aud)
    || typeof claims.exp !== 'number' || !Number.isSafeInteger(claims.exp) || claims.exp <= now
    || (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || !Number.isSafeInteger(claims.nbf) || claims.nbf > now)))
    return null;
  return claims.exp * 1000;
}
