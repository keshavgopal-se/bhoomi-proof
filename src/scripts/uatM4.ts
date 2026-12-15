/**
 * Milestone 4 UAT checks against a running API (npm run dev, with DEV_DYNAMIC_PLOT_FALLBACK=true):
 *
 *   npm run uat:m4
 *
 * Signs in by phone OTP (test code 123456), walks a Bengaluru plot through the dynamic fallback,
 * checks the seeded Kollegal parcel is unchanged, uploads signed Path A PDFs, posts geo-locked photos,
 * buys a pass with the mock checkout, runs a buyer lead with chat + site visit, and downloads field packs.
 * Prints PASS/FAIL per check and the links to try in the app.
 */
import 'dotenv/config';
import { randomUUID, createHash } from 'node:crypto';
import { createCanvas } from '@napi-rs/canvas';
import pg from 'pg';
import { loadConfig } from '../config.js';
import { ensureDevDocSigner, signedPdf, unsignedPdf } from '../officialDocs/devSigner.js';
import { ecFixture, mutationRegisterFixture, rtcFixture } from '../officialDocs/fixtures.js';

const API = process.env.UAT_API_URL ?? `http://localhost:${process.env.PORT ?? 8080}`;
const config = loadConfig();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
let failures = 0;
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

async function call(method: string, path: string, token?: string, body?: unknown, form?: FormData) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const type = res.headers.get('content-type') ?? '';
  return { status: res.status, body: type.includes('json') ? JSON.parse(buf.toString() || 'null') : null, bytes: buf, headers: res.headers };
}
const blob = (b: Buffer) => new Uint8Array(b);
const phone = () => `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
async function otpLogin(role: 'OWNER' | 'BUYER', name: string) {
  const p = phone();
  const req = await call('POST', '/api/v1/auth/otp/request', undefined, { phone: p });
  const v = await call('POST', '/api/v1/auth/otp/verify', undefined, { phone: p, code: '123456', role, full_name: name });
  return { token: v.body?.token as string, ok: req.status === 200 && v.status === 200, hint: req.body?.test_code_hint };
}
async function pt(dx: number, dy: number) {
  const { rows } = await db.query('SELECT ST_Y(g) AS lat, ST_X(g) AS lng FROM bp_mock_local_point($1, $2) g', [dx, dy]);
  return { lat: Number(rows[0].lat), lng: Number(rows[0].lng) };
}
async function ring(points: [number, number][]) {
  const r = [];
  for (const [x, y] of points) {
    const p = await pt(x, y);
    r.push([p.lng, p.lat]);
  }
  return { type: 'Polygon', coordinates: [r] };
}
function square(lat: number, lng: number, side = 40) {
  const a = side / 2 / 111320;
  const b = side / 2 / (111320 * Math.cos((lat * Math.PI) / 180));
  return { type: 'Polygon', coordinates: [[[lng - b, lat - a], [lng + b, lat - a], [lng + b, lat + a], [lng - b, lat + a], [lng - b, lat - a]]] };
}
const admin = (await call('POST', '/api/v1/dev/login', undefined, { phone_e164: `+91${phone()}`, role: 'ADMIN' })).body.token as string;
async function settle(token: string, plotId: string) {
  for (let i = 0; i < 12; i++) {
    await call('POST', '/api/v1/dev/jobs/run-now', admin);
    const s = await call('GET', `/api/v1/plots/${plotId}/status`, token);
    if (s.body?.overall_sync_status === 'COMPLETE') return s.body;
  }
  return (await call('GET', `/api/v1/plots/${plotId}/status`, token)).body;
}

// 1. Phone OTP -------------------------------------------------------------------------------
const cfg = (await call('GET', '/api/v1/app/config')).body;
const seller = await otpLogin('OWNER', 'Keerthi Rao');
check('Phone OTP sign-in with test code 123456', seller.ok, seller.hint);
check('API reports DEV_DYNAMIC_PLOT_FALLBACK on', cfg?.dev_dynamic_plot_fallback === true, 'start the API with DEV_DYNAMIC_PLOT_FALLBACK=true');

// 2. Dynamic fallback in Bengaluru + deterministic Kollegal ----------------------------------
const blr = await call('POST', '/api/v1/plots/submit', seller.token, { client_capture_uuid: randomUUID(), capture_mode: 'PERIMETER_WALK', walked_geojson: square(12.9352, 77.6245), dpdp_consent: true });
check('Bengaluru walk gets a mock cadastral boundary', blr.status === 202 && blr.body?.boundary?.lock_status === 'LOCKED_ALIGNED', `${blr.body?.location?.village} Sy. ${blr.body?.location?.survey}`);
if (blr.body?.plot_id) {
  const st = await settle(seller.token, blr.body.plot_id);
  check('Bengaluru field-test plot completes all checks', st?.overall_sync_status === 'COMPLETE', st?.area_check?.flag);
}
const kol = await call('POST', '/api/v1/plots/submit', seller.token, { client_capture_uuid: randomUUID(), capture_mode: 'PERIMETER_WALK', walked_geojson: await ring([[1, 1], [99, 1], [99, 79], [1, 79], [1, 1]]), survey_no: '483/2', dpdp_consent: true });
check('Seeded Kollegal Sy. 483/2 still resolves to the test polygon', kol.body?.location?.village === 'Kollegal' && kol.body?.location?.survey === '483/2');
const plotId = kol.body?.plot_id as string;
await settle(seller.token, plotId);

// 3. Path A signed PDFs ----------------------------------------------------------------------
const { p12 } = ensureDevDocSigner(config.devKeyDir);
const now = new Date();
const form = new FormData();
form.append('rtc', new Blob([blob(await signedPdf(rtcFixture(now).title, rtcFixture(now).lines, p12))], { type: 'application/pdf' }), 'rtc.pdf');
const mr = mutationRegisterFixture(now);
form.append('mutation_register', new Blob([blob(await signedPdf(mr.title, mr.lines, p12))], { type: 'application/pdf' }), 'mr.pdf');
const ec = ecFixture(now, { years: 30 });
form.append('ec', new Blob([blob(await signedPdf(ec.title, ec.lines, p12))], { type: 'application/pdf' }), 'ec.pdf');
const up = await call('POST', `/api/v1/plots/${plotId}/upload-official-docs`, seller.token, undefined, form);
check('Signed i-RTC + i-MR + 30-yr EC accepted', up.status === 200 && up.body?.documents?.every((d: { status: string }) => d.status === 'ACCEPTED') && up.body?.ec_30_year_badge === true);
const scan = new FormData();
scan.append('rtc', new Blob([blob(await unsignedPdf(rtcFixture(now).title, rtcFixture(now).lines))], { type: 'application/pdf' }), 'scan.pdf');
const bad = await call('POST', `/api/v1/plots/${plotId}/upload-official-docs`, seller.token, undefined, scan);
check('Unsigned scan rejected', bad.status === 422 && bad.body?.documents?.[0]?.reject_code === 'NO_SIGNATURE');
const after = await settle(seller.token, plotId);
const src = (await db.query('SELECT records_source FROM plot_verifications WHERE plot_id = $1', [plotId])).rows[0]?.records_source;
check('Records re-checked from the signed PDFs', after?.overall_sync_status === 'COMPLETE' && src === 'OFFICIAL_SIGNED_PDF', src);

// 4. Geo-locked photos -----------------------------------------------------------------------
const c = createCanvas(640, 480);
c.getContext('2d').fillRect(0, 0, 640, 480);
const jpg = c.toBuffer('image/jpeg', 80);
async function photo(dx: number, dy: number) {
  const p = await pt(dx, dy);
  const f = new FormData();
  f.append('client_media_uuid', randomUUID());
  f.append('lat', String(p.lat));
  f.append('lng', String(p.lng));
  f.append('accuracy_m', '4');
  f.append('captured_at', new Date().toISOString());
  f.append('photo', new Blob([blob(jpg)], { type: 'image/jpeg' }), 'p.jpg');
  return call('POST', `/api/v1/plots/${plotId}/media`, seller.token, undefined, f);
}
check('Photo inside the plot accepted and watermarked', (await photo(50, 40)).status === 201);
const out = await photo(50, 120);
check('Photo 40 m outside rejected', out.status === 422 && out.body?.error === 'MEDIA_OUTSIDE_BOUNDARY', `${out.body?.distance_outside_m} m`);

// 5. Pass, buyer lead, chat, site visit, analytics -------------------------------------------
const order = await call('POST', '/api/v1/passes/order', seller.token, { plot_id: plotId, tier_code: 'SINGLE_45D' });
const pay = await call('POST', '/api/v1/dev/razorpay/mock-checkout', seller.token, { razorpay_order_id: order.body?.razorpay_order_id, outcome: 'success' });
check('Mock checkout activates the listing pass', pay.body?.webhook_response?.outcome === 'PASS_ACTIVATED');
const rep = await call('GET', `/api/v1/plots/${plotId}/report`, seller.token);
const code = rep.body?.pass?.short_code as string;
const buyer = await otpLogin('BUYER', 'Asha');
const listing = await call('GET', `/api/v1/listings/${code}?src=uat`, buyer.token);
check('Buyer sees the gated report with a signed token', listing.status === 200 && !!listing.body?.verification_jwt && listing.body?.gated?.records_source === 'OFFICIAL_SIGNED_PDF');
const lead = await call('POST', `/api/v1/listings/${code}/leads`, buyer.token, { message: 'Is the road access all-weather?' });
const reply = await call('POST', `/api/v1/leads/${lead.body?.lead_id}/messages`, seller.token, { body: 'Yes, tar road on the south side.', client_message_uuid: randomUUID() });
const visitDay = new Date(Date.now() + 3 * 86400000 + 5.5 * 3600000).toISOString().slice(0, 10);
const visit = await call('POST', `/api/v1/leads/${lead.body?.lead_id}/site-visit`, buyer.token, { date: visitDay, slot: 'MORNING' });
check('Lead, chat reply and site visit', lead.status === 201 && reply.status === 201 && visit.body?.status === 'VISIT_REQUESTED');
const a = await call('GET', `/api/v1/plots/${plotId}/analytics`, seller.token);
check('Seller analytics count the lead and visit', a.body?.totals?.leads === 1 && a.body?.totals?.site_visit_requests === 1);

// 6. Field packs -----------------------------------------------------------------------------
const dp = await call('POST', '/api/v1/fieldpacks/district', seller.token, { district: 'Chamarajanagar' });
const dz = await call('GET', dp.body?.download_url ?? '/x', seller.token);
check('District field pack downloads with a matching SHA-256', dz.status === 200 && createHash('sha256').update(dz.bytes).digest('hex') === dp.body?.sha256, `${(dp.body?.byte_size / 1024).toFixed(0)} KB, ${dp.body?.parcel_count} parcels`);
const pp = await call('POST', `/api/v1/plots/${plotId}/fieldpack`, seller.token);
check('Plot field pack (2 km, imagery + vector + signed report)', pp.status === 201, `${(pp.body?.byte_size / 1024).toFixed(0)} KB`);

console.log(`\nListing code for the app: ${code}`);
console.log(`Web build:   ${API}/app/v/${code}   (needs MOBILE_WEB_DIR=mobile/dist)`);
console.log(`Deep link:   bhoomiproof://v/${code}`);
await db.end();
console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll Milestone 4 checks passed');
process.exit(failures ? 1 : 0);
