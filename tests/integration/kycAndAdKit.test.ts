import { readdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { verifyVerificationJwt } from '../../src/tokens/verificationJwt.js';
import { buyPass, completedPlot, createTestContext, getStatus, login, resetState, type TestContext } from '../helpers.js';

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

const start = (auth: string, plotId: string) => ctx.http.post('/api/v1/kyc/digilocker/start').set('Authorization', auth).send({ plot_id: plotId });
const callback = (auth: string, state: string, code: string) =>
  ctx.http.post('/api/v1/kyc/digilocker/callback').set('Authorization', auth).send({ state, code });

describe('DigiLocker owner verification (mock provider)', () => {
  it('matches the English e-KYC name against the Kannada RTC Khatedar and sets Owner-Verified', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth); // 483/2: ಮಂಜುನಾಥ ಬಿನ್ ಸಿದ್ದಪ್ಪ
    const s = await start(owner.auth, plotId);
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ provider_mode: 'mock', expires_in_s: 600 });
    const v1 = await getStatus(ctx, owner.auth, plotId);

    const r = await callback(owner.auth, s.body.state, 'mock:Manjunath S|S/O: Siddappa');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ matched: true, owner_kyc_verified: true, matched_khatedar_index: 0, threshold: 0.85, snapshot_resealed: true });
    expect(r.body.best_score).toBeGreaterThanOrEqual(0.85);
    expect(r.body.care_of_score).toBe(1);

    // Owner-Verified is part of the sealed public summary, so the snapshot moves to a new version.
    const v2 = await getStatus(ctx, owner.auth, plotId);
    expect(v2.snapshot_version).toBe(v1.snapshot_version + 1);
    expect(v2.snapshot_sha256).not.toBe(v1.snapshot_sha256);
  });

  it('stores only a hash and the score: no raw e-KYC XML or name anywhere in the database', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const s = await start(owner.auth, plotId);
    await callback(owner.auth, s.body.state, 'mock:Manjunath S|S/O: Siddappa');
    const rows = (await ctx.db.query(`SELECT * FROM kyc_verifications WHERE plot_id = $1`, [plotId])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].kyc_name_sha256).toMatch(/^[0-9a-f]{64}$/);
    const dump = JSON.stringify((await ctx.db.query(`SELECT row_to_json(k) FROM kyc_verifications k`)).rows) +
      JSON.stringify((await ctx.db.query(`SELECT row_to_json(p) FROM plot_verifications p`)).rows) +
      JSON.stringify((await ctx.db.query(`SELECT row_to_json(h) FROM plot_snapshot_history h`)).rows);
    expect(dump).not.toContain('Manjunath S');
    expect(dump).not.toContain('<Poi');
    expect(dump).not.toContain('CertificateData');
  });

  it('does not verify a different person', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const s = await start(owner.auth, plotId);
    const r = await callback(owner.auth, s.body.state, 'mock:Ravi Kumar|S/O: Ramesh');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ matched: false, owner_kyc_verified: false, matched_khatedar_index: null, snapshot_resealed: false });
    expect(r.body.best_score).toBeLessThan(0.85);
    const row = (await ctx.db.query(`SELECT owner_kyc_verified FROM plot_verifications WHERE plot_id = $1`, [plotId])).rows[0];
    expect(row.owner_kyc_verified).toBe(false);
  });

  it('rejects a forged, expired or someone else\'s state', async () => {
    const owner = await login(ctx);
    const other = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const s = await start(owner.auth, plotId);
    const forged = s.body.state.slice(0, -4) + 'AAAA';
    expect((await callback(owner.auth, forged, 'mock:Manjunath S')).body.error).toBe('INVALID_STATE');
    expect((await callback(other.auth, s.body.state, 'mock:Manjunath S')).body.error).toBe('INVALID_STATE');
    // A session token must never pass as OAuth state.
    expect((await callback(owner.auth, owner.token, 'mock:Manjunath S')).body.error).toBe('INVALID_STATE');
    ctx.clock.advanceSeconds(601);
    expect((await callback(owner.auth, s.body.state, 'mock:Manjunath S')).body.error).toBe('INVALID_STATE');
  });

  it('maps provider errors and refuses before the RTC owners are known', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const s = await start(owner.auth, plotId);
    expect((await callback(owner.auth, s.body.state, 'mock-invalid')).body.error).toBe('INVALID_GRANT');
    const down = await callback(owner.auth, s.body.state, 'mock-down');
    expect(down.status).toBe(502);
    expect(down.body.error).toBe('DIGILOCKER_UNAVAILABLE');
    await ctx.db.query(`UPDATE plot_verifications SET bhoomi_status = 'QUEUED' WHERE plot_id = $1`, [plotId]);
    const early = await callback(owner.auth, s.body.state, 'mock:Manjunath S');
    expect(early.status).toBe(409);
    expect(early.body.error).toBe('RTC_NOT_READY');
  });

  it('only the plot owner can start verification', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const stranger = await login(ctx);
    expect([403, 404]).toContain((await start(stranger.auth, plotId)).status);
  });

  it('KYC on a plot with an ACTIVE pass re-signs the pass JWT for the new snapshot, same short_code', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const { passId } = await buyPass(ctx, owner.auth, plotId);
    const before = (await ctx.db.query(`SELECT * FROM listing_passes WHERE pass_id = $1`, [passId])).rows[0];
    const s = await start(owner.auth, plotId);
    await callback(owner.auth, s.body.state, 'mock:Manjunatha|S/O: Siddappa');
    const after = (await ctx.db.query(`SELECT * FROM listing_passes WHERE pass_id = $1`, [passId])).rows[0];
    expect(after.short_code).toBe(before.short_code);
    expect(after.token_version).toBe(2);
    expect(after.ad_kit_status).toBe('QUEUED');
  });
});

describe('Instagram ad kit generation', () => {
  async function activePass() {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const { passId } = await buyPass(ctx, owner.auth, plotId);
    return { owner, plotId, passId };
  }

  it('renders Feed + Story in English and Kannada, serves them from /cdn, and marks the kit RENDERED', async () => {
    const { owner, passId } = await activePass();
    const run = await ctx.services.adKitWorker.runOnce();
    expect(run).toEqual([expect.objectContaining({ pass_id: passId, outcome: 'RENDERED' })]);

    const view = await ctx.http.get(`/api/v1/passes/${passId}`).set('Authorization', owner.auth);
    const kit = view.body.ad_kit;
    expect(kit.status).toBe('RENDERED');
    expect(kit.snapshot_version).toBe(1);
    const code = view.body.short_code;
    for (const [k, file] of [['feed_en', 'feed-en'], ['story_en', 'story-en'], ['feed_kn', 'feed-kn'], ['story_kn', 'story-kn']] as const) {
      expect(kit[k]).toBe(`http://cdn.test/cdn/adkit/${code}/v1-${file}.png`);
      const res = await ctx.http.get(`/cdn/adkit/${code}/v1-${file}.png`).buffer(true).parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('image/png');
      expect(res.headers['cache-control']).toContain('public');
      const png = res.body as Buffer;
      expect({ w: png.readUInt32BE(16), h: png.readUInt32BE(20) }).toEqual(file.startsWith('feed') ? { w: 1080, h: 1350 } : { w: 1080, h: 1920 });
    }
    expect(readdirSync(path.join(ctx.config.adKitStorageDir, 'adkit', code)).sort()).toEqual(
      ['v1-feed-en.png', 'v1-feed-kn.png', 'v1-story-en.png', 'v1-story-kn.png'],
    );
    expect(await ctx.services.adKitWorker.runOnce()).toEqual([]); // nothing left to do
  }, 60000);

  it('re-renders as v2 after a refresh, keeping the short_code in the file path', async () => {
    const { owner, plotId, passId } = await activePass();
    await ctx.services.adKitWorker.runOnce();
    ctx.clock.advanceSeconds(3600);
    await ctx.http.post(`/api/v1/plots/${plotId}/refresh`).set('Authorization', owner.auth);
    const { drain } = await import('../helpers.js');
    await drain(ctx);
    expect((await ctx.services.adKitWorker.runOnce())[0]!.outcome).toBe('RENDERED');
    const p = (await ctx.db.query(`SELECT * FROM listing_passes WHERE pass_id = $1`, [passId])).rows[0];
    expect(p.ad_kit_snapshot_version).toBe(2);
    expect(p.ig_feed_png_en_url).toBe(`http://cdn.test/cdn/adkit/${p.short_code}/v2-feed-en.png`);
    const claims = await verifyVerificationJwt(p.verification_jwt, ctx.services.verificationKey.publicKey, { now: ctx.clock.now() });
    expect(claims.snapshot_version).toBe(2);
  }, 60000);

  it('skips a pass that was refunded before rendering', async () => {
    const { passId } = await activePass();
    await ctx.db.query(`UPDATE listing_passes SET status = 'REVOKED' WHERE pass_id = $1`, [passId]);
    expect((await ctx.services.adKitWorker.runOnce())[0]!.outcome).toBe('SKIPPED_INACTIVE');
  });

  it('retries a failed render with backoff, then gives up and marks the kit FAILED', async () => {
    const { passId } = await activePass();
    const storage = ctx.services.storage as { put: (...a: unknown[]) => Promise<string> };
    const realPut = storage.put;
    storage.put = async () => {
      throw new Error('disk full');
    };
    try {
      expect((await ctx.services.adKitWorker.runOnce())[0]!.outcome).toBe('RETRY_SCHEDULED');
      expect(await ctx.services.adKitWorker.runOnce()).toEqual([]); // not due yet
      for (let i = 0; i < 4; i++) {
        ctx.clock.advanceSeconds(3600);
        await ctx.services.adKitWorker.runOnce();
      }
    } finally {
      storage.put = realPut;
    }
    const job = (await ctx.db.query(`SELECT status, attempt_count, last_error FROM render_jobs WHERE pass_id = $1`, [passId])).rows[0];
    expect(job).toMatchObject({ status: 'FAILED_FINAL', attempt_count: 5, last_error: 'disk full' });
    expect((await ctx.db.query(`SELECT ad_kit_status FROM listing_passes WHERE pass_id = $1`, [passId])).rows[0].ad_kit_status).toBe('FAILED');
  }, 60000);

  it('the /cdn route refuses path traversal and non-PNG keys', async () => {
    for (const p of ['/cdn/../.env', '/cdn/%2e%2e/%2e%2e/package.json', '/cdn/adkit/x.txt', '/cdn/adkit/..%2F..%2F.env.png', '/cdn/nope.png']) {
      expect((await ctx.http.get(p)).status).toBe(404);
    }
  });

  it('JWKS publishes only the public ES256 key', async () => {
    const res = await ctx.http.get('/.well-known/jwks.json');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/jwk-set+json');
    expect(res.body.keys).toHaveLength(1);
    expect(res.body.keys[0]).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig' });
    expect(res.body.keys[0]).not.toHaveProperty('d');
  });
});

describe('dev simulators (UAT helpers)', () => {
  it('admin can simulate a signed captured webhook and run the render worker', async () => {
    const owner = await login(ctx);
    const admin = await login(ctx, 'ADMIN');
    const plotId = await completedPlot(ctx, owner.auth);
    const o = await ctx.http.post('/api/v1/passes/order').set('Authorization', owner.auth).send({ plot_id: plotId, tier_code: 'SINGLE_45D' });
    const sim = await ctx.http.post('/api/v1/dev/razorpay/simulate').set('Authorization', admin.auth)
      .send({ event: 'payment.captured', razorpay_order_id: o.body.razorpay_order_id });
    expect(sim.body).toMatchObject({ webhook_status: 200, webhook_response: { outcome: 'PASS_ACTIVATED' } });
    const r = await ctx.http.post('/api/v1/dev/adkit/run-now').set('Authorization', admin.auth);
    expect(r.body.processed[0].outcome).toBe('RENDERED');
    expect((await ctx.http.post('/api/v1/dev/razorpay/simulate').set('Authorization', owner.auth)
      .send({ event: 'payment.captured', razorpay_order_id: 'x' })).status).toBe(403);
  }, 60000);
});
