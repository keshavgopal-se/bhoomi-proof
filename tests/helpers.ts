import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { FakeClock } from '../src/clock.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { createPool, type Db } from '../src/db.js';
import { createMockAdapters, type AdapterSet } from '../src/ingestion/adapters/mockAdapters.js';
import { OutageSwitch } from '../src/ingestion/outage.js';
import { IngestionWorker } from '../src/ingestion/worker.js';
import { RecordingNotifier } from '../src/notify.js';
import { createRedis, type RedisClient } from '../src/redis.js';

export interface TestContext {
  config: AppConfig;
  db: Db;
  redis: RedisClient;
  clock: FakeClock;
  notifier: RecordingNotifier;
  outages: OutageSwitch;
  adapters: AdapterSet;
  worker: IngestionWorker;
  app: FastifyInstance;
  http: ReturnType<typeof request>;
  close(): Promise<void>;
}

export async function createTestContext(overrides: Partial<AppConfig> = {}): Promise<TestContext> {
  const config = loadConfig({ govtCallTimeoutMs: 200, ...overrides });
  const db = createPool(config.databaseUrl);
  const redis = createRedis(config.redisUrl);
  const clock = new FakeClock();
  const notifier = new RecordingNotifier();
  const outages = new OutageSwitch(redis);
  const adapters = createMockAdapters(db, outages);
  const worker = new IngestionWorker({ db, redis, clock, config, adapters, notifier });
  const app = await buildApp({ config, db, redis, clock, worker, logger: process.env.TEST_LOG === '1' });
  await app.ready();
  return {
    config, db, redis, clock, notifier, outages, adapters, worker, app,
    http: request(app.server),
    async close() {
      await app.close();
      await db.end();
      redis.disconnect();
    },
  };
}

export async function resetState(ctx: TestContext): Promise<void> {
  await ctx.db.query(
    `TRUNCATE verification_events, listing_disputes, listing_passes, plot_media, ingestion_jobs,
              plot_snapshot_history, plot_verifications, users RESTART IDENTITY CASCADE`,
  );
  await ctx.redis.flushdb();
  ctx.notifier.sent.length = 0;
  ctx.clock.set(new Date('2026-12-13T10:00:00Z'));
}

let phoneSeq = 0;
export async function login(ctx: TestContext, role: 'OWNER' | 'BROKER' | 'BUYER' | 'ADMIN' = 'OWNER') {
  phoneSeq += 1;
  const phone = `+9199${String(10000000 + phoneSeq).slice(-8)}`;
  const res = await ctx.http.post('/api/v1/dev/login').send({ phone_e164: phone, role });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { token: res.body.token as string, userId: res.body.user_id as string, auth: `Bearer ${res.body.token}` };
}

/** Metre offsets in the mock Kollegal layout (seeds/002) -> WGS84 lat/lng. */
export async function localPoint(ctx: TestContext, dx: number, dy: number): Promise<{ lat: number; lng: number }> {
  const { rows } = await ctx.db.query<{ lng: number; lat: number }>(
    `SELECT ST_X(g) AS lng, ST_Y(g) AS lat FROM bp_mock_local_point($1, $2) g`,
    [dx, dy],
  );
  return rows[0]!;
}

/** Closed GeoJSON polygon from metre-offset vertices. */
export async function localPolygon(ctx: TestContext, vertices: [number, number][]) {
  const ring: [number, number][] = [];
  for (const [dx, dy] of vertices) {
    const p = await localPoint(ctx, dx, dy);
    ring.push([p.lng, p.lat]);
  }
  ring.push(ring[0]!);
  return { type: 'Polygon' as const, coordinates: [ring] };
}

export function rect(x1: number, y1: number, x2: number, y2: number): [number, number][] {
  return [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
}

export async function submit(ctx: TestContext, auth: string, body: Record<string, unknown>) {
  return ctx.http
    .post('/api/v1/plots/submit')
    .set('Authorization', auth)
    .send({ client_capture_uuid: randomUUID(), ...body });
}

/** Run the worker until no job is due at the current fake time. */
export async function drain(ctx: TestContext, maxPasses = 20) {
  const all = [];
  for (let i = 0; i < maxPasses; i++) {
    const r = await ctx.worker.runOnce(50);
    if (r.length === 0) break;
    all.push(...r);
  }
  return all;
}

export async function getStatus(ctx: TestContext, auth: string, plotId: string, lang?: string) {
  const res = await ctx.http.get(`/api/v1/plots/${plotId}/status${lang ? `?lang=${lang}` : ''}`).set('Authorization', auth);
  if (res.status !== 200) throw new Error(`status failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}
