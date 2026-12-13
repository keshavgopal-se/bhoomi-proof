import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

async function completedPlot() {
  const owner = await login(ctx);
  const res = await submit(ctx, owner.auth, { capture_mode: 'SINGLE_POINT', pin_point: await localPoint(ctx, 50, 40) });
  await drain(ctx);
  return { owner, plotId: res.body.plot_id as string };
}

/** Milestone 2 creates passes through Razorpay; here we insert an ACTIVE one directly. */
async function activePass(plotId: string, userId: string, credits = 3) {
  const { rows } = await ctx.db.query(
    `INSERT INTO listing_passes (plot_id, purchased_by, tier_code, short_code, status, amount_paise,
                                 refresh_credits_remaining, valid_from, expires_at)
     VALUES ($1, $2, 'SINGLE_45D', 'K9xP4mQ2', 'ACTIVE', 94300, $3, $4, $4::timestamptz + interval '45 days')
     RETURNING pass_id`,
    [plotId, userId, credits, ctx.clock.now()],
  );
  return rows[0].pass_id as string;
}

const refresh = (auth: string, plotId: string) => ctx.http.post(`/api/v1/plots/${plotId}/refresh`).set('Authorization', auth);

describe('POST /api/v1/plots/{plot_id}/refresh - snapshot versioning', () => {
  it('archives v1, bumps to v2, re-runs all checks, keeps the short_code and spends one credit', async () => {
    const { owner, plotId } = await completedPlot();
    const passId = await activePass(plotId, owner.userId);
    const v1 = await getStatus(ctx, owner.auth, plotId);

    ctx.clock.advanceSeconds(7 * 86400);
    const res = await refresh(owner.auth, plotId);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      previous_snapshot_version: 1, snapshot_version: 2, overall_sync_status: 'IN_PROGRESS',
      credit_source: 'PASS_CREDIT', refresh_credits_remaining: 2,
    });

    let s = await getStatus(ctx, owner.auth, plotId);
    expect(s.snapshot_version).toBe(2);
    expect(s.overall_sync_status).toBe('IN_PROGRESS');
    expect(Object.values(s.sources).map((x: any) => x.status)).toEqual(['QUEUED', 'QUEUED', 'QUEUED', 'QUEUED']);
    // Until v2 completes, the last sealed snapshot is still v1.
    expect(s.verified_at).toBe(v1.verified_at);

    await drain(ctx);
    s = await getStatus(ctx, owner.auth, plotId);
    expect(s.overall_sync_status).toBe('COMPLETE');
    expect(s.snapshot_version).toBe(2);
    expect(s.verified_at_ist).toBe('20-Dec-2026 15:30 IST');
    expect(s.snapshot_sha256).not.toBe(v1.snapshot_sha256);

    const history = (await ctx.http.get(`/api/v1/plots/${plotId}/snapshots`).set('Authorization', owner.auth)).body.snapshots;
    expect(history.map((h: any) => h.snapshot_version)).toEqual([1, 2]);
    expect(history[0].snapshot_sha256).toBe(v1.snapshot_sha256);
    expect(history[1].snapshot_sha256).toBe(s.snapshot_sha256);

    const pass = await ctx.db.query('SELECT short_code, refresh_credits_remaining FROM listing_passes WHERE pass_id = $1', [passId]);
    expect(pass.rows[0]).toEqual({ short_code: 'K9xP4mQ2', refresh_credits_remaining: 2 });

    const jobs = await ctx.db.query(`SELECT snapshot_version, count(*)::int AS n FROM ingestion_jobs WHERE plot_id = $1 GROUP BY 1 ORDER BY 1`, [plotId]);
    expect(jobs.rows).toEqual([{ snapshot_version: 1, n: 4 }, { snapshot_version: 2, n: 4 }]);
  });

  it('versions keep counting: v3 after a second refresh', async () => {
    const { owner, plotId } = await completedPlot();
    await activePass(plotId, owner.userId);
    await refresh(owner.auth, plotId);
    await drain(ctx);
    expect((await refresh(owner.auth, plotId)).body.snapshot_version).toBe(3);
    await drain(ctx);
    const history = (await ctx.http.get(`/api/v1/plots/${plotId}/snapshots`).set('Authorization', owner.auth)).body.snapshots;
    expect(history.map((h: any) => h.snapshot_version)).toEqual([1, 2, 3]);
  });

  it('refuses while govt checks are still running (409)', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, { capture_mode: 'SINGLE_POINT', pin_point: await localPoint(ctx, 50, 40) });
    const r = await refresh(owner.auth, res.body.plot_id);
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('REFRESH_IN_PROGRESS');
  });

  it('402 with the ₹99 add-on hint when pass credits are exhausted', async () => {
    const { owner, plotId } = await completedPlot();
    await activePass(plotId, owner.userId, 0);
    const r = await refresh(owner.auth, plotId);
    expect(r.status).toBe(402);
    expect(r.body).toMatchObject({ error: 'REFRESH_CREDITS_EXHAUSTED', addon_tier_code: 'REFRESH_ADDON', addon_amount_paise: 11700 });
    expect((await getStatus(ctx, owner.auth, plotId)).snapshot_version).toBe(1);
  });

  it('before a pass is bought, allows 3 free preview refreshes per day', async () => {
    const { owner, plotId } = await completedPlot();
    for (let i = 0; i < 3; i++) {
      const r = await refresh(owner.auth, plotId);
      expect(r.status).toBe(202);
      expect(r.body.credit_source).toBe('FREE_PREVIEW');
      await drain(ctx);
    }
    const limited = await refresh(owner.auth, plotId);
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe('PREVIEW_REFRESH_LIMIT');
  });

  it('only the owner (or an admin) can refresh', async () => {
    const { plotId } = await completedPlot();
    const stranger = await login(ctx);
    expect((await refresh(stranger.auth, plotId)).status).toBe(404);
  });

  it('a refresh can recover a plot whose checks failed permanently', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, { capture_mode: 'SINGLE_POINT', pin_point: await localPoint(ctx, 50, 40) });
    await ctx.db.query(`UPDATE ingestion_jobs SET max_attempts = 1 WHERE plot_id = $1`, [res.body.plot_id]);
    await ctx.outages.set('KAVERI', 'HTTP_503');
    await drain(ctx);
    expect((await getStatus(ctx, owner.auth, res.body.plot_id)).overall_sync_status).toBe('FAILED');
    await ctx.outages.set('KAVERI', 'NONE');
    expect((await refresh(owner.auth, res.body.plot_id)).status).toBe(202);
    await drain(ctx);
    const s = await getStatus(ctx, owner.auth, res.body.plot_id);
    expect(s.overall_sync_status).toBe('COMPLETE');
    expect(s.snapshot_version).toBe(2);
  });
});

describe('plot_snapshot_history is append-only', () => {
  it('blocks UPDATE and DELETE on archived snapshots', async () => {
    const { plotId } = await completedPlot();
    await expect(ctx.db.query(`UPDATE plot_snapshot_history SET snapshot_sha256 = 'x' WHERE plot_id = $1`, [plotId])).rejects.toThrow(/immutable/);
    await expect(ctx.db.query(`DELETE FROM plot_snapshot_history WHERE plot_id = $1`, [plotId])).rejects.toThrow(/immutable/);
  });
});
