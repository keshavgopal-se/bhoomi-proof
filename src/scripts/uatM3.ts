/**
 * Milestone 3 UAT helper. Run against a live API (npm run dev):
 *
 *   npm run uat:m3                       # create one pass in every public state and print the page links
 *   npm run uat:m3 -- --fixtures f.json  # same, write the short codes to f.json (used by the Playwright suite)
 *
 * States created: ACTIVE (Perimeter Walk + DigiLocker owner match), ACTIVE (Single-Point Pin),
 * EXPIRED, REVOKED (full refund), DISPUTE_HOLD, plus spare ACTIVE passes for dispute tests.
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import pg from 'pg';

const API = process.env.UAT_API_URL ?? `http://localhost:${process.env.PORT ?? 8080}`;
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
const fixturesPath = (() => {
  const i = process.argv.indexOf('--fixtures');
  return i >= 0 ? process.argv[i + 1] : undefined;
})();
const spares = Number(process.env.E2E_SPARE_PASSES ?? (fixturesPath ? 6 : 1));

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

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

const ok = (cond: boolean, msg: string) => {
  console.log(`   ${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!cond) process.exitCode = 1;
};

async function main() {
  const health = await call('GET', '/healthz').catch(() => null);
  if (!health || health.status !== 200) throw new Error(`API not reachable at ${API}. Start it with: npm run dev`);
  const login = async (phone: string, role: string, name: string) =>
    (await call('POST', '/api/v1/dev/login', undefined, { phone_e164: phone, role, full_name: name })).body;
  const seller = await login('+919900000031', 'OWNER', 'UAT Seller M3');
  const admin = await login('+919900000002', 'ADMIN', 'UAT Admin');
  await call('PUT', '/api/v1/dev/outages/BHOOMI', admin.token, { mode: 'NONE' });
  await call('POST', '/api/v1/dev/circuits/reset', admin.token);

  const complete = async (plotId: string, token: string) => {
    for (let i = 0; i < 40; i++) {
      const s = await call('GET', `/api/v1/plots/${plotId}/status`, token);
      if (s.body.overall_sync_status === 'COMPLETE') return s.body;
      await call('POST', '/api/v1/dev/jobs/run-now', admin.token);
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`plot ${plotId} did not reach COMPLETE`);
  };
  const walk = async () => poly([[-2, 1], [50, -2], [102, 2], [99, 81], [48, 78], [1, 82]]);
  let sellerSeq = 0;
  /** Capture -> COMPLETE -> order -> signed capture webhook -> ACTIVE pass (each by its own seller, like real listings). */
  const activePass = async (capture: Record<string, unknown>, opts: { kyc?: boolean } = {}) => {
    sellerSeq += 1;
    const owner = sellerSeq === 1 ? seller : await login(`+9198000${String(sellerSeq).padStart(5, '0')}`, 'OWNER', `UAT Seller M3 #${sellerSeq}`);
    const r = await call('POST', '/api/v1/plots/submit', owner.token, { client_capture_uuid: randomUUID(), dpdp_consent: true, ...capture });
    if (r.status !== 202) throw new Error(`submit failed: ${r.status} ${JSON.stringify(r.body)}`);
    await complete(r.body.plot_id, owner.token);
    if (opts.kyc) {
      const st = await call('POST', '/api/v1/kyc/digilocker/start', owner.token, { plot_id: r.body.plot_id });
      await call('POST', '/api/v1/kyc/digilocker/callback', owner.token, { state: st.body.state, code: 'mock:Manjunath S|S/O: Siddappa' });
    }
    const o = await call('POST', '/api/v1/passes/order', owner.token, { plot_id: r.body.plot_id, tier_code: 'SINGLE_45D' });
    if (o.status !== 201) throw new Error(`order failed: ${o.status} ${JSON.stringify(o.body)}`);
    const hook = await call('POST', '/api/v1/dev/razorpay/simulate', admin.token, { event: 'payment.captured', razorpay_order_id: o.body.razorpay_order_id });
    if (hook.body.webhook_response?.outcome !== 'PASS_ACTIVATED') throw new Error(`capture failed: ${JSON.stringify(hook.body)}`);
    const pass = (await call('GET', `/api/v1/passes/${o.body.pass_id}`, owner.token)).body;
    return { code: pass.short_code as string, passId: o.body.pass_id as string, orderId: o.body.razorpay_order_id as string };
  };

  console.log('\nM3-UAT setup - one listing pass in every public state');
  const walked = await activePass({ capture_mode: 'PERIMETER_WALK', survey_no: '483/2', walked_geojson: await walk() }, { kyc: true });
  ok(!!walked.code, `ACTIVE, Perimeter Walk + owner verified: ${walked.code}`);
  const pin = await activePass({ capture_mode: 'SINGLE_POINT', survey_no: '483/2', pin_point: await pt(50, 40) });
  ok(!!pin.code, `ACTIVE, Single-Point Pin: ${pin.code}`);

  const expired = await activePass({ capture_mode: 'PERIMETER_WALK', survey_no: '483/2', walked_geojson: await walk() });
  await db.query(`UPDATE listing_passes SET expires_at = NOW() - INTERVAL '1 minute' WHERE pass_id = $1`, [expired.passId]);
  ok(!!expired.code, `EXPIRED (expiry moved into the past): ${expired.code}`);

  const revoked = await activePass({ capture_mode: 'PERIMETER_WALK', survey_no: '483/2', walked_geojson: await walk() });
  const refund = await call('POST', '/api/v1/dev/razorpay/simulate', admin.token, { event: 'refund.processed', razorpay_order_id: revoked.orderId });
  ok(refund.body.webhook_response?.outcome === 'REFUND_REVOKED_PASS', `REVOKED (full refund): ${revoked.code}`);

  const held = await activePass({ capture_mode: 'PERIMETER_WALK', survey_no: '483/2', walked_geojson: await walk() });
  const d = await call('POST', `/api/v1/public/v/${held.code}/dispute`, undefined, {
    reason_code: 'COURT_STAY', notes: 'UAT: O.S. case pending at Kollegal civil court', reporter_phone: '9876543210',
  });
  ok(d.body?.placed_hold === true && d.body?.status === 'DISPUTE_HOLD', `DISPUTE_HOLD (court-stay report with a phone number): ${held.code}`);

  const spare: string[] = [];
  for (let i = 0; i < spares; i++) spare.push((await activePass({ capture_mode: 'PERIMETER_WALK', survey_no: '483/2', walked_geojson: await walk() })).code);
  ok(spare.length === spares, `${spares} spare ACTIVE pass(es) for dispute tests: ${spare.join(', ')}`);

  console.log('\nM3-UAT checks - public payload never leaks private data');
  const pub = await call('GET', `/api/v1/public/v/${walked.code}?lang=kn`);
  const text = JSON.stringify(pub.body);
  ok(pub.status === 200 && pub.body.status === 'ACTIVE' && pub.body.checks.length > 0, `public API ${pub.status}, ${pub.body.checks.length} checks`);
  ok(!/483\/2|Manjunath|ಮಂಜುನಾಥ|Siddappa|plot_id|pass_id|verification_jwt|12\.15|77\.10/.test(text), 'no survey number, owner name, ids, token or coordinates in the public payload');
  const html = await (await fetch(`${API}/v/${walked.code}`)).text();
  ok(!/483\/2|Manjunath|ಮಂಜುನಾಥ|Siddappa|eyJ/.test(html) && html.includes('data-testid="status-banner"'), 'the HTML page has the same redaction');

  const base = API.replace(/\/$/, '');
  console.log(`\nOpen these on your phone or laptop (same Wi-Fi: replace localhost with your Mac's IP):
   ACTIVE walk + owner verified  ${base}/v/${walked.code}
   ACTIVE single-point pin       ${base}/v/${pin.code}
   EXPIRED                       ${base}/v/${expired.code}
   REVOKED (refunded)            ${base}/v/${revoked.code}
   DISPUTE_HOLD                  ${base}/v/${held.code}
   Spare ACTIVE (try a dispute)  ${base}/v/${spare[0]}
   Kannada first                 ${base}/v/${walked.code}?lang=kn\n`);

  if (fixturesPath) {
    await writeFile(
      fixturesPath,
      JSON.stringify({ active: walked.code, singlePoint: pin.code, expired: expired.code, revoked: revoked.code, held: held.code, spare }, null, 2),
    );
    console.log(`wrote ${fixturesPath}`);
  }
}

await db.connect();
try {
  await main();
} finally {
  await db.end();
}
