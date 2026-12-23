import 'reflect-metadata';
import 'dotenv/config';
process.env.SERVICE_NAME = 'auditsphere-worker';
// The worker entry only: the package root also loads every HTTP controller.
const { runWorker } = await import('@auditsphere/server/worker');
runWorker().catch(error => { console.error(error); process.exitCode = 1; });
