import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CircuitBreaker } from '../../src/ingestion/circuitBreaker.js';
import { IngestionWorker } from '../../src/ingestion/worker.js';
import { GovtSourceError } from '../../src/ingestion/types.js';
import { createTestContext, drain, getStatus, localPoint, login, resetState, submit, type TestContext } from '../helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await resetState(ctx);
});

async function newPlot() {
  const owner = await login(ctx);
  const res = await submit(ctx, owner.auth, { capture_mode: 'SINGLE_POINT', pin_point: await localPoint(ctx, 50, 40) });
  expect(res.status).toBe(202);
  return { owner, plotId: res.body.plot_id as string };
}

async function bhoomiJob(plotId: string) {
  const { rows } = await ctx.db.query(
    `SELECT * FROM ingestion_jobs WHERE plot_id = $1 AND source_name = 'BHOOMI' ORDER BY created_at DESC LIMIT 1`,
    [plotId],
  );
  return rows[0];
}

describe('Bhoomi 503 outage -> QUEUED_SERVER_BUSY -> automatic retry recovery', () => {
  it('backs off 1m then 5m, and completes once Bhoomi is back', async () => {
    const { owner, plotId } = await newPlot();
    await ctx.outages.set('BHOOMI', 'HTTP_503');

    const first = await drain(ctx);
    expect(first.find((o) => o.source === 'BHOOMI')!.outcome).toBe('RETRY_SCHEDULED');
    let s = await getStatus(ctx, owner.auth, plotId);
    expect(s.sources.BHOOMI).toMatchObject({ status: 'QUEUED_SERVER_BUSY', attempts: 1, last_error_code: 'HTTP_503', badge: 'Govt Server Busy — Auto-Retrying' });
    expect(s.sources.DISHAANK.status).toBe('VERIFIED');
    expect(s.overall_sync_status).toBe('PARTIAL_RETRYING');
    expect(s.verified_at).toBeNull();
    expect(new Date(s.sources.BHOOMI.next_retry_at).toISOString()).toBe('2026-12-13T10:01:00.000Z');
    expect((await getStatus(ctx, owner.auth, plotId, 'kn')).sources.BHOOMI.badge).toBe(
      'ಸರ್ಕಾರಿ ಸರ್ವರ್ ಕಾರ್ಯನಿರತವಾಗಿದೆ — ಸ್ವಯಂಚಾಲಿತವಾಗಿ ಮರುಪ್ರಯತ್ನಿಸಲಾಗುತ್ತಿದೆ',
    );

    // Not due yet at +59s.
    ctx.clock.advanceSeconds(59);
    expect(await drain(ctx)).toEqual([]);

    // Second failure at +60s schedules +5m.
    ctx.clock.advanceSeconds(1);
    expect((await drain(ctx))[0]!.outcome).toBe('RETRY_SCHEDULED');
    const job = await bhoomiJob(plotId);
    expect(job.attempt_count).toBe(2);
    expect(new Date(job.next_retry_at).toISOString()).toBe('2026-12-13T10:06:00.000Z');

    // Portal recovers; the next scheduled retry succeeds and the snapshot is sealed.
    await ctx.outages.set('BHOOMI', 'NONE');
    ctx.clock.advanceSeconds(300);
    expect((await drain(ctx))[0]!.outcome).toBe('SUCCEEDED');
    s = await getStatus(ctx, owner.auth, plotId);
    expect(s.overall_sync_status).toBe('COMPLETE');
    expect(s.sources.BHOOMI).toMatchObject({ status: 'VERIFIED', attempts: 3, last_error_code: null });
    expect(s.verified_at_ist).toBe('13-Dec-2026 15:36 IST');
    expect(ctx.notifier.sent.map((m) => m.kind)).toEqual(['SYNC_COMPLETE']);
  });

  it('treats a timeout like a 5xx', async () => {
    const { owner, plotId } = await newPlot();
    await ctx.outages.set('BHOOMI', 'TIMEOUT');
    await drain(ctx);
    const s = await getStatus(ctx, owner.auth, plotId);
    expect(s.sources.BHOOMI).toMatchObject({ status: 'QUEUED_SERVER_BUSY', last_error_code: 'TIMEOUT' });
  });
});

describe('Redis circuit breaker', () => {
  it('trips circuit:BHOOMI:open after 5 consecutive failures and stops calling Bhoomi', async () => {
    const { owner, plotId } = await newPlot();
    await ctx.outages.set('BHOOMI', 'HTTP_503');
    const delays = [0, 60, 300, 900, 1800];
    for (const d of delays) {
      ctx.clock.advanceSeconds(d);
      await drain(ctx);
    }
    expect((await bhoomiJob(plotId)).attempt_count).toBe(5);
    expect(await ctx.redis.exists('circuit:BHOOMI:open')).toBe(1);
    expect(await ctx.redis.ttl('circuit:BHOOMI:open')).toBeGreaterThan(590);
    expect((await getStatus(ctx, owner.auth, plotId)).sources.BHOOMI.circuit_open).toBe(true);

    // Next due run: deferred without burning an attempt or calling the portal.
    ctx.clock.advanceSeconds(3600);
    const deferred = await drain(ctx);
    expect(deferred[0]!.outcome).toBe('CIRCUIT_OPEN_DEFERRED');
    const job = await bhoomiJob(plotId);
    expect(job.attempt_count).toBe(5);
    expect(job.last_error_code).toBe('CIRCUIT_OPEN');
    expect(new Date(job.next_retry_at).getTime()).toBeGreaterThan(ctx.clock.now().getTime() + 590_000);

    // Circuit expires (simulated) -> half-open trial; one more failure re-opens it immediately.
    await ctx.redis.del('circuit:BHOOMI:open');
    ctx.clock.advanceSeconds(601);
    await drain(ctx);
    expect(await ctx.redis.exists('circuit:BHOOMI:open')).toBe(1);
    expect((await bhoomiJob(plotId)).attempt_count).toBe(6);

    // Recovery closes the circuit and resets the failure count.
    await ctx.outages.set('BHOOMI', 'NONE');
    await ctx.redis.del('circuit:BHOOMI:open');
    ctx.clock.advanceSeconds(3600);
    await drain(ctx);
    expect(await ctx.redis.exists('circuit:BHOOMI:open', 'circuit:BHOOMI:failures')).toBe(0);
    expect((await getStatus(ctx, owner.auth, plotId)).overall_sync_status).toBe('COMPLETE');
  });

  it('keeps each source on its own circuit', async () => {
    const breaker = new CircuitBreaker(ctx.redis, 2, 600);
    await breaker.recordFailure('KAVERI');
    expect(await breaker.recordFailure('KAVERI')).toBe(true);
    expect(await breaker.isOpen('KAVERI')).toBe(true);
    expect(await breaker.isOpen('BHOOMI')).toBe(false);
    await breaker.recordSuccess('KAVERI');
    expect(await breaker.isOpen('KAVERI')).toBe(false);
  });
});

describe('final failures', () => {
  it('gives up after the 48h retry window -> FAILED_FINAL, overall FAILED', async () => {
    const { owner, plotId } = await newPlot();
    await ctx.outages.set('BHOOMI', 'HTTP_500');
    // Keep the circuit out of the way for this test.
    for (let i = 0; i < 80; i++) {
      await ctx.redis.del('circuit:BHOOMI:open');
      const r = await drain(ctx);
      if (r.some((o) => o.outcome === 'FAILED_FINAL')) break;
      ctx.clock.advanceSeconds(3600);
    }
    const job = await bhoomiJob(plotId);
    expect(job.status).toBe('FAILED_FINAL');
    expect(job.last_error_code).toMatch(/^HTTP_500:(RETRY_WINDOW_EXPIRED|MAX_ATTEMPTS)$/);
    const elapsedH = (ctx.clock.now().getTime() - new Date(job.created_at).getTime()) / 3600_000;
    expect(elapsedH).toBeGreaterThan(46);
    expect(elapsedH).toBeLessThanOrEqual(48);
    const s = await getStatus(ctx, owner.auth, plotId);
    expect(s.sources.BHOOMI.status).toBe('FAILED');
    expect(s.overall_sync_status).toBe('FAILED');
  });

  it('a 404 from the portal is final immediately (NOT_FOUND), no retries', async () => {
    const { owner, plotId } = await newPlot();
    const custom = new IngestionWorker({
      db: ctx.db, redis: ctx.redis, clock: ctx.clock, config: ctx.config, notifier: ctx.notifier,
      adapters: {
        ...ctx.adapters,
        KAVERI: { source: 'KAVERI', fetch: async () => { throw new GovtSourceError('KAVERI', 404, 'HTTP_404', 'no EC'); } },
      },
    });
    await custom.runOnce();
    const s = await getStatus(ctx, owner.auth, plotId);
    expect(s.sources.KAVERI).toMatchObject({ status: 'NOT_FOUND', attempts: 1, last_error_code: 'HTTP_404' });
    expect(s.overall_sync_status).toBe('FAILED');
    expect(await ctx.redis.exists('circuit:KAVERI:failures')).toBe(0); // 4xx does not count against the portal
  });
});

describe('FOR UPDATE SKIP LOCKED worker claims', () => {
  it('two workers claiming at once never take the same job', async () => {
    await newPlot();
    await newPlot();
    const w2 = new IngestionWorker({ db: ctx.db, redis: ctx.redis, clock: ctx.clock, config: ctx.config, adapters: ctx.adapters, notifier: ctx.notifier });
    const [a, b] = await Promise.all([ctx.worker.claim(5), w2.claim(5)]);
    const ids = [...a, ...b].map((j) => j.job_id);
    expect(ids).toHaveLength(8);
    expect(new Set(ids).size).toBe(8);
    const running = await ctx.db.query(`SELECT count(*)::int AS n FROM ingestion_jobs WHERE status = 'RUNNING'`);
    expect(running.rows[0].n).toBe(8);
  });

  it('re-claims RUNNING jobs whose worker died (lease expired)', async () => {
    await newPlot();
    expect(await ctx.worker.claim(10)).toHaveLength(4); // "crash" without processing
    expect(await ctx.worker.claim(10)).toHaveLength(0);
    ctx.clock.advanceSeconds(301);
    expect(await ctx.worker.claim(10)).toHaveLength(4);
  });

  it('allows only one live job per plot and source', async () => {
    const { plotId } = await newPlot();
    await expect(
      ctx.db.query(`INSERT INTO ingestion_jobs (plot_id, source_name) VALUES ($1, 'BHOOMI')`, [plotId]),
    ).rejects.toThrow(/uq_ingestion_jobs_active/);
  });
});

describe('dev outage toggle endpoints', () => {
  it('lets an admin flip Bhoomi to 503 and run due jobs now', async () => {
    const { owner, plotId } = await newPlot();
    const admin = await login(ctx, 'ADMIN');
    expect((await ctx.http.put('/api/v1/dev/outages/BHOOMI').set('Authorization', owner.auth).send({ mode: 'HTTP_503' })).status).toBe(403);
    const put = await ctx.http.put('/api/v1/dev/outages/bhoomi').set('Authorization', admin.auth).send({ mode: 'HTTP_503' });
    expect(put.body).toEqual({ source: 'BHOOMI', mode: 'HTTP_503' });
    expect((await ctx.http.put('/api/v1/dev/outages/BHOOMI').set('Authorization', admin.auth).send({ mode: 'MELTDOWN' })).status).toBe(400);
    expect((await ctx.http.put('/api/v1/dev/outages/NOPE').set('Authorization', admin.auth).send({ mode: 'NONE' })).status).toBe(404);

    await ctx.http.post('/api/v1/dev/jobs/run-now').set('Authorization', admin.auth);
    expect((await getStatus(ctx, owner.auth, plotId)).sources.BHOOMI.status).toBe('QUEUED_SERVER_BUSY');

    await ctx.http.put('/api/v1/dev/outages/BHOOMI').set('Authorization', admin.auth).send({ mode: 'NONE' });
    const run = await ctx.http.post('/api/v1/dev/jobs/run-now').set('Authorization', admin.auth);
    expect(run.body.processed[0]).toMatchObject({ source: 'BHOOMI', outcome: 'SUCCEEDED' });
    expect((await getStatus(ctx, owner.auth, plotId)).overall_sync_status).toBe('COMPLETE');

    const outages = await ctx.http.get('/api/v1/dev/outages').set('Authorization', admin.auth);
    expect(outages.body.outages.BHOOMI).toBe('NONE');
  });

  it('does not register dev endpoints when they are disabled', async () => {
    const prod = await createTestContext({ devEndpointsEnabled: false });
    try {
      expect((await prod.http.post('/api/v1/dev/login').send({ phone_e164: '+919900000099' })).status).toBe(404);
      expect((await prod.http.put('/api/v1/dev/outages/BHOOMI').send({ mode: 'HTTP_503' })).status).toBe(404);
    } finally {
      await prod.close();
    }
  });
});
