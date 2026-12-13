/**
 * Milestone 2 UAT helper. Run against a live API (npm run dev):
 *
 *   npm run uat:m2
 *
 * Walks through the payment gate, Razorpay order + signed webhook, short_code + ES256 JWT,
 * DigiLocker name match, the Instagram ad kit, refresh re-signing and refund revocation.
 * Downloads the rendered PNGs to uat/adkit/ so you can open them.
 */
import 'dotenv/config';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import pg from 'pg';
import { verifyVerificationJwt } from '../tokens/verificationJwt.js';

const API = process.env.UAT_API_URL ?? `http://localhost:${process.env.PORT ?? 8080}`;
const WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET ?? '';
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });

async function pt(dx: number, dy: number) {
  const { rows } = await db.query('SELECT ST_Y(g) AS lat, ST_X(g) AS lng FROM bp_mock_local_point($1, $2) g', [dx, dy]);
  return { lat: Number(rows[0].lat), lng: Number(rows[0].lng) };
}
async function poly(vertices: [number, number][]) {
  const ring: number[][] = [];
  for (const [x, y] of vertices) {
    const p = await pt(x, y);
    ring.push([p.lng, p.lat]);
  }
  ring.push(ring[0]!);
  return { type: 'Polygon', coordinates: [ring] };
}

async function call(method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}) {
  const raw = typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body);
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(raw === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: raw,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const ok = (cond: boolean, msg: string) => {
  console.log(`   ${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!cond) process.exitCode = 1;
};

async function complete(token: string, adminToken: string, plotId: string) {
  for (let i = 0; i < 30; i++) {
    const s = await call('GET', `/api/v1/plots/${plotId}/status`, token);
    if (s.body.overall_sync_status === 'COMPLETE') return s.body;
    await call('POST', '/api/v1/dev/jobs/run-now', adminToken);
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`plot ${plotId} did not reach COMPLETE`);
}

/** Signs exactly like Razorpay: X-Razorpay-Signature = hex(HMAC_SHA256(raw_body, webhook_secret)). */
function webhook(event: object, opts: { eventId?: string; secret?: string } = {}) {
  const raw = JSON.stringify(event);
  const sig = createHmac('sha256', opts.secret ?? WEBHOOK_SECRET).update(raw).digest('hex');
  return call('POST', '/api/v1/webhooks/razorpay', undefined, raw, {
    'x-razorpay-signature': sig,
    'x-razorpay-event-id': opts.eventId ?? `evt_uat_${randomUUID().slice(0, 8)}`,
  });
}
const captured = (orderId: string, amount: number, paymentId = `pay_uat_${randomUUID().slice(0, 8)}`) => ({
  entity: 'event', event: 'payment.captured',
  payload: { payment: { entity: { id: paymentId, order_id: orderId, amount, currency: 'INR', status: 'captured' } } },
});

async function run() {
  const health = await call('GET', '/healthz').catch(() => null);
  if (!health || health.status !== 200) throw new Error(`API not reachable at ${API}. Start it with: npm run dev`);
  if (WEBHOOK_SECRET.length < 16) throw new Error('RAZORPAY_WEBHOOK_SECRET missing from .env (see .env.example)');
  const login = async (phone: string, role: string, name: string) =>
    (await call('POST', '/api/v1/dev/login', undefined, { phone_e164: phone, role, full_name: name })).body;
  const owner = await login('+919900000011', 'OWNER', 'UAT Seller M2');
  const admin = await login('+919900000002', 'ADMIN', 'UAT Admin');
  await call('PUT', '/api/v1/dev/outages/BHOOMI', admin.token, { mode: 'NONE' });
  await call('POST', '/api/v1/dev/circuits/reset', admin.token);
  const sub = (body: object) => call('POST', '/api/v1/plots/submit', owner.token, { client_capture_uuid: randomUUID(), ...body });
  const order = (plotId: string, tier = 'SINGLE_45D') => call('POST', '/api/v1/passes/order', owner.token, { plot_id: plotId, tier_code: tier });

  console.log('\nM2-UAT 1 - Payment Gate Guards (no Razorpay order unless every gate passes)');
  let r = await sub({ capture_mode: 'SINGLE_POINT', pin_point: await pt(50, 40), survey_no: '483/2' });
  const queuedPlot = r.body.plot_id;
  let o = await order(queuedPlot);
  ok(o.status === 422 && o.body.blocking_reasons.includes('SYNC_NOT_COMPLETE'), `govt checks still queued -> ${o.status} ${JSON.stringify(o.body.blocking_reasons)}`);
  await complete(owner.token, admin.token, queuedPlot);
  o = await order(queuedPlot);
  ok(o.status === 422 && JSON.stringify(o.body.blocking_reasons) === '["DPDP_CONSENT_MISSING"]', `COMPLETE but no DPDP consent -> ${o.status} ${JSON.stringify(o.body.blocking_reasons)}`);
  r = await sub({ capture_mode: 'PERIMETER_WALK', survey_no: '483/2', dpdp_consent: true, walked_geojson: await poly([[0, 0], [125, 0], [125, 80], [0, 80]]) });
  o = await order(r.body.plot_id);
  ok(o.status === 422 && o.body.blocking_reasons.includes('BOUNDARY_BLOCKED_ENCROACHMENT'), `walk spilling into 484 -> ${JSON.stringify(o.body.blocking_reasons)}`);
  r = await sub({ capture_mode: 'SINGLE_POINT', pin_point: await pt(98, 40), survey_no: '483/2', dpdp_consent: true });
  await complete(owner.token, admin.token, r.body.plot_id);
  o = await order(r.body.plot_id);
  ok(o.status === 422 && o.body.blocking_reasons.includes('BOUNDARY_EDGE_AMBIGUOUS_PIN'), `pin 2m from the 483/2 edge -> ${JSON.stringify(o.body.blocking_reasons)}`);
  r = await sub({ capture_mode: 'SINGLE_POINT', pin_point: await pt(260, 40), dpdp_consent: true });
  await complete(owner.token, admin.token, r.body.plot_id);
  o = await order(r.body.plot_id);
  ok(o.status === 422 && o.body.blocking_reasons.includes('AREA_VARIANCE_ABOVE_20_PCT'), `survey 486 (~21% RTC/map variance) -> ${JSON.stringify(o.body.blocking_reasons)}`);

  console.log('\nM2-UAT 2 - Razorpay order and HMAC-verified webhook (Perimeter Walk on 483/2)');
  r = await sub({ capture_mode: 'PERIMETER_WALK', survey_no: '483/2', dpdp_consent: true, walked_geojson: await poly([[-2, 1], [50, -2], [102, 2], [99, 81], [48, 78], [1, 82]]) });
  const plotId = r.body.plot_id;
  const v1 = await complete(owner.token, admin.token, plotId);
  o = await order(plotId);
  ok(o.status === 201 && o.body.amount_paise === 94282, `order ${o.body.razorpay_order_id}: ₹${o.body.base_paise / 100} + GST ₹${o.body.gst_paise / 100} = ₹${o.body.amount_paise / 100} (mode ${o.body.razorpay_mode})`);
  const again = await order(plotId);
  ok(again.status === 200 && again.body.razorpay_order_id === o.body.razorpay_order_id, 'double-tap reuses the same pending order');
  const forged = await webhook(captured(o.body.razorpay_order_id, o.body.amount_paise), { secret: 'attacker-guessed-secret-123' });
  ok(forged.status === 400 && forged.body.error === 'INVALID_SIGNATURE', `forged signature -> ${forged.status} ${forged.body.error}`);
  const cheap = await webhook(captured(o.body.razorpay_order_id, 100));
  ok(cheap.body.outcome === 'AMOUNT_MISMATCH', `₹1 capture for a ₹942.82 order -> ${cheap.body.outcome}`);
  const ev = captured(o.body.razorpay_order_id, o.body.amount_paise);
  const hook = await webhook(ev, { eventId: 'evt_uat_dup_' + o.body.pass_id.slice(0, 8) });
  ok(hook.body.outcome === 'PASS_ACTIVATED', `signed payment.captured -> ${hook.body.outcome}`);
  const dup = await webhook(ev, { eventId: 'evt_uat_dup_' + o.body.pass_id.slice(0, 8) });
  ok(dup.body.outcome === 'DUPLICATE', `same X-Razorpay-Event-Id again -> ${dup.body.outcome}`);

  console.log('\nM2-UAT 3 - Base62 short_code and ES256 verification JWT');
  let pass = (await call('GET', `/api/v1/passes/${o.body.pass_id}`, owner.token)).body;
  ok(pass.status === 'ACTIVE' && /^[0-9A-Za-z]{8}$/.test(pass.short_code), `pass ${pass.status}, short_code ${pass.short_code}, expires ${pass.expires_at}`);
  console.log(`         public URL: ${pass.public_url}\n         QR (feed):  ${pass.qr_urls.feed}\n         proof id:   ${pass.proof_id}`);
  const jwks = (await call('GET', '/.well-known/jwks.json')).body;
  const claims = await verifyVerificationJwt(pass.verification_jwt, jwks.keys[0], { expectedSnapshotSha256: v1.snapshot_sha256 });
  ok(claims.short_code === pass.short_code && claims.snapshot_sha256 === v1.snapshot_sha256, `JWT verifies with /.well-known/jwks.json (ES256, kid ${jwks.keys[0].kid}) and is bound to snapshot v${claims.snapshot_version}`);
  const tampered = pass.verification_jwt.replace(/\.([^.]+)\./, (_m: string, p: string) => {
    const c = JSON.parse(Buffer.from(p, 'base64url').toString());
    c.boundary_lock_status = 'LOCKED_ALIGNED_TAMPERED';
    return `.${Buffer.from(JSON.stringify(c)).toString('base64url')}.`;
  });
  ok(await verifyVerificationJwt(tampered, jwks.keys[0]).then(() => false, () => true), 'a tampered JWT fails signature verification');

  console.log('\nM2-UAT 4 - DigiLocker owner match (English e-KYC name vs Kannada RTC "ಮಂಜುನಾಥ ಬಿನ್ ಸಿದ್ದಪ್ಪ")');
  let st = await call('POST', '/api/v1/kyc/digilocker/start', owner.token, { plot_id: plotId });
  let k = await call('POST', '/api/v1/kyc/digilocker/callback', owner.token, { state: st.body.state, code: 'mock:Ravi Kumar|S/O: Ramesh' });
  ok(k.body.matched === false, `"Ravi Kumar" -> matched ${k.body.matched}, score ${k.body.best_score} (< ${k.body.threshold})`);
  st = await call('POST', '/api/v1/kyc/digilocker/start', owner.token, { plot_id: plotId });
  k = await call('POST', '/api/v1/kyc/digilocker/callback', owner.token, { state: st.body.state, code: 'mock:Manjunath S|S/O: Siddappa' });
  ok(k.body.matched === true && k.body.owner_kyc_verified === true, `"Manjunath S, S/O Siddappa" -> matched ${k.body.matched}, score ${k.body.best_score}, care_of ${k.body.care_of_score}, snapshot resealed ${k.body.snapshot_resealed}`);
  const kycRow = (await db.query(`SELECT kyc_name_sha256, best_score FROM kyc_verifications WHERE plot_id = $1 ORDER BY created_at DESC LIMIT 1`, [plotId])).rows[0];
  ok(/^[0-9a-f]{64}$/.test(kycRow.kyc_name_sha256), 'DB keeps only a name hash + score (no Aadhaar XML, no name)');

  console.log('\nM2-UAT 5 - Instagram Ad Kit (Noto Sans Kannada + English, Feed 4:5 and Story 9:16)');
  const render = await call('POST', '/api/v1/dev/adkit/run-now', admin.token);
  pass = (await call('GET', `/api/v1/passes/${o.body.pass_id}`, owner.token)).body;
  ok(pass.ad_kit.status === 'RENDERED', `ad kit ${pass.ad_kit.status} for snapshot v${pass.ad_kit.snapshot_version} (${render.body.processed.length} job(s))`);
  await mkdir('uat/adkit', { recursive: true });
  for (const key of ['feed_en', 'story_en', 'feed_kn', 'story_kn'] as const) {
    const url = pass.ad_kit[key] as string;
    const res = await fetch(url);
    const png = Buffer.from(await res.arrayBuffer());
    const file = `uat/adkit/${pass.short_code}-${key}.png`;
    await writeFile(file, png);
    ok(res.status === 200 && png.readUInt32BE(16) === 1080, `${key}: ${png.readUInt32BE(16)}x${png.readUInt32BE(20)} -> ${file}`);
  }

  console.log('\nM2-UAT 6 - Refresh re-signs the token and re-renders the kit, same short_code');
  const before = pass;
  const ref = await call('POST', `/api/v1/plots/${plotId}/refresh`, owner.token);
  ok(ref.status === 202, `refresh -> ${ref.status}, snapshot_version ${ref.body?.snapshot_version}, credits left ${ref.body?.refresh_credits_remaining}`);
  await complete(owner.token, admin.token, plotId);
  await call('POST', '/api/v1/dev/adkit/run-now', admin.token);
  pass = (await call('GET', `/api/v1/passes/${o.body.pass_id}`, owner.token)).body;
  ok(pass.short_code === before.short_code && pass.token_version === before.token_version + 1,
    `short_code ${pass.short_code} unchanged, token_version ${before.token_version} -> ${pass.token_version}, ad kit v${pass.ad_kit.snapshot_version}`);

  console.log('\nM2-UAT 7 - Full refund revokes the pass');
  const paymentId = (await db.query(`SELECT razorpay_payment_id FROM listing_passes WHERE pass_id = $1`, [o.body.pass_id])).rows[0].razorpay_payment_id;
  const refund = await webhook({ event: 'refund.processed', payload: { refund: { entity: { id: `rfnd_uat_${randomUUID().slice(0, 8)}`, payment_id: paymentId, amount: o.body.amount_paise } } } });
  pass = (await call('GET', `/api/v1/passes/${o.body.pass_id}`, owner.token)).body;
  ok(refund.body.outcome === 'REFUND_REVOKED_PASS' && pass.status === 'REVOKED', `refund.processed -> ${refund.body.outcome}, pass ${pass.status}`);

  console.log(`\nDone. Ad kit PNGs are in uat/adkit/. Owner token:\n${owner.token}\n`);
}

await db.connect();
try {
  await run();
} finally {
  await db.end();
}
