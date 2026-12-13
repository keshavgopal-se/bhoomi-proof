/**
 * Milestone 1 UAT helper. Run against a live API (npm run dev):
 *
 *   npm run uat                 # walk through all 6 UAT scenarios and print the results
 *   npm run uat -- fixtures     # write uat/fixtures.json + uat/*.json request bodies for curl
 *
 * Coordinates are generated from the mock Kollegal layout in PostGIS (seeds/002).
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import pg from 'pg';

const API = process.env.UAT_API_URL ?? `http://localhost:${process.env.PORT ?? 8080}`;
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });

async function pt(dx: number, dy: number) {
  const { rows } = await db.query('SELECT ST_Y(g) AS lat, ST_X(g) AS lng FROM bp_mock_local_point($1, $2) g', [dx, dy]);
  return { lat: Number(Number(rows[0].lat).toFixed(8)), lng: Number(Number(rows[0].lng).toFixed(8)) };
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

async function bodies() {
  return {
    '1_out_of_state_tamil_nadu': { capture_mode: 'SINGLE_POINT', pin_point: { lat: 11.0168, lng: 76.9558 } },
    '2a_single_point_483_2_centre': { capture_mode: 'SINGLE_POINT', pin_point: await pt(50, 40), survey_no: '483/2', dpdp_consent: true },
    '2b_single_point_483_2_edge_2m': { capture_mode: 'SINGLE_POINT', pin_point: await pt(98, 40), survey_no: '483/2' },
    '3_perimeter_walk_483_2_clean': {
      capture_mode: 'PERIMETER_WALK', survey_no: '483/2', dpdp_consent: true,
      walked_geojson: await poly([[-2, 1], [50, -2], [102, 2], [99, 81], [48, 78], [1, 82]]),
    },
    '4_perimeter_walk_spill_into_484': {
      capture_mode: 'PERIMETER_WALK', survey_no: '483/2',
      walked_geojson: await poly([[0, 0], [125, 0], [125, 80], [0, 80]]),
    },
    '5_unphodied_survey_512_hissa_2': {
      capture_mode: 'PERIMETER_WALK', survey_no: '512', hissa_no: '2',
      walked_geojson: await poly([[301, 1], [419, 1], [419, 119], [301, 119]]),
    },
    '6_outage_retry_refresh_483_2': { capture_mode: 'SINGLE_POINT', pin_point: await pt(40, 30), survey_no: '483/2', dpdp_consent: true },
  };
}

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const ok = (cond: boolean, msg: string) => {
  console.log(`   ${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!cond) process.exitCode = 1;
};

async function waitFor(token: string, plotId: string, pred: (s: any) => boolean, adminToken: string, label: string) {
  for (let i = 0; i < 30; i++) {
    const s = await call('GET', `/api/v1/plots/${plotId}/status`, token);
    if (pred(s.body)) return s.body;
    await call('POST', '/api/v1/dev/jobs/run-now', adminToken);
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timed out waiting for: ${label}`);
}

async function runAll() {
  const health = await call('GET', '/healthz').catch(() => null);
  if (!health || health.status !== 200) throw new Error(`API not reachable at ${API}. Start it with: npm run dev`);
  const b = await bodies();
  const owner = (await call('POST', '/api/v1/dev/login', undefined, { phone_e164: '+919900000001', role: 'OWNER', full_name: 'UAT Owner' })).body;
  const admin = (await call('POST', '/api/v1/dev/login', undefined, { phone_e164: '+919900000002', role: 'ADMIN', full_name: 'UAT Admin' })).body;
  await call('PUT', '/api/v1/dev/outages/BHOOMI', admin.token, { mode: 'NONE' });
  await call('POST', '/api/v1/dev/circuits/reset', admin.token);
  const sub = (body: object) => call('POST', '/api/v1/plots/submit', owner.token, { client_capture_uuid: randomUUID(), ...body });

  console.log('\nUAT 2 - Tamil Nadu (Coimbatore) pin, outside Karnataka');
  let r = await sub(b['1_out_of_state_tamil_nadu']);
  ok(r.status === 422 && r.body.error === 'STATE_NOT_SUPPORTED', `422 STATE_NOT_SUPPORTED (got ${r.status} ${r.body?.error})`);
  ok(r.body.capabilities?.paid_listing_pass_enabled === false, 'paid_listing_pass_enabled = false (pass purchase blocked)');
  console.log(`         banner_en: ${r.body.banner_en}\n         banner_kn: ${r.body.banner_kn}`);

  console.log('\nUAT 3 - Single-Point Pin on Kollegal Survey 483/2');
  r = await sub(b['2a_single_point_483_2_centre']);
  ok(r.body.boundary?.lock_status === 'LOCKED_SINGLE_POINT', `centre pin -> ${r.body.boundary?.lock_status}`);
  console.log(`         disclosure: ${r.body.boundary?.disclosure}`);
  r = await sub(b['2b_single_point_483_2_edge_2m']);
  ok(r.body.boundary?.lock_status === 'EDGE_AMBIGUOUS_PIN', `pin 2m from the edge -> ${r.body.boundary?.lock_status} (${r.body.boundary?.label})`);

  console.log('\nUAT 4 - Clean Perimeter Walk on 483/2');
  r = await sub(b['3_perimeter_walk_483_2_clean']);
  ok(r.body.boundary?.lock_status === 'LOCKED_ALIGNED', `walk -> ${r.body.boundary?.lock_status}`);
  let s = await waitFor(owner.token, r.body.plot_id, (x) => x.overall_sync_status === 'COMPLETE', admin.token, 'COMPLETE');
  ok(s.overall_sync_status === 'COMPLETE', `overall_sync_status -> ${s.overall_sync_status}, verified ${s.verified_at_ist}`);
  console.log(`         flags: ${JSON.stringify(s.flags)}`);

  console.log('\nUAT 5 - Walk spilling >10% into neighbour Survey 484');
  r = await sub(b['4_perimeter_walk_spill_into_484']);
  ok(r.body.boundary?.lock_status === 'BLOCKED_ENCROACHMENT', `-> ${r.body.boundary?.lock_status}, encroachment ${r.body.boundary?.encroachment_pct}%, neighbours ${JSON.stringify(r.body.boundary?.overlapping_survey_numbers)}`);

  console.log('\nUAT 6 - Un-phodied joint Survey 512, Hissa 2');
  r = await sub(b['5_unphodied_survey_512_hissa_2']);
  s = await waitFor(owner.token, r.body.plot_id, (x) => x.overall_sync_status === 'COMPLETE', admin.token, 'COMPLETE');
  ok(s.boundary.lock_status === 'PARTIAL_UNPHODIED_HISSA', `-> ${s.boundary.lock_status}: ${s.boundary.disclosure}`);

  console.log('\nUAT 7 - Simulated Bhoomi 503 outage, retry recovery, refresh -> v2');
  await call('PUT', '/api/v1/dev/outages/BHOOMI', admin.token, { mode: 'HTTP_503' });
  r = await sub(b['6_outage_retry_refresh_483_2']);
  const plotId = r.body.plot_id;
  s = await waitFor(owner.token, plotId, (x) => x.sources.BHOOMI.status === 'QUEUED_SERVER_BUSY', admin.token, 'QUEUED_SERVER_BUSY');
  ok(s.sources.BHOOMI.status === 'QUEUED_SERVER_BUSY', `Bhoomi -> ${s.sources.BHOOMI.status} "${s.sources.BHOOMI.badge}", overall ${s.overall_sync_status}, next retry ${s.sources.BHOOMI.next_retry_at}`);
  await call('PUT', '/api/v1/dev/outages/BHOOMI', admin.token, { mode: 'NONE' });
  s = await waitFor(owner.token, plotId, (x) => x.overall_sync_status === 'COMPLETE', admin.token, 'COMPLETE after outage');
  ok(s.overall_sync_status === 'COMPLETE', `after Bhoomi recovers -> ${s.overall_sync_status} (Bhoomi attempts: ${s.sources.BHOOMI.attempts})`);
  const ref = await call('POST', `/api/v1/plots/${plotId}/refresh`, owner.token);
  ok(ref.status === 202 && ref.body.snapshot_version === 2, `POST /refresh -> ${ref.status}, snapshot_version ${ref.body?.snapshot_version}`);
  s = await waitFor(owner.token, plotId, (x) => x.overall_sync_status === 'COMPLETE' && x.snapshot_version === 2, admin.token, 'v2 COMPLETE');
  const hist = await call('GET', `/api/v1/plots/${plotId}/snapshots`, owner.token);
  ok(hist.body.snapshots.map((h: any) => h.snapshot_version).join(',') === '1,2', `snapshot history versions: ${hist.body.snapshots.map((h: any) => h.snapshot_version).join(', ')}`);
  console.log(`\nDone. Last plot: ${API}/api/v1/plots/${plotId}/status (owner token below)\n${owner.token}\n`);
}

async function writeFixtures() {
  const b = await bodies();
  await mkdir('uat', { recursive: true });
  for (const [name, body] of Object.entries(b)) {
    // Fresh capture UUIDs each time; re-sending the same file is an idempotent replay of the same plot.
    await writeFile(`uat/${name}.json`, JSON.stringify({ client_capture_uuid: randomUUID(), ...body }, null, 2) + '\n');
  }
  console.log(`wrote ${Object.keys(b).length} request bodies to uat/*.json`);
}

await db.connect();
try {
  if (process.argv.includes('fixtures')) await writeFixtures();
  else await runAll();
} finally {
  await db.end();
}
