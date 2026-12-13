import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RazorpayApiError } from '../../src/payments/razorpay.js';
import { verifyVerificationJwt } from '../../src/tokens/verificationJwt.js';
import {
  buyPass, capturedEvent, completedPlot, createTestContext, drain, localPoint, localPolygon, login, rect, resetState, sendWebhook,
  submit, type TestContext,
} from '../helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await resetState(ctx);
  ctx.razorpay.created.length = 0;
});

const order = (auth: string, plotId: string, tier = 'SINGLE_45D') =>
  ctx.http.post('/api/v1/passes/order').set('Authorization', auth).send({ plot_id: plotId, tier_code: tier });
const passRow = async (passId: string) => (await ctx.db.query(`SELECT * FROM listing_passes WHERE pass_id = $1`, [passId])).rows[0];

describe('POST /api/v1/passes/order - Payment Gate Guards', () => {
  it('blocks while govt checks are still queued', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, { capture_mode: 'SINGLE_POINT', pin_point: await localPoint(ctx, 50, 40), dpdp_consent: true });
    const o = await order(owner.auth, res.body.plot_id);
    expect(o.status).toBe(422);
    expect(o.body).toMatchObject({ error: 'PAYMENT_GATE_BLOCKED', blocking_reasons: ['SYNC_NOT_COMPLETE'] });
    expect(ctx.razorpay.created).toHaveLength(0);
  });

  it('blocks a BLOCKED_ENCROACHMENT walk', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, {
      capture_mode: 'PERIMETER_WALK', walked_geojson: await localPolygon(ctx, rect(0, 0, 125, 80)), survey_no: '483/2', dpdp_consent: true,
    });
    await drain(ctx);
    const o = await order(owner.auth, res.body.plot_id);
    expect(o.status).toBe(422);
    expect(o.body.blocking_reasons).toContain('BOUNDARY_BLOCKED_ENCROACHMENT');
  });

  it('blocks an EDGE_AMBIGUOUS_PIN', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, { capture_mode: 'SINGLE_POINT', pin_point: await localPoint(ctx, 98, 40), dpdp_consent: true });
    await drain(ctx);
    const o = await order(owner.auth, res.body.plot_id);
    expect(o.status).toBe(422);
    expect(o.body.blocking_reasons).toContain('BOUNDARY_EDGE_AMBIGUOUS_PIN');
  });

  it('blocks without DPDP consent, and POST /plots/{id}/consent unblocks it', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth, { consent: false });
    const o = await order(owner.auth, plotId);
    expect(o.status).toBe(422);
    expect(o.body.blocking_reasons).toEqual(['DPDP_CONSENT_MISSING']);
    const c = await ctx.http.post(`/api/v1/plots/${plotId}/consent`).set('Authorization', owner.auth);
    expect(c.status).toBe(200);
    expect(c.body.dpdp_consent_at).toBeTruthy();
    expect((await order(owner.auth, plotId)).status).toBe(201);
  });

  it('blocks RTC/map area variance above 20% (survey 486) but allows 5-20% (survey 485)', async () => {
    const owner = await login(ctx);
    const r486 = await submit(ctx, owner.auth, { capture_mode: 'SINGLE_POINT', pin_point: await localPoint(ctx, 260, 40), dpdp_consent: true });
    const r485 = await submit(ctx, owner.auth, { capture_mode: 'SINGLE_POINT', pin_point: await localPoint(ctx, 110, 120), dpdp_consent: true });
    await drain(ctx);
    const blocked = await order(owner.auth, r486.body.plot_id);
    expect(blocked.status).toBe(422);
    expect(blocked.body.blocking_reasons).toEqual(['AREA_VARIANCE_ABOVE_20_PCT']);
    expect((await order(owner.auth, r485.body.plot_id)).status).toBe(201);
  });

  it('blocks a plot outside Karnataka with 422 STATE_NOT_SUPPORTED (provider adapter)', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    await ctx.db.query(`UPDATE plot_verifications SET state_code = 'TN' WHERE plot_id = $1`, [plotId]);
    const o = await order(owner.auth, plotId);
    expect(o.status).toBe(422);
    expect(o.body.error).toBe('STATE_NOT_SUPPORTED');
  });

  it('rejects buyers, non-owners, unknown and not-yet-sold tiers', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const buyer = await login(ctx, 'BUYER');
    const stranger = await login(ctx);
    expect((await order(buyer.auth, plotId)).status).toBe(403);
    expect([403, 404]).toContain((await order(stranger.auth, plotId)).status);
    expect((await order(owner.auth, plotId, 'GOLD')).body.error).toBe('UNKNOWN_TIER');
    const broker = await order(owner.auth, plotId, 'BROKER_10_30D');
    expect(broker.status).toBe(422);
    expect(broker.body.error).toBe('TIER_NOT_AVAILABLE');
    expect((await ctx.http.post('/api/v1/passes/order').send({ plot_id: plotId, tier_code: 'SINGLE_45D' })).status).toBe(401);
  });
});

describe('Razorpay order creation', () => {
  it('creates a GST-inclusive order with the pass id as receipt; a double tap reuses it', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const first = await order(owner.auth, plotId);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ amount_paise: 94282, currency: 'INR', razorpay_mode: 'mock', reused_pending_order: false });
    expect(first.body.razorpay_order_id).toMatch(/^order_/);
    expect(ctx.razorpay.created[0]).toMatchObject({ amount: 94282, currency: 'INR', receipt: first.body.pass_id });
    expect((await passRow(first.body.pass_id)).status).toBe('PENDING_PAYMENT');
    expect((await passRow(first.body.pass_id)).short_code).toBeNull(); // minted only on capture

    const again = await order(owner.auth, plotId);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ reused_pending_order: true, razorpay_order_id: first.body.razorpay_order_id, pass_id: first.body.pass_id });
    expect(ctx.razorpay.created).toHaveLength(1);
  });

  it('switching tier supersedes the old pending order', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const a = await order(owner.auth, plotId, 'SINGLE_45D');
    const b = await order(owner.auth, plotId, 'SINGLE_90D');
    expect(b.status).toBe(201);
    expect(b.body.amount_paise).toBe(153282);
    expect((await passRow(a.body.pass_id)).status).toBe('PAYMENT_FAILED');
    // A late capture of the superseded order activates nothing.
    const late = await sendWebhook(ctx, capturedEvent(a.body.razorpay_order_id, a.body.amount_paise));
    expect(late.body.outcome).toBe('NEEDS_REFUND');
  });

  it('returns 502 and marks the pass failed when Razorpay is down', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    ctx.razorpay.failNext = new RazorpayApiError(503, 'unavailable');
    const o = await order(owner.auth, plotId);
    expect(o.status).toBe(502);
    expect(o.body.error).toBe('PAYMENT_PROVIDER_ERROR');
    expect((await order(owner.auth, plotId)).status).toBe(201); // retry works
  });
});

describe('POST /api/v1/webhooks/razorpay', () => {
  it('rejects a bad or missing signature with 400 and changes nothing', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const o = await order(owner.auth, plotId);
    const ev = capturedEvent(o.body.razorpay_order_id, o.body.amount_paise);
    expect((await sendWebhook(ctx, ev, { secret: 'attacker-secret-0123456789' })).status).toBe(400);
    expect((await sendWebhook(ctx, ev, { signature: '' })).body.error).toBe('INVALID_SIGNATURE');
    expect((await passRow(o.body.pass_id)).status).toBe('PENDING_PAYMENT');
  });

  it('payment.captured activates the pass: Base62 short_code, ES256 JWT bound to the snapshot, render queued, push sent', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const { passId } = await buyPass(ctx, owner.auth, plotId);
    const p = await passRow(passId);
    expect(p.status).toBe('ACTIVE');
    expect(p.short_code).toMatch(/^[0-9A-Za-z]{8}$/);
    expect(p.ad_kit_status).toBe('QUEUED');
    expect(new Date(p.expires_at).getTime() - new Date(p.valid_from).getTime()).toBe(45 * 86400_000);
    expect(p.refresh_credits_remaining).toBe(3);

    const plot = (await ctx.db.query(`SELECT snapshot_sha256, snapshot_version FROM plot_verifications WHERE plot_id = $1`, [plotId])).rows[0];
    const jwks = await ctx.http.get('/.well-known/jwks.json');
    expect(jwks.status).toBe(200);
    const claims = await verifyVerificationJwt(p.verification_jwt, jwks.body.keys[0], {
      now: ctx.clock.now(), expectedSnapshotSha256: plot.snapshot_sha256,
    });
    expect(claims).toMatchObject({ short_code: p.short_code, plot_id: plotId, sub: passId, token_version: 1, snapshot_version: plot.snapshot_version });

    const jobs = await ctx.db.query(`SELECT status FROM render_jobs WHERE pass_id = $1`, [passId]);
    expect(jobs.rows).toEqual([{ status: 'PENDING' }]);
    expect(ctx.notifier.sent.find((n) => n.kind === 'PASS_ACTIVE')).toMatchObject({
      userId: owner.userId, body: 'Your Verified Listing Pass is live! Download your Instagram Ad Kit now.',
    });

    const view = await ctx.http.get(`/api/v1/passes/${passId}`).set('Authorization', owner.auth);
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({
      status: 'ACTIVE', short_code: p.short_code, public_url: `https://bhoomiproof.in/v/${p.short_code}`,
      qr_urls: { feed: `https://bhoomiproof.in/v/${p.short_code}?src=ig_feed`, story: `https://bhoomiproof.in/v/${p.short_code}?src=ig_story` },
    });
    expect(view.body.proof_id).toMatch(/^SHA-256: [0-9a-f]{4}\.\.\.[0-9a-f]{4}$/);
    const other = await login(ctx);
    expect((await ctx.http.get(`/api/v1/passes/${passId}`).set('Authorization', other.auth)).status).toBe(404);
  });

  it('deduplicates retried deliveries by X-Razorpay-Event-Id', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const o = await order(owner.auth, plotId);
    const ev = capturedEvent(o.body.razorpay_order_id, o.body.amount_paise, 'pay_dup1');
    const a = await sendWebhook(ctx, ev, { eventId: 'evt_same' });
    const b = await sendWebhook(ctx, ev, { eventId: 'evt_same' });
    expect(a.body.outcome).toBe('PASS_ACTIVATED');
    expect(b.status).toBe(200);
    expect(b.body.outcome).toBe('DUPLICATE');
    const c = await sendWebhook(ctx, ev, { eventId: 'evt_other' }); // same payment, new event id
    expect(c.body.outcome).toBe('ALREADY_PAID');
    expect(ctx.notifier.sent.filter((n) => n.kind === 'PASS_ACTIVE')).toHaveLength(1);
  });

  it('refuses to activate on an amount or currency mismatch, or an unknown order', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const o = await order(owner.auth, plotId);
    expect((await sendWebhook(ctx, capturedEvent(o.body.razorpay_order_id, 100))).body.outcome).toBe('AMOUNT_MISMATCH');
    const usd = capturedEvent(o.body.razorpay_order_id, o.body.amount_paise);
    usd.payload.payment.entity.currency = 'USD';
    expect((await sendWebhook(ctx, usd)).body.outcome).toBe('AMOUNT_MISMATCH');
    expect((await sendWebhook(ctx, capturedEvent('order_doesnotexist01', 94282))).body.outcome).toBe('UNKNOWN_ORDER');
    expect((await passRow(o.body.pass_id)).status).toBe('PENDING_PAYMENT');
  });

  it('payment.failed marks the order and pass failed; a fresh order can be placed', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const o = await order(owner.auth, plotId);
    const res = await sendWebhook(ctx, {
      event: 'payment.failed',
      payload: { payment: { entity: { id: 'pay_f1', order_id: o.body.razorpay_order_id, amount: o.body.amount_paise, currency: 'INR' } } },
    });
    expect(res.body.outcome).toBe('PAYMENT_FAILED_RECORDED');
    expect((await passRow(o.body.pass_id)).status).toBe('PAYMENT_FAILED');
    expect((await order(owner.auth, plotId)).status).toBe(201);
  });

  it('a second pass order is refused while one is ACTIVE', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    await buyPass(ctx, owner.auth, plotId);
    const again = await order(owner.auth, plotId, 'SINGLE_90D');
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('PASS_ALREADY_ACTIVE');
  });

  it('a full refund revokes the pass; a partial refund is only noted', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const { passId, order: o } = await buyPass(ctx, owner.auth, plotId);
    const paymentId = (await passRow(passId)).razorpay_payment_id;
    const refund = (amount: number) => ({ event: 'refund.processed', payload: { refund: { entity: { id: `rfnd_${amount}`, payment_id: paymentId, amount } } } });
    expect((await sendWebhook(ctx, refund(1000))).body.outcome).toBe('PARTIAL_REFUND_NOTED');
    expect((await passRow(passId)).status).toBe('ACTIVE');
    expect((await sendWebhook(ctx, refund(o.amount_paise))).body.outcome).toBe('REFUND_REVOKED_PASS');
    expect((await passRow(passId))).toMatchObject({ status: 'REVOKED', revoked_reason: 'REFUNDED' });
  });

  it('REFRESH_ADDON needs an active pass and adds 2 credits on capture', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    expect((await order(owner.auth, plotId, 'REFRESH_ADDON')).body.error).toBe('NO_ACTIVE_PASS');
    const { passId } = await buyPass(ctx, owner.auth, plotId);
    const addon = await order(owner.auth, plotId, 'REFRESH_ADDON');
    expect(addon.status).toBe(201);
    expect(addon.body.amount_paise).toBe(11682);
    const hook = await sendWebhook(ctx, capturedEvent(addon.body.razorpay_order_id, addon.body.amount_paise));
    expect(hook.body.outcome).toBe('ADDON_CREDITED');
    expect((await passRow(passId)).refresh_credits_remaining).toBe(5);
  });

  it('ignores unrelated event types but still acknowledges them', async () => {
    const res = await sendWebhook(ctx, { event: 'order.paid', payload: { payment: { entity: { id: 'pay_x' } } } });
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('IGNORED');
  });
});

describe('Pass lifecycle after activation', () => {
  it('a refresh re-signs the JWT (token_version 2, new snapshot hash) and keeps the same short_code', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const { passId } = await buyPass(ctx, owner.auth, plotId);
    const before = await passRow(passId);
    ctx.clock.advanceSeconds(3600);
    expect((await ctx.http.post(`/api/v1/plots/${plotId}/refresh`).set('Authorization', owner.auth)).status).toBe(202);
    await drain(ctx);
    const after = await passRow(passId);
    const plot = (await ctx.db.query(`SELECT snapshot_sha256, snapshot_version FROM plot_verifications WHERE plot_id = $1`, [plotId])).rows[0];
    expect(after.short_code).toBe(before.short_code);
    expect(after.token_version).toBe(2);
    expect(after.snapshot_version).toBe(2);
    expect(after.snapshot_sha256).toBe(plot.snapshot_sha256);
    expect(after.snapshot_sha256).not.toBe(before.snapshot_sha256);
    expect(after.refresh_credits_remaining).toBe(2);
    const claims = await verifyVerificationJwt(after.verification_jwt, ctx.services.verificationKey.publicKey, {
      now: ctx.clock.now(), expectedSnapshotSha256: plot.snapshot_sha256,
    });
    expect(claims).toMatchObject({ token_version: 2, snapshot_version: 2, jti: `${passId}:2` });
    // The old token no longer matches the current snapshot.
    await expect(verifyVerificationJwt(before.verification_jwt, ctx.services.verificationKey.publicKey, {
      now: ctx.clock.now(), expectedSnapshotSha256: plot.snapshot_sha256,
    })).rejects.toThrow(/different snapshot/);
  });

  it('expires a pass after its validity window', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const { passId } = await buyPass(ctx, owner.auth, plotId);
    ctx.clock.advanceSeconds(44 * 86400);
    expect(await ctx.services.passes.expireDuePasses()).toBe(0);
    ctx.clock.advanceSeconds(2 * 86400);
    expect(await ctx.services.passes.expireDuePasses()).toBe(1);
    expect((await passRow(passId)).status).toBe('EXPIRED');
  });
});
