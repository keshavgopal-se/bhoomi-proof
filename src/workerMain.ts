import { createRuntime } from './runtime.js';

const rt = await createRuntime({
  info: (o, m) => console.log(`[worker] ${m}`, JSON.stringify(o)),
  warn: (o, m) => console.warn(`[worker] ${m}`, JSON.stringify(o)),
  error: (o, m) => console.error(`[worker] ${m}`, o),
});
rt.worker.start();
rt.adKitWorker.start();
console.log(`[worker] ${rt.worker.workerId} polling every ${rt.config.workerPollMs}ms`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, async () => {
    await rt.close();
    process.exit(0);
  });
}
