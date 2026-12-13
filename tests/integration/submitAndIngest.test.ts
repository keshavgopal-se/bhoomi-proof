import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, drain, getStatus, localPoint, localPolygon, login, rect, resetState, submit, type TestContext } from '../helpers.js';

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

async function pinBody(dx: number, dy: number, extra: Record<string, unknown> = {}) {
  return { capture_mode: 'SINGLE_POINT', pin_point: await localPoint(ctx, dx, dy), ...extra };
}
async function walkBody(vertices: [number, number][], extra: Record<string, unknown> = {}) {
  return { capture_mode: 'PERIMETER_WALK', walked_geojson: await localPolygon(ctx, vertices), ...extra };
}

describe('POST /api/v1/plots/submit - State Geo-Fence', () => {
  it.each([
    ['Chennai, Tamil Nadu', 13.0827, 80.2707],
    ['Coimbatore, Tamil Nadu', 11.0168, 76.9558],
    ['Krishnagiri farm, Tamil Nadu', 12.4, 78.1],
    ['Hyderabad, Telangana', 17.385, 78.4867],
    ['Panaji, Goa', 15.4909, 73.8278],
    ['Kasaragod, Kerala', 12.4996, 74.9869],
  ])('rejects a pin in %s with 422 STATE_NOT_SUPPORTED + bilingual banner', async (_name, lat, lng) => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, { capture_mode: 'SINGLE_POINT', pin_point: { lat, lng } });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('STATE_NOT_SUPPORTED');
    expect(res.body.capabilities).toMatchObject({ isro_vedas_enabled: true, paid_listing_pass_enabled: false, revenue_records_enabled: false });
    expect(res.body.banner_en).toMatch(/live only for Karnataka/);
    expect(res.body.banner_kn).toMatch(/ಕರ್ನಾಟಕಕ್ಕೆ ಮಾತ್ರ/);
    const count = await ctx.db.query('SELECT count(*)::int AS n FROM plot_verifications');
    expect(count.rows[0].n).toBe(0);
  });

  it('still measures GPS area for an out-of-state perimeter walk', async () => {
    const owner = await login(ctx);
    // ~100m x 100m square near Coimbatore
    const d = 0.0009;
    const ring = [[76.9558, 11.0168], [76.9558 + d, 11.0168], [76.9558 + d, 11.0168 + d], [76.9558, 11.0168 + d], [76.9558, 11.0168]];
    const res = await submit(ctx, owner.auth, { capture_mode: 'PERIMETER_WALK', walked_geojson: { type: 'Polygon', coordinates: [ring] } });
    expect(res.status).toBe(422);
    expect(res.body.gps_measurement.area_sqm).toBeGreaterThan(9000);
    expect(res.body.gps_measurement.area_sqm).toBeLessThan(11000);
    expect(res.body.gps_measurement.area_guntas).toBeGreaterThan(80);
  });

  it.each([
    ['Kollegal', 12.154, 77.105],
    ['Bengaluru', 12.9716, 77.5946],
    ['Mysuru', 12.2958, 76.6394],
    ['Hubballi', 15.3647, 75.124],
    ['Belagavi', 15.8497, 74.4977],
    ['Bidar', 17.9104, 77.5199],
    ['Mangaluru', 12.9141, 74.856],
  ])('GET /geo/capabilities treats %s as Karnataka', async (_name, lat, lng) => {
    const res = await ctx.http.get(`/api/v1/geo/capabilities?lat=${lat}&lng=${lng}`);
    expect(res.status).toBe(200);
    expect(res.body.state_code).toBe('KA');
    expect(res.body.capabilities.paid_listing_pass_enabled).toBe(true);
  });

  it('GET /geo/capabilities returns the outside-KA matrix for Chennai', async () => {
    const res = await ctx.http.get('/api/v1/geo/capabilities?lat=13.0827&lng=80.2707');
    expect(res.body).toMatchObject({ state_code: 'OUTSIDE_KA', capabilities: { paid_listing_pass_enabled: false } });
  });
});

describe('Single-Point Pin on Kollegal Survey 483/2', () => {
  it('locks a centre pin as LOCKED_SINGLE_POINT and resolves the admin hierarchy', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await pinBody(50, 40));
    expect(res.status).toBe(202);
    expect(res.headers.location).toBe(`/api/v1/plots/${res.body.plot_id}/status`);
    expect(res.body.boundary.lock_status).toBe('LOCKED_SINGLE_POINT');
    expect(res.body.boundary.disclosure).toBe(
      'Cadastral Survey & Records Verified (Single-Point Pin Lock — Physical Fence Walk Not Performed)',
    );
    expect(res.body.location).toMatchObject({
      district: 'Chamarajanagar', district_kn: 'ಚಾಮರಾಜನಗರ', taluk: 'Kollegal', taluk_kn: 'ಕೊಳ್ಳೇಗಾಲ',
      hobli: 'Kasaba', village: 'Kollegal', survey: '483/2',
    });
    expect(res.body.overall_sync_status).toBe('IN_PROGRESS');
    expect(Object.values(res.body.sources).map((s: any) => s.status)).toEqual(['QUEUED', 'QUEUED', 'QUEUED', 'QUEUED']);
    const jobs = await ctx.db.query('SELECT source_name, status, max_attempts FROM ingestion_jobs WHERE plot_id = $1 ORDER BY source_name', [res.body.plot_id]);
    expect(jobs.rows.map((j) => j.source_name)).toEqual(['BHOOMI', 'DISHAANK', 'ISRO_VEDAS', 'KAVERI']);
    expect(jobs.rows.every((j) => j.status === 'PENDING' && j.max_attempts === 52)).toBe(true);
  });

  it('EDGE_AMBIGUOUS_PIN for a pin 2m from the 483/2 edge, listing the neighbour it could flip to', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await pinBody(98, 40));
    expect(res.status).toBe(202);
    expect(res.body.boundary.lock_status).toBe('EDGE_AMBIGUOUS_PIN');
    expect(res.body.boundary.label).toBe('Pin Too Close to Boundary Edge — Move 10m Inward');
    expect(res.body.boundary.pass_eligible_lock).toBe(false);
    expect(res.body.boundary.overlapping_survey_numbers).toEqual(['484']);
  });

  it('EDGE_AMBIGUOUS_PIN when the seller claims 483/2 but stands 2m over the line in 484', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await pinBody(102, 40, { survey_no: '483/2' }));
    expect(res.body.location.survey).toBe('483/2');
    expect(res.body.boundary.lock_status).toBe('EDGE_AMBIGUOUS_PIN');
  });

  it('runs all four govt checks to COMPLETE, seals snapshot v1 and pushes a notification', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await pinBody(50, 40, { dpdp_consent: true }));
    const outcomes = await drain(ctx);
    expect(outcomes.map((o) => o.outcome)).toEqual(['SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED']);

    const s = await getStatus(ctx, owner.auth, res.body.plot_id);
    expect(s.overall_sync_status).toBe('COMPLETE');
    expect(Object.values(s.sources).map((x: any) => x.status)).toEqual(['VERIFIED', 'VERIFIED', 'VERIFIED', 'VERIFIED']);
    expect(s.boundary.lock_status).toBe('LOCKED_SINGLE_POINT');
    expect(s.flags).toMatchObject({
      rtc_match_flag: 'MATCHED',
      land_classification: 'AGRICULTURAL',
      ptcl_grant_flag: 'CLEAR',
      road_access_flag: 'DIRECT_ROAD_ACCESS',
      eco_buffer_flag: 'CLEAR',
      ec_status: 'CLEAR_HISTORY',
    });
    expect(s.flags.distance_to_road_m).toBeLessThanOrEqual(3);
    expect(s.flags.soil_moisture_score).toBeGreaterThanOrEqual(0);
    expect(s.boundary.area_variance_pct).toBeLessThan(1); // 8000 m² polygon vs RTC 1-39 (7992.5 m²)
    expect(s.snapshot_version).toBe(1);
    expect(s.snapshot_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(s.verified_at_ist).toBe('13-Dec-2026 15:30 IST');
    expect(s.disclaimer).toContain('Data-Verified Record Snapshot as of 13-Dec-2026 15:30 IST');
    expect(s.dpdp_consent_at).not.toBeNull();

    const history = await ctx.http.get(`/api/v1/plots/${res.body.plot_id}/snapshots`).set('Authorization', owner.auth);
    expect(history.body.snapshots).toHaveLength(1);
    expect(history.body.snapshots[0]).toMatchObject({ snapshot_version: 1, snapshot_sha256: s.snapshot_sha256 });
    // Public summary never carries owner names or survey numbers.
    const pub = JSON.stringify(history.body.snapshots[0].public_summary_json);
    expect(pub).not.toContain('Manjunatha');
    expect(pub).not.toContain('ಮಂಜುನಾಥ');
    expect(pub).not.toContain('483');

    expect(ctx.notifier.sent).toHaveLength(1);
    expect(ctx.notifier.sent[0]).toMatchObject({ kind: 'SYNC_COMPLETE', userId: owner.userId, plotId: res.body.plot_id });
  });

  it('returns Kannada labels with ?lang=kn and for a kn-IN device', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await pinBody(50, 40));
    await drain(ctx);
    const s = await getStatus(ctx, owner.auth, res.body.plot_id, 'kn');
    expect(s.lang).toBe('kn');
    expect(s.boundary.label).toBe('ದಿಶಾಂಕ್ ಸರ್ವೇ ದಾಖಲೆ ಪರಿಶೀಲಿಸಲಾಗಿದೆ (ಒಂದು ಬಿಂದುವಿನ ಜಿಪಿಎಸ್ ಲಾಕ್)');
    expect(s.disclaimer).toMatch(/^13-Dec-2026 15:30 IST ರಂದು/);
    const viaHeader = await ctx.http.get(`/api/v1/plots/${res.body.plot_id}/status`).set('Authorization', owner.auth).set('Accept-Language', 'kn-IN');
    expect(viaHeader.body.lang).toBe('kn');
  });
});

describe('Perimeter Walk', () => {
  it('clean walk on 483/2 -> LOCKED_ALIGNED and COMPLETE', async () => {
    const owner = await login(ctx);
    // Walk with ±2-3m of GPS wobble around the true corners.
    const res = await submit(ctx, owner.auth, await walkBody([[-2, 1], [50, -2], [102, 2], [99, 81], [48, 78], [1, 82]], { survey_no: '483/2' }));
    expect(res.status).toBe(202);
    expect(res.body.boundary.lock_status).toBe('LOCKED_ALIGNED');
    expect(res.body.boundary.overlapping_survey_numbers).toEqual([]);
    expect(res.body.capture_label).toBe('Full Perimeter Walk');
    await drain(ctx);
    const s = await getStatus(ctx, owner.auth, res.body.plot_id);
    expect(s.overall_sync_status).toBe('COMPLETE');
    expect(s.boundary.lock_status).toBe('LOCKED_ALIGNED');
    expect(s.boundary.overlap_ratio).toBe(1);
    expect(s.flags.rtc_match_flag).toBe('MATCHED');
  });

  it('resolves the survey from the walk alone when survey_no is omitted', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await walkBody(rect(1, 1, 99, 79)));
    expect(res.body.location.survey).toBe('483/2');
  });

  it('walk spilling >10% into neighbour 484 -> BLOCKED_ENCROACHMENT naming 484', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await walkBody(rect(0, 0, 125, 80), { survey_no: '483/2' }));
    expect(res.body.boundary.lock_status).toBe('BLOCKED_ENCROACHMENT');
    expect(res.body.boundary.label).toBe('Warning: Walked GPS Crosses Neighbor Survey');
    expect(res.body.boundary.encroachment_pct).toBeGreaterThan(10);
    expect(res.body.boundary.overlapping_survey_numbers).toEqual(['484']);
    expect(res.body.boundary.pass_eligible_lock).toBe(false);
    // Govt checks still run, but cannot unblock the lock.
    await drain(ctx);
    const s = await getStatus(ctx, owner.auth, res.body.plot_id);
    expect(s.overall_sync_status).toBe('COMPLETE');
    expect(s.boundary.lock_status).toBe('BLOCKED_ENCROACHMENT');
  });

  it('un-phodied joint survey 512 (Hissa 2) -> PARTIAL_UNPHODIED_HISSA once Bhoomi lists joint hissas', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await walkBody(rect(301, 1, 419, 119), { survey_no: '512', hissa_no: '2' }));
    expect(res.status).toBe(202);
    expect(res.body.location.survey).toBe('512/2');
    expect(res.body.boundary.lock_status).toBe('LOCKED_ALIGNED'); // preliminary, before RTC arrives
    await drain(ctx);
    const s = await getStatus(ctx, owner.auth, res.body.plot_id);
    expect(s.boundary.lock_status).toBe('PARTIAL_UNPHODIED_HISSA');
    expect(s.boundary.label).toBe('Parent Survey Verified — Hissa Phodi Pending');
    expect(s.boundary.disclosure).toBe('Parent Survey Verified — Internal Hissa Split Un-Phodied (11E Sketch / Phodi Pending)');
    expect(s.boundary.pass_eligible_lock).toBe(true);
    // Compared against the parent survey's total RTC extent (3-22), not the 1-07 share.
    expect(s.flags.rtc_match_flag).toBe('MATCHED');
    expect(s.flags.road_access_flag).toBe('LANDLOCKED_EASEMENT_CHECK');
    expect(s.flags.distance_to_road_m).toBeCloseTo(50, 0);
  });

  it('un-phodied single-point pin on survey 512 -> PARTIAL_UNPHODIED_HISSA', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await pinBody(360, 60, { survey_no: '512' }));
    await drain(ctx);
    expect((await getStatus(ctx, owner.auth, res.body.plot_id)).boundary.lock_status).toBe('PARTIAL_UNPHODIED_HISSA');
  });

  it('a phodied hissa (483/2 has its own 11E polygon) is NOT flagged un-phodied', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await pinBody(50, 40, { survey_no: '483', hissa_no: '2' }));
    await drain(ctx);
    expect((await getStatus(ctx, owner.auth, res.body.plot_id)).boundary.lock_status).toBe('LOCKED_SINGLE_POINT');
  });
});

describe('Red-flag rules from the mock govt records', () => {
  it('Survey 601: Darkhast / PTCL grant -> HIGH_RISK_GRANT, landlocked 58m from the road', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await pinBody(-50, -105));
    expect(res.body.location.survey).toBe('601');
    await drain(ctx);
    const s = await getStatus(ctx, owner.auth, res.body.plot_id);
    expect(s.flags.ptcl_grant_flag).toBe('HIGH_RISK_GRANT');
    expect(s.flags.road_access_flag).toBe('LANDLOCKED_EASEMENT_CHECK');
    expect(s.flags.distance_to_road_m).toBeCloseTo(58, 0);
  });

  it('Survey 602: bank loan + O.S. stay -> ACTIVE_LIEN_OR_STAY, EC encumbrance, lake buffer warning', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await pinBody(50, -105));
    await drain(ctx);
    const s = await getStatus(ctx, owner.auth, res.body.plot_id);
    expect(s.flags).toMatchObject({ ptcl_grant_flag: 'ACTIVE_LIEN_OR_STAY', ec_status: 'ENCUMBRANCE_NOTED', eco_buffer_flag: 'BUFFER_PROXIMITY_WARNING' });
    const raw = await ctx.db.query('SELECT raw_bhoomi_snapshot, kgis_audit FROM plot_verifications WHERE plot_id = $1', [res.body.plot_id]);
    expect(raw.rows[0].raw_bhoomi_snapshot.ptcl.matches.map((m: any) => m.ruleId).sort()).toEqual(['BANK_LOAN', 'ORIGINAL_SUIT', 'STAY_ORDER']);
    expect(raw.rows[0].kgis_audit.eco_buffer_hits[0]).toMatchObject({ feature_type: 'LAKE', buffer_m: 30 });
  });

  it('Survey 485: RTC extent ~15% off -> AREA_VARIANCE_NOTED warning with both areas, pass still allowed', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await pinBody(110, 120, { dpdp_consent: true }));
    await drain(ctx);
    const s = await getStatus(ctx, owner.auth, res.body.plot_id);
    expect(s.flags.rtc_match_flag).toBe('AREA_VARIANCE_NOTED');
    expect(s.area_check).toMatchObject({
      flag: 'AREA_VARIANCE_NOTED', rtc_extent_acre_gunta: '5-00', warn_above_pct: 5, block_above_pct: 20,
    });
    expect(s.area_check.dishaank_area_sqm).toBeCloseTo(17600, -1);
    expect(s.area_check.rtc_area_sqm).toBeCloseTo(20234.28, 1);
    expect(s.area_check.variance_pct).toBeGreaterThan(5);
    expect(s.area_check.variance_pct).toBeLessThan(20);
    expect(s.area_check.label).toMatch(/^Area Variance Noted: RTC 5-00 \(A-G\) = 20234 m² vs Dishaank map 174 guntas = 17600 m²/);
    expect(s.pass_eligibility).toEqual({ eligible: true, blocking_reasons: [] });
    expect((await getStatus(ctx, owner.auth, res.body.plot_id, 'kn')).area_check.label).toMatch(/^ವಿಸ್ತೀರ್ಣ ವ್ಯತ್ಯಾಸ ಗಮನಿಸಲಾಗಿದೆ/);
  });

  it('Survey 486: RTC extent ~21% off -> MISMATCH, pass blocked', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await pinBody(260, 40, { dpdp_consent: true }));
    expect(res.body.location.survey).toBe('486');
    await drain(ctx);
    const s = await getStatus(ctx, owner.auth, res.body.plot_id);
    expect(s.flags.rtc_match_flag).toBe('MISMATCH');
    expect(s.area_check.variance_pct).toBeGreaterThan(20);
    expect(s.area_check.label).toMatch(/Pass Blocked$/);
    expect(s.boundary.lock_status).toBe('LOCKED_SINGLE_POINT'); // the lock itself is unaffected
    expect(s.pass_eligibility).toEqual({ eligible: false, blocking_reasons: ['AREA_VARIANCE_ABOVE_20_PCT'] });
  });

  it('pass eligibility lists every gate that is not met yet', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await pinBody(98, 40));
    expect(res.body.pass_eligibility.blocking_reasons).toEqual(['BOUNDARY_EDGE_AMBIGUOUS_PIN', 'SYNC_NOT_COMPLETE', 'DPDP_CONSENT_MISSING']);
  });
});

describe('submit guards', () => {
  it('is idempotent on client_capture_uuid (offline outbox replay)', async () => {
    const owner = await login(ctx);
    const body = { client_capture_uuid: randomUUID(), ...(await pinBody(50, 40)) };
    const first = await ctx.http.post('/api/v1/plots/submit').set('Authorization', owner.auth).send(body);
    const second = await ctx.http.post('/api/v1/plots/submit').set('Authorization', owner.auth).send(body);
    expect(first.status).toBe(202);
    expect(second.status).toBe(200);
    expect(second.body.plot_id).toBe(first.body.plot_id);
    expect(second.body.idempotent_replay).toBe(true);
    const jobs = await ctx.db.query('SELECT count(*)::int AS n FROM ingestion_jobs');
    expect(jobs.rows[0].n).toBe(4);
  });

  it('rejects reuse of another account\'s capture uuid', async () => {
    const a = await login(ctx);
    const b = await login(ctx);
    const body = { client_capture_uuid: randomUUID(), ...(await pinBody(50, 40)) };
    await ctx.http.post('/api/v1/plots/submit').set('Authorization', a.auth).send(body);
    const res = await ctx.http.post('/api/v1/plots/submit').set('Authorization', b.auth).send(body);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('CAPTURE_UUID_CONFLICT');
  });

  it('requires authentication and a seller role', async () => {
    expect((await ctx.http.post('/api/v1/plots/submit').send({})).status).toBe(401);
    expect((await ctx.http.post('/api/v1/plots/submit').set('Authorization', 'Bearer not-a-jwt').send({})).status).toBe(401);
    const buyer = await login(ctx, 'BUYER');
    expect((await submit(ctx, buyer.auth, await pinBody(50, 40))).status).toBe(403);
  });

  it('validates the payload', async () => {
    const owner = await login(ctx);
    const noPin = await submit(ctx, owner.auth, { capture_mode: 'SINGLE_POINT' });
    expect(noPin.status).toBe(400);
    expect(noPin.body.error).toBe('VALIDATION_ERROR');
    const badLat = await submit(ctx, owner.auth, { capture_mode: 'SINGLE_POINT', pin_point: { lat: 120, lng: 77 } });
    expect(badLat.status).toBe(400);
    const injection = await submit(ctx, owner.auth, await pinBody(50, 40, { survey_no: "483'; DROP TABLE users;--" }));
    expect(injection.status).toBe(400);
    const extra = await submit(ctx, owner.auth, await pinBody(50, 40, { boundary_lock_status: 'LOCKED_ALIGNED' }));
    expect(extra.status).toBe(400);
  });

  it('rejects a self-intersecting (bow-tie) walk', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await walkBody([[0, 0], [100, 80], [100, 0], [0, 80]]));
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('INVALID_GEOMETRY');
  });

  it('asks for the hissa when a survey is split into 11E polygons', async () => {
    const owner = await login(ctx);
    const res = await submit(ctx, owner.auth, await pinBody(50, 40, { survey_no: '483' }));
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ error: 'HISSA_REQUIRED', available_hissa_numbers: ['1', '2'] });
  });

  it('PARCEL_NOT_FOUND for an unknown survey or a pin in an unmapped area', async () => {
    const owner = await login(ctx);
    expect((await submit(ctx, owner.auth, await pinBody(50, 40, { survey_no: '999' }))).body.error).toBe('PARCEL_NOT_FOUND');
    expect((await submit(ctx, owner.auth, await pinBody(-400, 400))).body.error).toBe('PARCEL_NOT_FOUND');
  });

  it('hides other owners\' plots (404, not 403)', async () => {
    const a = await login(ctx);
    const b = await login(ctx);
    const res = await submit(ctx, a.auth, await pinBody(50, 40));
    const peek = await ctx.http.get(`/api/v1/plots/${res.body.plot_id}/status`).set('Authorization', b.auth);
    expect(peek.status).toBe(404);
    const admin = await login(ctx, 'ADMIN');
    expect((await ctx.http.get(`/api/v1/plots/${res.body.plot_id}/status`).set('Authorization', admin.auth)).status).toBe(200);
    expect((await ctx.http.get('/api/v1/plots/not-a-uuid/status').set('Authorization', a.auth)).status).toBe(404);
  });

  it('rate-limits submissions per user', async () => {
    const limited = await createTestContext({ submitRateLimitPerMinute: 2 });
    try {
      const owner = await login(limited);
      const body = await pinBody(50, 40);
      expect((await submit(limited, owner.auth, body)).status).toBe(202);
      expect((await submit(limited, owner.auth, body)).status).toBe(202);
      expect((await submit(limited, owner.auth, body)).status).toBe(429);
    } finally {
      await limited.close();
    }
  });
});
