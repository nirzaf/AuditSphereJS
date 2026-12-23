/** Startup validation and the pool must select the same service credential. */
export function runtimeDatabaseUrl(env: NodeJS.ProcessEnv): string | undefined {
  const worker = env.SERVICE_NAME === 'auditsphere-worker';
  if (env.NODE_ENV !== 'production') return worker ? env.WORKER_DATABASE_URL || env.DATABASE_URL : env.DATABASE_URL;

  const key = worker ? 'WORKER_DATABASE_URL' : 'DATABASE_URL';
  const value = env[key];
  // Database-free tools such as the PDF smoke import the server module without starting the API.
  // readConfiguration still requires DATABASE_URL at API startup.
  if (!worker && !value) return undefined;
  if (!value || !URL.canParse(value)) throw new Error('Invalid configuration keys: ' + key);
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname.length < 2)
    throw new Error('Invalid configuration keys: ' + key);

  // pg parses URI options after pool options. Check every occurrence, including duplicates.
  if (url.searchParams.getAll('sslmode').some(mode => mode !== 'verify-full') ||
      url.searchParams.getAll('ssl').some(flag => flag !== 'true' && flag !== '1'))
    throw new Error('Production database TLS must verify the server certificate');
  // pg replaces the pool's TLS object when the URL contains TLS options.
  // Keep the same trust root when the driver builds that replacement.
  const ca = env.DATABASE_TLS_CA_FILE;
  if (ca && url.searchParams.getAll('sslrootcert').some(path => path !== ca))
    throw new Error('Production database TLS has conflicting certificate authorities');
  if (ca && ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslnegotiation'].some(key => url.searchParams.has(key))) {
    url.searchParams.set('sslrootcert', ca);
    return url.href;
  }
  return value;
}
