import { systemClock, type Clock } from './clock.js';
import { loadConfig, type AppConfig } from './config.js';
import { createPool, type Db } from './db.js';
import { createMockAdapters } from './ingestion/adapters/mockAdapters.js';
import { OutageSwitch } from './ingestion/outage.js';
import { IngestionWorker } from './ingestion/worker.js';
import { LogNotifier } from './notify.js';
import { createRedis, type RedisClient } from './redis.js';

export interface Runtime {
  config: AppConfig;
  db: Db;
  redis: RedisClient;
  clock: Clock;
  worker: IngestionWorker;
  close(): Promise<void>;
}

export function createRuntime(log?: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void; error: (o: object, m: string) => void }): Runtime {
  const config = loadConfig();
  const db = createPool(config.databaseUrl);
  const redis = createRedis(config.redisUrl);
  const clock = systemClock;
  const adapters = createMockAdapters(db, new OutageSwitch(redis));
  const worker = new IngestionWorker({
    db, redis, clock, config, adapters,
    notifier: new LogNotifier(log ? (o, m) => log.info(o, m) : undefined),
    log,
  });
  return {
    config, db, redis, clock, worker,
    async close() {
      await worker.stop();
      await db.end();
      redis.disconnect();
    },
  };
}
