import { expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_ENV } from '../../playwright.config';

/** Shared helpers for the Milestone 4 mobile-app specs (web build served at /app). */

let pool: pg.Pool | null = null;
const db = () => (pool ??= new pg.Pool({ connectionString: E2E_ENV.DATABASE_URL, max: 2 }));

/** Metre offsets in the seeded Kollegal layout -> WGS84 (Sy. 483/2 spans x 0..100, y 0..80). */
export async function localPoint(dx: number, dy: number): Promise<{ latitude: number; longitude: number }> {
  const { rows } = await db().query(`SELECT ST_X(g) AS lng, ST_Y(g) AS lat FROM bp_mock_local_point($1, $2) g`, [dx, dy]);
  return { latitude: rows[0].lat, longitude: rows[0].lng };
}

export function randomPhone(): string {
  return `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
}

/** Sign in through the real OTP screens with the mock provider's test code 123456. */
export async function signInUi(page: Page, opts: { role?: 'OWNER' | 'BROKER' | 'BUYER'; name?: string; phone?: string; path?: string } = {}) {
  const phone = opts.phone ?? randomPhone();
  await page.goto(opts.path ?? '/app/');
  await page.getByTestId('phone').fill(phone);
  await page.getByTestId('send-otp').click();
  await expect(page.getByTestId('otp-hint')).toContainText('123456');
  await page.getByTestId('otp').fill('123456');
  await page.getByTestId('verify-otp').click();
  const profile = page.getByTestId('full-name');
  const home = page.getByTestId('home-screen').or(page.getByTestId('listing-screen'));
  await expect(profile.or(home)).toBeVisible();
  if (await profile.isVisible()) {
    await profile.fill(opts.name ?? 'Field Tester');
    await page.getByTestId(`role-${opts.role ?? 'OWNER'}`).click();
    await page.getByTestId('finish-profile').click();
  }
  await expect(home).toBeVisible();
  return phone;
}

async function json(r: Awaited<ReturnType<APIRequestContext['post']>>) {
  const body = await r.json().catch(() => ({}));
  if (!r.ok()) throw new Error(`${r.url()} -> ${r.status()} ${JSON.stringify(body)}`);
  return body;
}

export async function apiLogin(request: APIRequestContext, role: 'OWNER' | 'BUYER' | 'ADMIN', phone = randomPhone(), fullName?: string) {
  const r = await json(await request.post('/api/v1/dev/login', { data: { phone_e164: `+91${phone}`, role, full_name: fullName } }));
  return { token: r.token as string, headers: { Authorization: `Bearer ${r.token}` }, phone };
}

/** Walk Sy. 483/2 by API, run the record checks and (optionally) buy a pass with the mock checkout. */
export async function apiListedPlot(request: APIRequestContext, opts: { phone?: string; pass?: boolean } = {}) {
  const owner = await apiLogin(request, 'OWNER', opts.phone, 'Manjunath S');
  const admin = await apiLogin(request, 'ADMIN');
  const ring = await Promise.all([[1, 1], [99, 1], [99, 79], [1, 79], [1, 1]].map(([x, y]) => localPoint(x!, y!)));
  const sub = await json(
    await request.post('/api/v1/plots/submit', {
      headers: owner.headers,
      data: {
        client_capture_uuid: crypto.randomUUID(),
        capture_mode: 'PERIMETER_WALK',
        walked_geojson: { type: 'Polygon', coordinates: [ring.map((p) => [p.longitude, p.latitude])] },
        survey_no: '483/2',
        dpdp_consent: true,
      },
    }),
  );
  const plotId = sub.plot_id as string;
  for (let i = 0; i < 10; i++) {
    await json(await request.post('/api/v1/dev/jobs/run-now', { headers: admin.headers }));
    const st = await json(await request.get(`/api/v1/plots/${plotId}/status`, { headers: owner.headers }));
    if (st.overall_sync_status === 'COMPLETE') break;
  }
  let code: string | null = null;
  if (opts.pass !== false) {
    const order = await json(await request.post('/api/v1/passes/order', { headers: owner.headers, data: { plot_id: plotId, tier_code: 'SINGLE_45D' } }));
    await json(await request.post('/api/v1/dev/razorpay/mock-checkout', { headers: owner.headers, data: { razorpay_order_id: order.razorpay_order_id, outcome: 'success' } }));
    const rep = await json(await request.get(`/api/v1/plots/${plotId}/report`, { headers: owner.headers }));
    code = rep.pass.short_code;
  }
  return { owner, admin, plotId, code };
}

/** Walk a list of local-metre points with the mocked GPS, one fix every `ms` (the app samples about 1 Hz). */
export async function walk(context: BrowserContext, page: Page, pts: [number, number][], ms = 1100) {
  for (const [x, y] of pts) {
    await context.setGeolocation({ ...(await localPoint(x, y)), accuracy: 4 });
    await page.waitForTimeout(ms);
  }
}

/** Points every `step` m around an axis-aligned rectangle (local metres). */
export function perimeter(x0: number, y0: number, x1: number, y1: number, step = 8): [number, number][] {
  const pts: [number, number][] = [];
  const edge = (ax: number, ay: number, bx: number, by: number) => {
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step));
    for (let i = 0; i < n; i++) pts.push([ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n]);
  };
  edge(x0, y0, x1, y0);
  edge(x1, y0, x1, y1);
  edge(x1, y1, x0, y1);
  edge(x0, y1, x0, y0);
  pts.push([x0, y0]);
  return pts;
}
