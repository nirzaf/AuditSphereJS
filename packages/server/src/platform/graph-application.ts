/** Check application identity on a direct client-credentials response. Each adapter enforces its own roles. */
export function matchesGraphApplication(claims: Record<string, unknown>, clientId: string) {
  // Either token version may identify the client. Every supplied identifier must agree.
  const clients = [claims.appid, claims.azp].filter(value => value !== undefined);
  return clients.length > 0 && clients.every(value => typeof value === 'string' && value.toLowerCase() === clientId.toLowerCase())
    && claims.scp === undefined && (claims.idtyp === undefined || claims.idtyp === 'app');
}
