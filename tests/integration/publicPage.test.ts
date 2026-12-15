import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buyPass, completedPlot, createTestContext, localPoint, login, resetState, sendWebhook, submit, drain, type TestContext } from '../helpers.js';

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

const passRow = async (passId: string) => (await ctx.db.query(`SELECT * FROM listing_passes WHERE pass_id = $1`, [passId])).rows[0];
const events = async (passId: string) =>
  (await ctx.db.query(`SELECT event_type, utm_source, client_ip_hash FROM verification_events WHERE pass_id = $1 ORDER BY event_id`, [passId])).rows;

/** ACTIVE pass on a clean Perimeter Walk of 483/2, owner verified with DigiLocker. */
async function activePass(opts: { kyc?: boolean } = {}) {
  const owner = await login(ctx);
  const plotId = await completedPlot(ctx, owner.auth);
  if (opts.kyc) {
    const st = await ctx.http.post('/api/v1/kyc/digilocker/start').set('Authorization', owner.auth).send({ plot_id: plotId });
    const cb = await ctx.http
      .post('/api/v1/kyc/digilocker/callback')
      .set('Authorization', owner.auth)
      .send({ state: st.body.state, code: 'mock:Manjunath S|S/O: Siddappa' });
    expect(cb.body.matched).toBe(true);
  }
  const { passId, order } = await buyPass(ctx, owner.auth, plotId);
  const code = (await passRow(passId)).short_code as string;
  return { owner, plotId, passId, code, order };
}

const dispute = (code: string, body: object, ip = '203.0.113.10') =>
  ctx.http.post(`/api/v1/public/v/${code}/dispute`).set('X-Forwarded-For', ip).send(body);

describe('GET /api/v1/public/v/{short_code} - public-safe payload', () => {
  it('returns status, location, capture disclosure, checks, timestamp, proof id and both disclaimers', async () => {
    const p = await activePass({ kyc: true });
    const res = await ctx.http.get(`/api/v1/public/v/${p.code}?lang=kn`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      short_code: p.code,
      status: 'ACTIVE',
      lang: 'kn',
      capture_mode: 'PERIMETER_WALK',
      location: { village: { en: 'Kollegal', kn: 'ಕೊಳ್ಳೇಗಾಲ' }, district: { en: 'Chamarajanagar' } },
      capture_label: { en: 'Full Perimeter Walk' },
    });
    expect(res.body.checks.map((c: { en: string }) => c.en)).toEqual(
      expect.arrayContaining(['Bhoomi RTC (Pahani) Matched', 'Owner-Verified (DigiLocker)', 'Direct Gazetted Road Access Verified']),
    );
    expect(res.body.verified_at_ist).toMatch(/^\d{2}-[A-Z][a-z]{2}-\d{4} \d{2}:\d{2} IST$/);
    expect(res.body.disclaimer.en).toContain(res.body.verified_at_ist);
    expect(res.body.disclaimer.kn).toContain('ಕಾನೂನುಬದ್ಧ ಮಾಲೀಕತ್ವದ ಖಾತರಿಯಲ್ಲ');
    expect(res.body.non_govt_notice.en).toContain('not affiliated');
    expect(res.body.proof_id).toMatch(/^SHA-256: [0-9a-f]{4}\.\.\.[0-9a-f]{4}$/);
    expect(res.body.valid_until).toBe(new Date((await passRow(p.passId)).expires_at).toISOString());
    expect(res.body.silhouette.length).toBeGreaterThanOrEqual(4);
    for (const [x, y] of res.body.silhouette) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(100);
    }
  });

  it('never exposes owner names, survey/hissa numbers, coordinates, ids, the JWT or phone numbers', async () => {
    const p = await activePass({ kyc: true });
    const plot = (await ctx.db.query(`SELECT survey_number FROM plot_verifications WHERE plot_id = $1`, [p.plotId])).rows[0];
    await dispute(p.code, { reason_code: 'OTHER', reporter_phone: '9876543210' });
    const json = JSON.stringify((await ctx.http.get(`/api/v1/public/v/${p.code}`)).body);
    const html = (await ctx.http.get(`/v/${p.code}`)).text;
    for (const body of [json, html]) {
      expect(body).not.toContain(plot.survey_number);
      expect(body).not.toContain(p.plotId);
      expect(body).not.toContain(p.passId);
      expect(body).not.toMatch(/Manjunath|ಮಂಜುನಾಥ|Siddappa|ಸಿದ್ದಪ್ಪ|Khatedar/i);
      expect(body).not.toMatch(/12\.1[45]\d{3}|77\.1[01]\d{3}/); // no lat/lng of the mock village
      expect(body).not.toContain('eyJ'); // no JWT
      expect(body).not.toContain('9876543210');
      expect(body).not.toContain(p.order.razorpay_order_id);
    }
  });

  it('logs PUBLIC_WEB_VIEW, or QR_SCAN for ?src=ig_feed, with a hashed IP only', async () => {
    const p = await activePass();
    await ctx.http.get(`/api/v1/public/v/${p.code}`).set('X-Forwarded-For', '198.51.100.7');
    await ctx.http.get(`/v/${p.code}?src=ig_feed`).set('X-Forwarded-For', '198.51.100.7');
    const ev = await events(p.passId);
    expect(ev.map((e) => [e.event_type, e.utm_source])).toEqual([['PUBLIC_WEB_VIEW', null], ['QR_SCAN', 'ig_feed']]);
    expect(ev[0].client_ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(ev[0].client_ip_hash).toBe(ev[1].client_ip_hash);
    expect(JSON.stringify(ev)).not.toContain('198.51.100.7');
  });

  it('404s for unknown, malformed and unpaid codes', async () => {
    expect((await ctx.http.get('/api/v1/public/v/AAAAAAAA')).status).toBe(404);
    expect((await ctx.http.get('/api/v1/public/v/not-a-code')).status).toBe(404);
    const page = await ctx.http.get('/v/AAAAAAAA');
    expect(page.status).toBe(404);
    expect(page.text).toContain('data-testid="not-found"');
  });

  it('shows EXPIRED once the pass runs out, with no checks and no valid-until', async () => {
    const p = await activePass();
    ctx.clock.advanceSeconds(46 * 86400);
    const res = await ctx.http.get(`/api/v1/public/v/${p.code}`);
    expect(res.body).toMatchObject({ status: 'EXPIRED', checks: [], valid_until: null, silhouette: null });
    expect((await passRow(p.passId)).status).toBe('EXPIRED');
    const html = (await ctx.http.get(`/v/${p.code}`)).text;
    expect(html).toContain('data-status="EXPIRED"');
    expect(html).not.toContain('data-testid="checks"');
    expect(html).not.toContain('data-testid="open-app"');
    expect(html).not.toContain('data-testid="report"');
  });

  it('shows REVOKED after a full refund', async () => {
    const p = await activePass();
    const paymentId = (await passRow(p.passId)).razorpay_payment_id;
    await sendWebhook(ctx, { event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_x', payment_id: paymentId, amount: p.order.amount_paise } } } });
    const res = await ctx.http.get(`/api/v1/public/v/${p.code}`);
    expect(res.body).toMatchObject({ status: 'REVOKED', checks: [] });
  });

  it('shows a Single-Point Pin capture with its fence-unwalked disclosure', async () => {
    const owner = await login(ctx);
    const r = await submit(ctx, owner.auth, { capture_mode: 'SINGLE_POINT', pin_point: await localPoint(ctx, 50, 40), dpdp_consent: true });
    await drain(ctx);
    const { passId } = await buyPass(ctx, owner.auth, r.body.plot_id);
    const code = (await passRow(passId)).short_code;
    const res = await ctx.http.get(`/api/v1/public/v/${code}`);
    expect(res.body.capture_mode).toBe('SINGLE_POINT');
    expect(res.body.capture_label.en).toBe('Single-Point Pin Lock (Fence Unwalked)');
    expect(res.body.boundary_disclosure.en).toContain('Physical Fence Walk Not Performed');
  });
});

describe('POST /api/v1/public/v/{short_code}/dispute - DISPUTE_HOLD', () => {
  it('a court-stay report with a mobile number puts the pass on hold at once', async () => {
    const p = await activePass();
    const res = await dispute(p.code, { reason_code: 'COURT_STAY', notes: 'O.S. 123/2026 pending', reporter_phone: '+91 98765 43210' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'DISPUTE_HOLD', placed_hold: true, dispute_status: 'OPEN' });
    const row = await passRow(p.passId);
    expect(row.status).toBe('DISPUTE_HOLD');
    expect(row.hold_started_at).not.toBeNull();
    const d = (await ctx.db.query(`SELECT * FROM listing_disputes WHERE pass_id = $1`, [p.passId])).rows[0];
    expect(d).toMatchObject({ reason_code: 'COURT_STAY', reporter_phone: '+919876543210', status: 'OPEN', placed_hold: true });
    expect(d.reporter_ip_hash).toMatch(/^[0-9a-f]{64}$/);
    const view = (await ctx.http.get(`/api/v1/public/v/${p.code}`)).body;
    expect(view).toMatchObject({ status: 'DISPUTE_HOLD', checks: [] });
    const html = (await ctx.http.get(`/v/${p.code}`)).text;
    expect(html).toContain('data-status="DISPUTE_HOLD"');
    expect(html).not.toContain('Records verified · Pass active');
  });

  it('a report without a phone, or with reason OTHER, is logged but does not hold the pass', async () => {
    const p = await activePass();
    expect((await dispute(p.code, { reason_code: 'WRONG_BOUNDARY' })).body).toMatchObject({ placed_hold: false, status: 'ACTIVE' });
    expect((await dispute(p.code, { reason_code: 'OTHER', reporter_phone: '9876543210' }, '203.0.113.11')).body.placed_hold).toBe(false);
    expect((await passRow(p.passId)).status).toBe('ACTIVE');
  });

  it(`three different people reporting within a week hold the pass`, async () => {
    const p = await activePass();
    await dispute(p.code, { reason_code: 'OTHER' }, '203.0.113.21');
    await dispute(p.code, { reason_code: 'OTHER' }, '203.0.113.21'); // same person again does not count twice
    expect((await passRow(p.passId)).status).toBe('ACTIVE');
    await dispute(p.code, { reason_code: 'OTHER' }, '203.0.113.22');
    expect((await passRow(p.passId)).status).toBe('ACTIVE');
    const third = await dispute(p.code, { reason_code: 'OTHER' }, '203.0.113.23');
    expect(third.body).toMatchObject({ placed_hold: true, status: 'DISPUTE_HOLD' });
  });

  it('validates the body and refuses disputes on expired or revoked passes', async () => {
    const p = await activePass();
    expect((await dispute(p.code, { reason_code: 'NOPE' })).status).toBe(400);
    expect((await dispute(p.code, { reason_code: 'OTHER', notes: 'x'.repeat(1001) })).status).toBe(400);
    expect((await dispute(p.code, { reason_code: 'OTHER', extra: 1 })).status).toBe(400);
    expect((await dispute('AAAAAAAA', { reason_code: 'OTHER' })).status).toBe(404);
    ctx.clock.advanceSeconds(46 * 86400);
    const late = await dispute(p.code, { reason_code: 'COURT_STAY', reporter_phone: '9876543210' });
    expect(late.status).toBe(409);
    expect(late.body.error).toBe('PASS_NOT_ACTIVE');
  });

  it('rate-limits disputes to 5 an hour per IP', async () => {
    const p = await activePass();
    for (let i = 0; i < 5; i++) expect((await dispute(p.code, { reason_code: 'OTHER' }, '203.0.113.50')).status).toBe(200);
    expect((await dispute(p.code, { reason_code: 'OTHER' }, '203.0.113.50')).status).toBe(429);
  });

  it('an admin can clear a hold (back to ACTIVE) or confirm it (REVOKED); others cannot', async () => {
    const admin = await login(ctx, 'ADMIN');
    const a = await activePass();
    await dispute(a.code, { reason_code: 'COURT_STAY', reporter_phone: '9876543210' });
    const list = await ctx.http.get('/api/v1/admin/disputes').set('Authorization', admin.auth);
    expect(list.status).toBe(200);
    expect(list.body.disputes).toHaveLength(1);
    expect(list.body.disputes[0]).toMatchObject({ short_code: a.code, reporter_phone: '+919876543210', pass_status: 'DISPUTE_HOLD' });
    const id = list.body.disputes[0].dispute_id;
    expect((await ctx.http.post(`/api/v1/admin/disputes/${id}/resolve`).set('Authorization', a.owner.auth).send({ outcome: 'RESOLVED_VALID' })).status).toBe(403);
    const ok = await ctx.http.post(`/api/v1/admin/disputes/${id}/resolve`).set('Authorization', admin.auth).send({ outcome: 'RESOLVED_VALID' });
    expect(ok.body).toMatchObject({ outcome: 'RESOLVED_VALID', pass_status: 'ACTIVE' });
    expect((await ctx.http.get(`/api/v1/public/v/${a.code}`)).body.status).toBe('ACTIVE');
    expect((await ctx.http.post(`/api/v1/admin/disputes/${id}/resolve`).set('Authorization', admin.auth).send({ outcome: 'RESOLVED_VALID' })).status).toBe(409);

    const b = await activePass();
    await dispute(b.code, { reason_code: 'UNAUTHORIZED_BROKER', reporter_phone: '9876543211' }, '203.0.113.60');
    const id2 = (await ctx.http.get('/api/v1/admin/disputes').set('Authorization', admin.auth)).body.disputes[0].dispute_id;
    const revoke = await ctx.http.post(`/api/v1/admin/disputes/${id2}/resolve`).set('Authorization', admin.auth).send({ outcome: 'REVOKED_CONFIRMED' });
    expect(revoke.body.pass_status).toBe('REVOKED');
    expect((await passRow(b.passId)).revoked_reason).toBe('DISPUTE_CONFIRMED');
  });

  it('a refresh during a hold keeps the hold', async () => {
    const p = await activePass();
    await dispute(p.code, { reason_code: 'COURT_STAY', reporter_phone: '9876543210' });
    const ref = await ctx.http.post(`/api/v1/plots/${p.plotId}/refresh`).set('Authorization', p.owner.auth);
    expect(ref.status).toBe(202);
    await drain(ctx);
    expect((await passRow(p.passId)).status).toBe('DISPUTE_HOLD');
    expect((await ctx.http.get(`/api/v1/public/v/${p.code}`)).body).toMatchObject({ status: 'DISPUTE_HOLD', snapshot_version: 2 });
  });
});

describe('GET /v/{short_code} - server-rendered page', () => {
  it('sends a strict nonce CSP and no-store, and renders both languages with the chosen one active', async () => {
    const p = await activePass();
    const res = await ctx.http.get(`/v/${p.code}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    const csp = String(res.headers['content-security-policy']);
    expect(csp).toMatch(/default-src 'none'; style-src 'nonce-[A-Za-z0-9+/=]+'; script-src 'nonce-/);
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)![1]!;
    expect(res.text).toContain(`<script nonce="${nonce}">`);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.text).toContain('data-lang="en"');
    expect(res.text).toContain('ವಿವರ ಕೇಳಿ');
    expect(res.text).toContain('Inspect Full Survey Map &amp; Contact Seller in App');
  });

  it('picks the language from ?lang, then the bp_lang cookie, then a kn-IN browser', async () => {
    const p = await activePass();
    expect((await ctx.http.get(`/v/${p.code}?lang=kn`)).text).toContain('data-lang="kn"');
    expect((await ctx.http.get(`/v/${p.code}`).set('Cookie', 'bp_lang=kn')).text).toContain('data-lang="kn"');
    expect((await ctx.http.get(`/v/${p.code}`).set('Accept-Language', 'kn-IN,kn;q=0.9')).text).toContain('data-lang="kn"');
    expect((await ctx.http.get(`/v/${p.code}?lang=en`).set('Cookie', 'bp_lang=kn')).text).toContain('data-lang="en"');
  });

  it('escapes stored text', async () => {
    const p = await activePass();
    await ctx.db.query(`UPDATE plot_verifications SET village = '<script>alert(1)</script>' WHERE plot_id = $1`, [p.plotId]);
    const html = (await ctx.http.get(`/v/${p.code}`)).text;
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('serves the Kannada font with a long cache, and 404s anything else under /static', async () => {
    const font = await ctx.http.get('/static/fonts/kn-400.ttf');
    expect(font.status).toBe(200);
    expect(font.headers['content-type']).toBe('font/ttf');
    expect(font.headers['cache-control']).toContain('immutable');
    expect((await ctx.http.get('/static/fonts/../../.env')).status).toBe(404);
    expect((await ctx.http.get('/static/fonts/kn-900.ttf')).status).toBe(404);
  });
});

describe('GET /open/{short_code} - deferred deep link', () => {
  it('logs APP_DEEP_LINK and shows the app-coming-soon page while no store URL is set', async () => {
    const p = await activePass();
    const res = await ctx.http.get(`/open/${p.code}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('data-testid="open-app-page"');
    expect(res.text).toContain(`href="/v/${p.code}"`);
    expect((await events(p.passId)).map((e) => e.event_type)).toEqual(['APP_DEEP_LINK']);
  });

  it('redirects to the store with the short code in the install referrer once APP_STORE_URL is set', async () => {
    const p = await activePass();
    ctx.config.appStoreUrl = 'https://play.google.com/store/apps/details?id=in.bhoomiproof.app';
    try {
      const res = await ctx.http.get(`/open/${p.code}`);
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(`https://play.google.com/store/apps/details?id=in.bhoomiproof.app&referrer=bp_code%3D${p.code}`);
    } finally {
      ctx.config.appStoreUrl = '';
    }
  });
});
