import { randomUUID } from 'node:crypto';
import { createCanvas } from '@napi-rs/canvas';
import { unzipSync, strFromU8 } from 'fflate';
import { PMTiles, type Source } from 'pmtiles';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { loadConfig } from '../../src/config.js';
import { readGps, readTags, withExif } from '../../src/media/exif.js';
import { ensureDevDocSigner, rogueSignerP12, signedPdf, unsignedPdf } from '../../src/officialDocs/devSigner.js';
import { ecFixture, mutationRegisterFixture, rtcFixture } from '../../src/officialDocs/fixtures.js';
import { verifyVerificationJwt } from '../../src/tokens/verificationJwt.js';
import {
  buyPass,
  completedPlot,
  createTestContext,
  drain,
  getStatus,
  localPoint,
  localPolygon,
  login,
  rect,
  resetState,
  submit,
  type TestContext,
} from '../helpers.js';

let ctx: TestContext;
let p12: Buffer;
beforeAll(async () => {
  ctx = await createTestContext({ devDynamicPlotFallback: true });
  p12 = ensureDevDocSigner(ctx.config.devKeyDir).p12;
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await resetState(ctx);
});

const otpSent = () => (ctx.services.auth.otp as unknown as { sent: { phone: string; code: string }[] }).sent;

// --------------------------------------------------------------------------------------------
describe('Phone OTP sign-in (mock adapter, test code 123456)', () => {
  it('a failed SMS send returns 502, voids the code and never shows a test hint for a real gateway', async () => {
    const auth = ctx.services.auth as unknown as { otp: unknown };
    const mock = auth.otp;
    auth.otp = { name: 'msg91', issueCode: () => '111222', send: async () => { throw new Error('MSG91 401: Invalid authkey'); } };
    try {
      const r = await ctx.http.post('/api/v1/auth/otp/request').send({ phone: '9000011111' });
      expect(r.status).toBe(502);
      expect(r.body.error).toBe('SMS_SEND_FAILED');
      expect(JSON.stringify(r.body)).not.toContain('authkey');
      const v = await ctx.http.post('/api/v1/auth/otp/verify').send({ phone: '9000011111', code: '111222', role: 'OWNER', full_name: 'X Y' });
      expect(v.status).toBeGreaterThanOrEqual(400);
      auth.otp = { name: 'msg91', issueCode: () => '333444', send: async () => {} };
      const ok = await ctx.http.post('/api/v1/auth/otp/request').send({ phone: '9000011112' });
      expect(ok.status).toBe(200);
      expect(ok.body.test_code_hint).toBeUndefined();
    } finally {
      auth.otp = mock;
    }
  });

  it('signs up a new seller: request, profile step, verify, then /me', async () => {
    const req = await ctx.http.post('/api/v1/auth/otp/request').send({ phone: '98450 12345' });
    expect(req.status).toBe(200);
    expect(req.body).toMatchObject({ phone_masked: '+91 ••••• 12345', test_mode: true, expires_in_s: 300 });
    expect(otpSent().at(-1)).toEqual({ phone: '+919845012345', code: '123456' });

    const noRole = await ctx.http.post('/api/v1/auth/otp/verify').send({ phone: '+919845012345', code: '123456' });
    expect(noRole.status).toBe(409);
    expect(noRole.body.error).toBe('PROFILE_REQUIRED');

    const ok = await ctx.http.post('/api/v1/auth/otp/verify').send({ phone: '9845012345', code: '123456', role: 'OWNER', full_name: 'Manjunath S', preferred_lang: 'kn' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ new_user: true, user: { role: 'OWNER', full_name: 'Manjunath S', preferred_lang: 'kn' } });
    const me = await ctx.http.get('/api/v1/me').set('Authorization', `Bearer ${ok.body.token}`);
    expect(me.body).toMatchObject({ role: 'OWNER', full_name: 'Manjunath S', phone_masked: '+91 ••••• 12345' });
    expect(JSON.stringify(me.body)).not.toContain('9845012345');

    // A code is single use.
    const again = await ctx.http.post('/api/v1/auth/otp/verify').send({ phone: '9845012345', code: '123456' });
    expect(again.body.error).toBe('OTP_NOT_REQUESTED');
  });

  it('logs an existing user back in without asking for the role again', async () => {
    await ctx.http.post('/api/v1/auth/otp/request').send({ phone: '9845000001' });
    await ctx.http.post('/api/v1/auth/otp/verify').send({ phone: '9845000001', code: '123456', role: 'BUYER', full_name: 'Asha' });
    await ctx.http.post('/api/v1/auth/otp/request').send({ phone: '+91 98450 00001' });
    const r = await ctx.http.post('/api/v1/auth/otp/verify').send({ phone: '9845000001', code: '123456' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ new_user: false, user: { role: 'BUYER' } });
  });

  it('counts wrong codes and locks the code after 5', async () => {
    await ctx.http.post('/api/v1/auth/otp/request').send({ phone: '9845000002' });
    const bad = await ctx.http.post('/api/v1/auth/otp/verify').send({ phone: '9845000002', code: '000000', role: 'OWNER' });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ error: 'OTP_INVALID', attempts_left: 4 });
    for (let i = 0; i < 4; i++) await ctx.http.post('/api/v1/auth/otp/verify').send({ phone: '9845000002', code: '000000', role: 'OWNER' });
    const locked = await ctx.http.post('/api/v1/auth/otp/verify').send({ phone: '9845000002', code: '123456', role: 'OWNER' });
    expect(locked.status).toBe(429);
    expect(locked.body.error).toBe('OTP_LOCKED');
  });

  it('expires codes, rejects non-Indian numbers and limits resends', async () => {
    await ctx.http.post('/api/v1/auth/otp/request').send({ phone: '9845000003' });
    ctx.clock.advanceSeconds(301);
    const exp = await ctx.http.post('/api/v1/auth/otp/verify').send({ phone: '9845000003', code: '123456', role: 'OWNER' });
    expect(exp.body.error).toBe('OTP_EXPIRED');
    expect((await ctx.http.post('/api/v1/auth/otp/request').send({ phone: '+14155550100' })).body.error).toBe('INVALID_PHONE');
    expect((await ctx.http.post('/api/v1/auth/otp/request').send({ phone: '5845000003' })).body.error).toBe('INVALID_PHONE');
    for (let i = 0; i < 2; i++) expect((await ctx.http.post('/api/v1/auth/otp/request').send({ phone: '9845000003' })).status).toBe(200);
    expect((await ctx.http.post('/api/v1/auth/otp/request').send({ phone: '9845000003' })).status).toBe(429);
  });

  it('cannot self-register as ADMIN and the mock provider is refused in production', async () => {
    await ctx.http.post('/api/v1/auth/otp/request').send({ phone: '9845000004' });
    const r = await ctx.http.post('/api/v1/auth/otp/verify').send({ phone: '9845000004', code: '123456', role: 'ADMIN' });
    expect(r.status).toBe(400);
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(() => loadConfig({ authJwtSecret: 'x'.repeat(40), razorpayMode: 'live', razorpayKeyId: 'k', razorpayKeySecret: 's', verificationJwtPrivateKeyPem: 'pem' })).toThrow(/SMS OTP provider/);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });
});

// --------------------------------------------------------------------------------------------
/** A square walk of `side` metres around a WGS84 point (rough metres-to-degrees at that latitude). */
function squareAround(lat: number, lng: number, side = 40) {
  const dLat = side / 2 / 111320;
  const dLng = side / 2 / (111320 * Math.cos((lat * Math.PI) / 180));
  const ring = [[lng - dLng, lat - dLat], [lng + dLng, lat - dLat], [lng + dLng, lat + dLat], [lng - dLng, lat + dLat], [lng - dLng, lat - dLat]];
  return { type: 'Polygon', coordinates: [ring] };
}

describe('DEV_DYNAMIC_PLOT_FALLBACK', () => {
  it('wraps a mock Dishaank parcel around a real Bengaluru walk and runs the full check', async () => {
    const owner = await login(ctx);
    await ctx.http.patch('/api/v1/me').set('Authorization', owner.auth).send({ full_name: 'Keerthi Rao' });
    const res = await submit(ctx, owner.auth, { capture_mode: 'PERIMETER_WALK', walked_geojson: squareAround(12.9352, 77.6245), dpdp_consent: true });
    expect(res.status).toBe(202);
    expect(res.body.location).toMatchObject({ district: 'Bengaluru Urban', village: 'Bengaluru Field Test', survey: '901' });
    expect(res.body.boundary.lock_status).toBe('LOCKED_ALIGNED');
    await drain(ctx);
    const st = await getStatus(ctx, owner.auth, res.body.plot_id);
    expect(st.overall_sync_status).toBe('COMPLETE');
    expect(st.area_check.flag).toBe('MATCHED');
    expect(st.pass_eligibility.eligible).toBe(true);
    const plot = (await ctx.db.query(`SELECT raw_bhoomi_snapshot FROM plot_verifications WHERE plot_id = $1`, [res.body.plot_id])).rows[0];
    expect(plot.raw_bhoomi_snapshot.rtc).toMatchObject({ source: 'MOCK_DEV_FIELD_TEST', khatedars: [{ name_en: 'Keerthi Rao' }] });

    // A second walk nearby gets the next survey number; a pin gets a 60 m square and a single-point lock.
    const pin = await submit(ctx, owner.auth, { capture_mode: 'SINGLE_POINT', pin_point: { lat: 12.9452, lng: 77.6345, accuracy_m: 4 }, survey_no: '57/3' });
    expect(pin.status).toBe(202);
    expect(pin.body.location.survey).toBe('57/3');
    expect(pin.body.boundary.lock_status).toBe('LOCKED_SINGLE_POINT');
  });

  it('keeps the seeded Kollegal test polygons deterministic', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, { capture_mode: 'PERIMETER_WALK', walked_geojson: await localPolygon(ctx, rect(1, 1, 99, 79)), survey_no: '483/2' });
    expect(res.body.location).toMatchObject({ village: 'Kollegal', survey: '483/2' });
    const spill = await submit(ctx, owner.auth, { capture_mode: 'PERIMETER_WALK', walked_geojson: await localPolygon(ctx, rect(1, 1, 99, 140)), survey_no: '483/2' });
    expect(spill.body.boundary.lock_status).toBe('BLOCKED_ENCROACHMENT');
    const n = await ctx.db.query(`SELECT COUNT(*)::int AS n FROM cadastral_parcels WHERE is_dev_dynamic`);
    expect(n.rows[0].n).toBe(0);
  });

  it('is off unless the flag is set, and never moves the Karnataka geo-fence', async () => {
    const off = await createTestContext({ devDynamicPlotFallback: false });
    try {
      const owner = await login(off);
      const r = await submit(off, owner.auth, { capture_mode: 'PERIMETER_WALK', walked_geojson: squareAround(12.9352, 77.6245) });
      expect(r.status).toBe(422);
      expect(r.body.error).toBe('PARCEL_NOT_FOUND');
    } finally {
      await off.close();
    }
    const owner = await login(ctx);
    const chennai = await submit(ctx, owner.auth, { capture_mode: 'PERIMETER_WALK', walked_geojson: squareAround(13.0827, 80.2707) });
    expect(chennai.status).toBe(422);
    expect(chennai.body.error).toBe('STATE_NOT_SUPPORTED');
  });
});

// --------------------------------------------------------------------------------------------
describe('Path A: POST /api/v1/plots/{plot_id}/upload-official-docs', () => {
  const now = () => ctx.clock.now();
  const pdf = (f: { title: string; lines: string[] }) => signedPdf(f.title, f.lines, p12);
  const upload = (auth: string, plotId: string, files: Record<string, Buffer>) => {
    let r = ctx.http.post(`/api/v1/plots/${plotId}/upload-official-docs`).set('Authorization', auth);
    for (const [field, data] of Object.entries(files)) r = r.attach(field, data, `${field}.pdf`);
    return r;
  };

  it('accepts signed i-RTC + i-MR + 30-year EC, re-runs the checks from them and labels the source', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const r = await upload(owner.auth, plotId, {
      rtc: await pdf(rtcFixture(now(), { col9: 'P.T.C.L. granted land, not to be alienated' })),
      mutation_register: await pdf(mutationRegisterFixture(now())),
      ec: await pdf(ecFixture(now(), { years: 30, active: true })),
    });
    expect(r.status).toBe(200);
    expect(r.body.documents.map((d: { status: string }) => d.status)).toEqual(['ACCEPTED', 'ACCEPTED', 'ACCEPTED']);
    expect(r.body.documents[0].signer_name).toContain('TEST SIGNER');
    expect(r.body.documents[2]).toMatchObject({ doc_type: 'EC_FORM15', badge: '30_YR_EC' });
    expect(r.body).toMatchObject({ complete: true, ec_30_year_badge: true, records_requeued: true });

    expect((await getStatus(ctx, owner.auth, plotId)).overall_sync_status).toBe('IN_PROGRESS');
    await drain(ctx);
    const st = await getStatus(ctx, owner.auth, plotId);
    expect(st.overall_sync_status).toBe('COMPLETE');
    // Same PTCL engine and EC rules as the portal path.
    expect(st.flags.ptcl_grant_flag).toBe('HIGH_RISK_GRANT');
    expect(st.flags.ec_status).toBe('ENCUMBRANCE_NOTED');
    const row = (await ctx.db.query(`SELECT records_source, ec_years_covered::float AS y, raw_bhoomi_snapshot, raw_kaveri_ec_summary FROM plot_verifications WHERE plot_id = $1`, [plotId])).rows[0];
    expect(row).toMatchObject({ records_source: 'OFFICIAL_SIGNED_PDF', y: 30 });
    expect(row.raw_bhoomi_snapshot.rtc.source).toBe('OFFICIAL_SIGNED_PDF');
    expect(row.raw_bhoomi_snapshot.rtc.mutation_numbers).toEqual(['MR 18/2011-12', 'MR 07/2019-20']);
    expect(row.raw_kaveri_ec_summary).toMatchObject({ source: 'OFFICIAL_SIGNED_PDF', period_years: 30 });
    const list = await ctx.http.get(`/api/v1/plots/${plotId}/official-docs`).set('Authorization', owner.auth);
    expect(list.body.documents).toHaveLength(3);
  });

  it('rejects scans / Print-to-PDF, edited files, appended content and untrusted signers', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const good = await pdf(rtcFixture(now()));
    const tampered = Buffer.from(good);
    tampered[tampered.indexOf('Kollegal')] = 0x4c;
    const cases: [Buffer, string][] = [
      [await unsignedPdf(rtcFixture(now()).title, rtcFixture(now()).lines), 'NO_SIGNATURE'],
      [tampered, 'SIGNATURE_INVALID'],
      [Buffer.concat([good, Buffer.from('\n% extra page\n')]), 'MODIFIED_AFTER_SIGNING'],
      [await signedPdf(rtcFixture(now()).title, rtcFixture(now()).lines, rogueSignerP12()), 'UNTRUSTED_SIGNER'],
      [Buffer.from('not a pdf at all'), 'NOT_A_PDF'],
    ];
    for (const [data, code] of cases) {
      const r = await upload(owner.auth, plotId, { rtc: data });
      expect(r.status, code).toBe(422);
      expect(r.body.documents[0]).toMatchObject({ status: 'REJECTED', reject_code: code });
    }
    const rows = await ctx.db.query(`SELECT COUNT(*)::int AS n, COUNT(storage_key)::int AS stored FROM official_documents WHERE plot_id = $1`, [plotId]);
    expect(rows.rows[0]).toEqual({ n: 5, stored: 0 });
    expect((await getStatus(ctx, owner.auth, plotId)).overall_sync_status).toBe('COMPLETE');
  });

  it('cross-checks place, survey, RTC year and history length', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const r = await upload(owner.auth, plotId, {
      rtc: await pdf(rtcFixture(now(), { survey: '484', hissa: null })),
      mutation_register: await pdf(mutationRegisterFixture(now(), { years: 9 })),
      ec: await pdf(ecFixture(now(), { endDaysAgo: 200 })),
    });
    expect(r.body.documents.map((d: { reject_code: string }) => d.reject_code)).toEqual(['LOCATION_MISMATCH', 'HISTORY_TOO_SHORT', 'EC_OUT_OF_DATE']);
    const old = await upload(owner.auth, plotId, { rtc: await pdf(rtcFixture(now(), { year: '2024-25' })) });
    expect(old.body.documents[0].reject_code).toBe('RTC_NOT_CURRENT_YEAR');
    const swapped = await upload(owner.auth, plotId, { rtc: await pdf(ecFixture(now())) });
    expect(swapped.body.documents[0].reject_code).toBe('WRONG_DOCUMENT_TYPE');
    // A 15-year Form 16 (nil) EC is accepted without the 30-year badge.
    const ec16 = await upload(owner.auth, plotId, { ec: await pdf(ecFixture(now(), { years: 15.2, form: 16 })) });
    expect(ec16.body.documents[0]).toMatchObject({ status: 'ACCEPTED', doc_type: 'EC_FORM16', badge: null });
    expect(ec16.body).toMatchObject({ complete: false, missing: ['RTC', 'MUTATION_REGISTER'] });
  });

  it("does not reveal other sellers' plots and rejects unknown fields", async () => {
    const owner = await login(ctx);
    const other = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const r = await upload(other.auth, plotId, { rtc: await pdf(rtcFixture(now())) });
    expect(r.status).toBe(404);
    const bad = await upload(owner.auth, plotId, { aadhaar: Buffer.from('%PDF-1.4') });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('UNKNOWN_FIELD');
  });
});

// --------------------------------------------------------------------------------------------
function jpeg(): Buffer {
  const c = createCanvas(800, 600);
  const g = c.getContext('2d');
  g.fillStyle = '#5a7d3a';
  g.fillRect(0, 0, 800, 600);
  return c.toBuffer('image/jpeg', 80);
}

describe('Geo-locked site photos', () => {
  const photo = async (auth: string, plotId: string, at: { lat: number; lng: number }, extra: Record<string, string> = {}, image?: Buffer) =>
    ctx.http
      .post(`/api/v1/plots/${plotId}/media`)
      .set('Authorization', auth)
      .field('client_media_uuid', extra.client_media_uuid ?? randomUUID())
      .field('lat', String(at.lat))
      .field('lng', String(at.lng))
      .field('accuracy_m', extra.accuracy_m ?? '4')
      .field('captured_at', extra.captured_at ?? ctx.clock.now().toISOString())
      .field(Object.fromEntries(Object.entries(extra).filter(([k]) => ['heading_deg', 'heading_true_north', 'heading_accuracy', 'altitude_m'].includes(k))))
      .attach('photo', image ?? jpeg(), 'photo.jpg');

  it('tags the photo: compass direction in the watermark record, EXIF GPS/altitude/direction for the owner, none for buyers', async () => {
    const { owner, plotId } = await listedPlot();
    const at = await localPoint(ctx, 50, 40);
    const r = await photo(owner.auth, plotId, at, { heading_deg: '47.4', heading_true_north: 'true', heading_accuracy: '3', altitude_m: '612.5' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ heading_deg: 47.4, facing: 'NE', heading_true_north: true, heading_accuracy: 3, altitude_m: 612.5, exif_gps_delta_m: null });
    const own = await ctx.http.get(r.body.url).set('Authorization', owner.auth).buffer(true);
    const tags = await readTags(own.body);
    expect(tags.latitude).toBeCloseTo(at.lat, 5);
    expect(tags.longitude).toBeCloseTo(at.lng, 5);
    expect(tags.GPSAltitude).toBeCloseTo(612.5, 1);
    expect(tags.GPSImgDirection).toBeCloseTo(47.4, 1);
    expect(tags.GPSImgDirectionRef).toBe('T');
    expect(tags.ImageDescription).toContain('Sy 483/2');
    expect(tags.OffsetTimeOriginal).toBe('+05:30');
    const listed = await ctx.http.get(`/api/v1/plots/${plotId}/media`).set('Authorization', owner.auth);
    expect(listed.body.media[0]).toMatchObject({ facing: 'NE', heading_deg: 47.4 });

    const buyer = await login(ctx, 'BUYER');
    const theirs = await ctx.http.get(r.body.url).set('Authorization', buyer.auth).buffer(true);
    expect(theirs.status).toBe(200);
    expect(await readGps(theirs.body)).toBeNull();
    expect(theirs.body.length).toBeLessThan(own.body.length);
  });

  it("refuses a photo whose own EXIF GPS disagrees with the reported position (and accepts one that agrees)", async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const at = await localPoint(ctx, 50, 40);
    const tagged = (lat: number, lng: number) => withExif(jpeg(), { lat, lng, takenAt: ctx.clock.now(), description: 'camera' });
    const far = await photo(owner.auth, plotId, at, {}, tagged(at.lat + 0.01, at.lng)); // ~1.1 km away
    expect(far.status).toBe(422);
    expect(far.body.error).toBe('EXIF_GPS_MISMATCH');
    const near = await photo(owner.auth, plotId, at, {}, tagged(at.lat + 0.0001, at.lng)); // ~11 m
    expect(near.status).toBe(201);
    expect(near.body.exif_gps_delta_m).toBeGreaterThan(5);
    expect(near.body.exif_gps_delta_m).toBeLessThan(20);
  });

  it('accepts photos inside the 5 m buffer, burns in the watermark and replays idempotently', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const uuid = randomUUID();
    const r = await photo(owner.auth, plotId, await localPoint(ctx, 50, 40), { client_media_uuid: uuid });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ inside_boundary_verified: true, distance_outside_m: 0, idempotent_replay: false });
    const edge = await photo(owner.auth, plotId, await localPoint(ctx, 50, 83)); // 3 m outside the edge
    expect(edge.status).toBe(201);
    const again = await photo(owner.auth, plotId, await localPoint(ctx, 50, 40), { client_media_uuid: uuid });
    expect(again.status).toBe(200);
    expect(again.body.idempotent_replay).toBe(true);
    const img = await ctx.http.get(r.body.url).set('Authorization', owner.auth);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');
    expect(img.body.length).toBeGreaterThan(1000);
    expect(img.body.equals(jpeg())).toBe(false); // re-encoded with the watermark
  });

  it('rejects photos taken outside the plot, with poor GPS, too old, or beyond 5 per plot', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const out = await photo(owner.auth, plotId, await localPoint(ctx, 50, 120));
    expect(out.status).toBe(422);
    expect(out.body).toMatchObject({ error: 'MEDIA_OUTSIDE_BOUNDARY', buffer_m: 5 });
    expect(out.body.distance_outside_m).toBeCloseTo(40, 0);
    expect((await photo(owner.auth, plotId, await localPoint(ctx, 50, 40), { accuracy_m: '60' })).body.error).toBe('GPS_TOO_INACCURATE');
    const old = new Date(ctx.clock.now().getTime() - 40 * 86400000).toISOString();
    expect((await photo(owner.auth, plotId, await localPoint(ctx, 50, 40), { captured_at: old })).body.error).toBe('PHOTO_TOO_OLD');
    for (let i = 0; i < 5; i++) expect((await photo(owner.auth, plotId, await localPoint(ctx, 20 + i * 10, 40))).status).toBe(201);
    expect((await photo(owner.auth, plotId, await localPoint(ctx, 50, 40))).body.error).toBe('PHOTO_LIMIT');
  });
});

// --------------------------------------------------------------------------------------------
async function listedPlot() {
  const owner = await login(ctx);
  const plotId = await completedPlot(ctx, owner.auth);
  const { passId } = await buyPass(ctx, owner.auth, plotId);
  const code = (await ctx.db.query(`SELECT short_code FROM listing_passes WHERE pass_id = $1`, [passId])).rows[0].short_code as string;
  return { owner, plotId, passId, code };
}

describe('Gated listing, leads, chat, site visits and analytics', () => {
  it('gives a signed-in buyer the full report with an offline-verifiable token', async () => {
    const { code, passId } = await listedPlot();
    const buyer = await login(ctx, 'BUYER');
    expect((await ctx.http.get(`/api/v1/listings/${code}`)).status).toBe(401);
    const r = await ctx.http.get(`/api/v1/listings/${code}?src=ig_story`).set('Authorization', buyer.auth);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'ACTIVE', is_seller: false, gated: { survey: '483/2', records_source: 'MOCK_API' } });
    expect(r.body.gated.boundary.official_geom.type).toBe('Polygon');
    expect(r.body.gated.bhoomi.rtc.khatedars[0].name_en).toBe('Manjunatha bin Siddappa');
    expect(r.body.gated.snapshot_history).toHaveLength(1);
    const claims = await verifyVerificationJwt(r.body.verification_jwt, r.body.jwk, { now: ctx.clock.now(), expectedSnapshotSha256: r.body.snapshot_sha256 });
    expect(claims.short_code).toBe(code);
    const ev = await ctx.db.query(`SELECT event_type, utm_source FROM verification_events WHERE pass_id = $1`, [passId]);
    expect(ev.rows).toContainEqual({ event_type: 'APP_LISTING_VIEW', utm_source: 'ig_story' });
  });

  it('runs a lead from first message to site visit, both sides chatting', async () => {
    const { owner, code, plotId } = await listedPlot();
    const buyer = await login(ctx, 'BUYER');
    const lead = await ctx.http.post(`/api/v1/listings/${code}/leads`).set('Authorization', buyer.auth).send({ message: 'Is the road access all-weather?', source: 'ig_feed' });
    expect(lead.status).toBe(201);
    const leadId = lead.body.lead_id;
    expect((await ctx.http.post(`/api/v1/listings/${code}/leads`).set('Authorization', buyer.auth).send({})).status).toBe(200);
    expect(ctx.notifier.sent.map((m) => m.kind)).toContain('NEW_LEAD');

    const sellerInbox = await ctx.http.get('/api/v1/leads').set('Authorization', owner.auth);
    expect(sellerInbox.body.leads).toHaveLength(1);
    expect(sellerInbox.body.leads[0]).toMatchObject({ my_side: 'SELLER', unread: 1, last_message: 'Is the road access all-weather?' });

    const uuid = randomUUID();
    const reply = await ctx.http.post(`/api/v1/leads/${leadId}/messages`).set('Authorization', owner.auth).send({ body: 'Yes, tar road on the south side.', client_message_uuid: uuid });
    expect(reply.status).toBe(201);
    const replay = await ctx.http.post(`/api/v1/leads/${leadId}/messages`).set('Authorization', owner.auth).send({ body: 'Yes, tar road on the south side.', client_message_uuid: uuid });
    expect(replay.body.idempotent_replay).toBe(true);

    const thread = await ctx.http.get(`/api/v1/leads/${leadId}/messages`).set('Authorization', buyer.auth);
    expect(thread.body.messages.map((m: { body: string; mine: boolean }) => [m.mine, m.body])).toEqual([
      [true, 'Is the road access all-weather?'],
      [false, 'Yes, tar road on the south side.'],
    ]);
    const after = await ctx.http.get(`/api/v1/leads/${leadId}/messages?after=${thread.body.messages[0].message_id}`).set('Authorization', buyer.auth);
    expect(after.body.messages).toHaveLength(1);

    const stranger = await login(ctx, 'BUYER');
    expect((await ctx.http.get(`/api/v1/leads/${leadId}/messages`).set('Authorization', stranger.auth)).status).toBe(404);
    expect((await ctx.http.post(`/api/v1/leads/${leadId}/site-visit`).set('Authorization', owner.auth).send({ date: '2026-12-20', slot: 'MORNING' })).status).toBe(403);

    // Snapshot is fresh: no auto refresh.
    const visit = await ctx.http.post(`/api/v1/leads/${leadId}/site-visit`).set('Authorization', buyer.auth).send({ date: '2026-12-20', slot: 'MORNING' });
    expect(visit.body).toMatchObject({ status: 'VISIT_REQUESTED', auto_refresh: null });
    expect((await ctx.http.post(`/api/v1/leads/${leadId}/site-visit`).set('Authorization', buyer.auth).send({ date: '2026-12-01', slot: 'MORNING' })).body.error).toBe('BAD_VISIT_DATE');

    const a = await ctx.http.get(`/api/v1/plots/${plotId}/analytics`).set('Authorization', owner.auth);
    expect(a.body.totals).toMatchObject({ leads: 1, site_visit_requests: 1 });
    expect(a.body.totals.chat_messages).toBeGreaterThanOrEqual(3);
    expect(a.body.daily).toHaveLength(30);
    expect((await ctx.http.get(`/api/v1/plots/${plotId}/analytics`).set('Authorization', buyer.auth)).status).toBe(404);
  });

  it('refreshes the records automatically when a visit is requested on a snapshot older than 7 days', async () => {
    const { code, plotId } = await listedPlot();
    const buyer = await login(ctx, 'BUYER');
    const lead = await ctx.http.post(`/api/v1/listings/${code}/leads`).set('Authorization', buyer.auth).send({});
    ctx.clock.advanceSeconds(8 * 86400);
    const visit = await ctx.http.post(`/api/v1/leads/${lead.body.lead_id}/site-visit`).set('Authorization', buyer.auth).send({ date: '2026-12-23', slot: 'EVENING' });
    expect(visit.body.auto_refresh).toBe('STARTED');
    const v = await ctx.db.query(`SELECT snapshot_version, overall_sync_status FROM plot_verifications WHERE plot_id = $1`, [plotId]);
    expect(v.rows[0]).toMatchObject({ snapshot_version: 2, overall_sync_status: 'IN_PROGRESS' });
  });

  it('shows the seller a watermarked FREE_PREVIEW report until a pass is bought; mock checkout activates it', async () => {
    const owner = await login(ctx);
    const plotId = await completedPlot(ctx, owner.auth);
    const rep = await ctx.http.get(`/api/v1/plots/${plotId}/report`).set('Authorization', owner.auth);
    expect(rep.body).toMatchObject({ preview: true, pass: null });
    const order = await ctx.http.post('/api/v1/passes/order').set('Authorization', owner.auth).send({ plot_id: plotId, tier_code: 'SINGLE_45D' });
    const other = await login(ctx);
    expect((await ctx.http.post('/api/v1/dev/razorpay/mock-checkout').set('Authorization', other.auth).send({ razorpay_order_id: order.body.razorpay_order_id, outcome: 'success' })).status).toBe(404);
    const pay = await ctx.http.post('/api/v1/dev/razorpay/mock-checkout').set('Authorization', owner.auth).send({ razorpay_order_id: order.body.razorpay_order_id, outcome: 'success' });
    expect(pay.body.webhook_response.outcome).toBe('PASS_ACTIVATED');
    const after = await ctx.http.get(`/api/v1/plots/${plotId}/report`).set('Authorization', owner.auth);
    expect(after.body.preview).toBe(false);
    const mine = await ctx.http.get('/api/v1/plots').set('Authorization', owner.auth);
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(mine.body.plots[0]).toMatchObject({ plot_id: plotId, survey: '483/2', pass: { status: 'ACTIVE' } });
  });
});

// --------------------------------------------------------------------------------------------
function bufferSource(buf: Uint8Array): Source {
  return {
    getKey: () => 'mem',
    getBytes: async (offset, length) => ({ data: buf.slice(offset, offset + length).buffer }),
  };
}

describe('.fieldpack offline bundles', () => {
  it('tells the app which imagery it may stream online, with attribution (Esri never offline)', async () => {
    const r = await ctx.http.get('/api/v1/app/config');
    expect(r.body.map_layers.map((l: { id: string }) => l.id)).toEqual(['esri-world-imagery', 's2cloudless-2016']);
    expect(r.body.map_layers[0].attribution).toContain('Esri');
    expect(r.body.map_layers[1]).toMatchObject({ max_zoom: 15, tiles: [expect.stringContaining('s2cloudless_3857')] });
    const esriOffline = Object.create(ctx.services.fieldpacks, { config: { value: { ...ctx.config, fieldpackImageryProvider: 'esri-world-imagery' } } });
    expect(() => esriOffline.packImagery()).toThrow(/does not allow offline caching/);
    const nc = Object.create(ctx.services.fieldpacks, { config: { value: { ...ctx.config, fieldpackImageryProvider: 's2cloudless-2024' } } });
    expect(() => nc.packImagery()).toThrow(/does not allow offline caching/);
  });

  it('packs a 2 km plot pack: vector + imagery PMTiles, overlay with the 5 m buffer, and a signed report', async () => {
    const { owner, plotId, code } = await listedPlot();
    const r = await ctx.http.post(`/api/v1/plots/${plotId}/fieldpack`).set('Authorization', owner.auth);
    expect(r.status).toBe(201);
    expect(r.body.byte_size).toBeLessThan(12 * 1024 * 1024);
    const dl = await ctx.http.get(r.body.download_url).set('Authorization', owner.auth).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(dl.headers['x-fieldpack-sha256']).toBe(r.body.sha256);
    const files = unzipSync(new Uint8Array(dl.body));
    expect(Object.keys(files).sort()).toEqual(['cadastral_overlay.geojson', 'imagery.pmtiles', 'manifest.json', 'signed_report.json', 'tiles.pmtiles', 'verification_keys.json']);
    const manifest = JSON.parse(strFromU8(files['manifest.json']!));
    expect(manifest).toMatchObject({ format: 'bhoomiproof.fieldpack', kind: 'PLOT', vector_zooms: [12, 19], imagery_source: 'DEV_BASEMAP' });
    expect(manifest.parcel_count).toBeGreaterThanOrEqual(8);

    const overlay = JSON.parse(strFromU8(files['cadastral_overlay.geojson']!));
    expect(overlay.layers.plot.features.map((f: { properties: { role: string } }) => f.properties.role)).toEqual(['official', 'drift_buffer_5m', 'walked']);
    expect(overlay.layers.roads.features.length).toBeGreaterThan(0);

    const report = JSON.parse(strFromU8(files['signed_report.json']!));
    expect(report).toMatchObject({ preview: false, short_code: code });
    const keys = JSON.parse(strFromU8(files['verification_keys.json']!));
    const claims = await verifyVerificationJwt(report.verification_jwt, keys.keys[0], { now: ctx.clock.now() });
    expect(claims.snapshot_sha256).toBe(report.snapshot_sha256);

    // The vector tile over the plot carries the parcel polygons with survey numbers.
    const pm = new PMTiles(bufferSource(files['tiles.pmtiles']!));
    const header = await pm.getHeader();
    expect(header).toMatchObject({ minZoom: 12, maxZoom: 19, tileType: 1 });
    const c = await localPoint(ctx, 50, 40);
    const z = 17;
    const x = Math.floor(((c.lng + 180) / 360) * 2 ** z);
    const y = Math.floor(((1 - Math.log(Math.tan((c.lat * Math.PI) / 180) + 1 / Math.cos((c.lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z);
    const tile = await pm.getZxy(z, x, y);
    expect(tile).toBeTruthy();
    const vt = new VectorTile(new Pbf(new Uint8Array(tile!.data)));
    const surveys = new Set<string>();
    for (let i = 0; i < vt.layers.parcels!.length; i++) surveys.add(String(vt.layers.parcels!.feature(i).properties.survey));
    expect(surveys).toContain('483/2');
    expect(vt.layers.plot).toBeTruthy();
    const img = await new PMTiles(bufferSource(files['imagery.pmtiles']!)).getZxy(16, x >> 1, y >> 1);
    expect(Buffer.from(img!.data).subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));

    const stranger = await login(ctx);
    expect((await ctx.http.get(r.body.download_url).set('Authorization', stranger.auth)).status).toBe(404);
  });

  it('packs a district for offline parcel lookup, without other users\' dev field-test parcels', async () => {
    const a = await login(ctx);
    const b = await login(ctx);
    await submit(ctx, a.auth, { capture_mode: 'SINGLE_POINT', pin_point: { lat: 12.1600, lng: 77.1200 } }); // Kollegal Field Test parcel owned by A
    const list = await ctx.http.get('/api/v1/fieldpacks/districts').set('Authorization', b.auth);
    expect(list.body.districts).toEqual([expect.objectContaining({ district: 'Chamarajanagar', dev_field_test: false })]);
    const r = await ctx.http.post('/api/v1/fieldpacks/district').set('Authorization', b.auth).send({ district: 'Chamarajanagar' });
    expect(r.status).toBe(201);
    expect(r.body.manifest).toMatchObject({ kind: 'DISTRICT', district: 'Chamarajanagar' });
    const seeded = (await ctx.db.query(`SELECT COUNT(*)::int AS n FROM cadastral_parcels WHERE district = 'Chamarajanagar' AND NOT is_dev_dynamic`)).rows[0].n;
    expect(r.body.parcel_count).toBe(seeded);
    const forA = await ctx.http.post('/api/v1/fieldpacks/district').set('Authorization', a.auth).send({ district: 'Chamarajanagar' });
    expect(forA.body.parcel_count).toBe(seeded + 1);
    // District packs are shared reference data: any signed-in user can download.
    expect((await ctx.http.get(r.body.download_url).set('Authorization', a.auth)).status).toBe(200);
    expect((await ctx.http.post('/api/v1/fieldpacks/district').set('Authorization', b.auth).send({ district: 'Nowhere' })).status).toBe(404);
  });
});
