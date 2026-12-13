import type { AdKitWorker } from './adkit/worker.js';
import { systemClock, type Clock } from './clock.js';
import { loadConfig, type AppConfig } from './config.js';
import { createPool, type Db } from './db.js';
import { createMockAdapters } from './ingestion/adapters/mockAdapters.js';
import { OutageSwitch } from './ingestion/outage.js';
import { IngestionWorker } from './ingestion/worker.js';
import { LogNotifier } from './notify.js';
import { createRedis, type RedisClient } from './redis.js';
import { createServices, type Services } from './services/index.js';

type Log = { info: (o: object, m: string) => void; warn: (o: object, m: string) => void; error: (o: object, m: string) => void };

export interface Runtime {
  config: AppConfig;
  db: Db;
  redis: RedisClient;
  clock: Clock;
  worker: IngestionWorker;
  adKitWorker: AdKitWorker;
  services: Services;
  close(): Promise<void>;
}

export async function createRuntime(log?: Log): Promise<Runtime> {
  const config = loadConfig();
  const db = createPool(config.databaseUrl);
  const redis = createRedis(config.redisUrl);
  const clock = systemClock;
  const notifier = new LogNotifier(log ? (o, m) => log.info(o, m) : undefined);
  const services = await createServices({ config, db, redis, clock, notifier, log });
  const adapters = createMockAdapters(db, new OutageSwitch(redis));
  const worker = new IngestionWorker({
    db, redis, clock, config, adapters, notifier, log,
    onSnapshotSealed: services.onSnapshotSealed,
  });
  return {
    config, db, redis, clock, worker, services, adKitWorker: services.adKitWorker,
    async close() {
      await worker.stop();
      await services.adKitWorker.stop();
      await db.end();
      redis.disconnect();
    },
  };
}
