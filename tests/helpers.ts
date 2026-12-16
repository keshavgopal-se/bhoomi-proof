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
import { MockRazorpayClient, razorpaySignature } from '../src/payments/razorpay.js';
import { createServices, type Services } from '../src/services/index.js';

export interface TestContext {
  config: AppConfig;
  db: Db;
  redis: RedisClient;
  clock: FakeClock;
  notifier: RecordingNotifier;
  outages: OutageSwitch;
  adapters: AdapterSet;
  worker: IngestionWorker;
  services: Services;
  razorpay: MockRazorpayClient;
  app: FastifyInstance;
  http: ReturnType<typeof request>;
  close(): Promise<void>;
}

export async function createTestContext(overrides: Partial<AppConfig> = {}): Promise<TestContext> {
  const config = loadConfig({ govtCallTimeoutMs: 200, fieldpackImageryProvider: 'dev-basemap', ...overrides });
  const db = createPool(config.databaseUrl);
  const redis = createRedis(config.redisUrl);
  const clock = new FakeClock();
  const notifier = new RecordingNotifier();
  const outages = new OutageSwitch(redis);
  const adapters = createMockAdapters(db, outages);
  const razorpay = new MockRazorpayClient();
  const services = await createServices({ config, db, redis, clock, notifier, razorpay });
  const worker = new IngestionWorker({ db, redis, clock, config, adapters, notifier, onSnapshotSealed: services.onSnapshotSealed });
  const app = await buildApp({ config, db, redis, clock, worker, services, logger: process.env.TEST_LOG === '1' });
  await app.ready();
  return {
    config, db, redis, clock, notifier, outages, adapters, worker, services, razorpay, app,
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
    `TRUNCATE lead_messages, leads, fieldpacks, official_documents, otp_challenges, kyc_verifications, render_jobs, razorpay_webhook_events, payment_orders,
              verification_events, listing_disputes, listing_passes, plot_media, ingestion_jobs,
              plot_snapshot_history, plot_verifications, users RESTART IDENTITY CASCADE`,
  );
  await ctx.db.query(`DELETE FROM cadastral_parcels WHERE is_dev_dynamic`);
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

/** A clean Perimeter Walk on mock survey 483/2 that drains to COMPLETE (pass-eligible once consented). */
export async function completedPlot(ctx: TestContext, auth: string, opts: { consent?: boolean; body?: Record<string, unknown> } = {}) {
  const res = await submit(ctx, auth, {
    capture_mode: 'PERIMETER_WALK',
    walked_geojson: await localPolygon(ctx, rect(1, 1, 99, 79)),
    survey_no: '483/2',
    dpdp_consent: opts.consent ?? true,
    ...opts.body,
  });
  if (res.status !== 202) throw new Error(`submit failed: ${res.status} ${JSON.stringify(res.body)}`);
  await drain(ctx);
  return res.body.plot_id as string;
}

/** Deliver a correctly signed Razorpay webhook. */
export async function sendWebhook(ctx: TestContext, event: object, opts: { eventId?: string; secret?: string; signature?: string } = {}) {
  const raw = JSON.stringify(event);
  return ctx.http
    .post('/api/v1/webhooks/razorpay')
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Signature', opts.signature ?? razorpaySignature(raw, opts.secret ?? ctx.config.razorpayWebhookSecret))
    .set('X-Razorpay-Event-Id', opts.eventId ?? `evt_${randomUUID().slice(0, 8)}`)
    .send(raw);
}

export function capturedEvent(orderId: string, amount: number, paymentId = `pay_${randomUUID().slice(0, 8)}`) {
  return {
    entity: 'event',
    event: 'payment.captured',
    payload: { payment: { entity: { id: paymentId, order_id: orderId, amount, currency: 'INR', status: 'captured' } } },
  };
}

/** Order + captured webhook -> ACTIVE pass. Returns the order response and pass id. */
export async function buyPass(ctx: TestContext, auth: string, plotId: string, tier = 'SINGLE_45D') {
  const order = await ctx.http.post('/api/v1/passes/order').set('Authorization', auth).send({ plot_id: plotId, tier_code: tier });
  if (order.status !== 201) throw new Error(`order failed: ${order.status} ${JSON.stringify(order.body)}`);
  const hook = await sendWebhook(ctx, capturedEvent(order.body.razorpay_order_id, order.body.amount_paise));
  if (hook.status !== 200 || hook.body.outcome !== 'PASS_ACTIVATED') throw new Error(`webhook: ${hook.status} ${JSON.stringify(hook.body)}`);
  return { order: order.body, passId: order.body.pass_id as string };
}
