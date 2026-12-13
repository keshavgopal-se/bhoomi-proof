import { buildApp } from './app.js';
import { createRuntime } from './runtime.js';

const consoleLog = {
  info: (o: object, m: string) => console.log(`[worker] ${m}`, JSON.stringify(o)),
  warn: (o: object, m: string) => console.warn(`[worker] ${m}`, JSON.stringify(o)),
  error: (o: object, m: string) => console.error(`[worker] ${m}`, o),
};

const rt = await createRuntime(consoleLog);
const app = await buildApp({ config: rt.config, db: rt.db, redis: rt.redis, clock: rt.clock, worker: rt.worker, services: rt.services, logger: true });

if (rt.config.workerEnabled) {
  rt.worker.start();
  rt.adKitWorker.start();
}
await app.listen({ port: rt.config.port, host: '0.0.0.0' });
app.log.info(
  `BhoomiProof API on :${rt.config.port} (worker ${rt.config.workerEnabled ? 'on' : 'off'}, dev endpoints ${rt.config.devEndpointsEnabled ? 'on' : 'off'})`,
);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, async () => {
    await app.close();
    await rt.close();
    process.exit(0);
  });
}
