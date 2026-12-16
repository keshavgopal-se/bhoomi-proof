import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { E2E_ENV } from '../../playwright.config';
import { ensureDevDocSigner, signedPdf, unsignedPdf } from '../../src/officialDocs/devSigner';
import { ecFixture, mutationRegisterFixture, rtcFixture } from '../../src/officialDocs/fixtures';
import { apiListedPlot, localPoint, perimeter, signInUi, walk } from './helpers';

/**
 * Milestone 4: the offline-first app's web build (same code as the Android/iOS app, served at /app).
 * Covers OTP onboarding, offline capture queueing + auto sync, the 5 m drift alarm from an offline
 * field pack, offline map rendering with an on-device ES256 badge check, watermark guards,
 * geo-locked photos, Path A signed PDFs and the seller-to-buyer lead flow.
 */
test.use({ permissions: ['geolocation'], geolocation: { latitude: 12.154, longitude: 77.105, accuracy: 5 } });

const TILE = readFileSync('e2e/app/tile.jpg');
/** Simulate the phone pointing at a compass heading (deviceorientationabsolute: alpha = 360 - heading). */
async function turnPhone(page: import('@playwright/test').Page, heading: number) {
  await page.evaluate((h) => {
    const e = new Event('deviceorientationabsolute') as any;
    Object.assign(e, { alpha: (360 - h) % 360, beta: 0, gamma: 0, absolute: true });
    window.dispatchEvent(e);
  }, heading);
}
const tileHits: string[] = [];
test.beforeEach(async ({ context }) => {
  tileHits.length = 0;
  await context.setGeolocation({ ...(await localPoint(50, 40)), accuracy: 4 });
  // Online satellite layers (Esri World Imagery, EOX Sentinel-2) are stubbed: no third-party traffic from tests.
  await context.route(/server\.arcgisonline\.com|tiles\.maps\.eox\.at/, (route) => {
    tileHits.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'image/jpeg', body: TILE });
  });
});

test('online satellite layer: Esri by default, switch to Sentinel-2 or the plain map, attribution always shown', async ({ page, request }) => {
  const { owner } = await apiListedPlot(request);
  await signInUi(page, { phone: owner.phone });
  await page.getByTestId('plot-483-2').click();
  const map = page.getByTestId('plot-map');
  await expect(map.getByTestId('map-layer-toggle')).toContainText('Esri World Imagery');
  await expect(map.getByTestId('map-attribution')).toContainText('Esri, Maxar');
  await expect.poll(() => tileHits.some((u) => u.includes('World_Imagery/MapServer/tile/'))).toBe(true);
  await map.getByTestId('map-layer-toggle').click();
  await expect(map.getByTestId('map-layer-toggle')).toContainText('Sentinel-2 cloudless 2016');
  await expect(map.getByTestId('map-attribution')).toContainText('EOX IT Services');
  await expect.poll(() => tileHits.some((u) => u.includes('s2cloudless_3857'))).toBe(true);
  await map.getByTestId('map-layer-toggle').click();
  await expect(map.getByTestId('map-layer-toggle')).toContainText('Map');
  await expect(map.getByTestId('map-attribution')).toHaveCount(0);
});

test('OTP onboarding with test code 123456, Kannada toggle and an encrypted outbox', async ({ page }) => {
  await signInUi(page, { role: 'OWNER', name: 'Keerthi Rao' });
  await expect(page.getByTestId('home-screen')).toContainText('Keerthi Rao');
  await expect(page.getByTestId('non-govt-notice').first()).toContainText('not affiliated with the Government of Karnataka');
  await page.getByTestId('open-settings').click();
  await expect(page.getByTestId('vault-status')).toContainText('Outbox encrypted');
  await page.getByTestId('settings-lang').click();
  await expect(page.getByTestId('settings-screen')).toContainText('ಸೆಟ್ಟಿಂಗ್‌ಗಳು');
  await expect(page.getByTestId('non-govt-notice').first()).toContainText('ಕರ್ನಾಟಕ ಸರ್ಕಾರ');
  await page.waitForTimeout(500); // let the encrypted IndexedDB write commit before reloading
  // Session and language survive a reload (kept in the encrypted vault, not localStorage).
  await page.reload();
  await expect(page.getByTestId('settings-screen')).toContainText('ಸೆಟ್ಟಿಂಗ್‌ಗಳು');
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('eyJ');
  // Sign out wipes it.
  await page.getByTestId('sign-out').click();
  await expect(page.getByTestId('login-screen')).toBeVisible();
});

test('a wrong OTP is refused with attempts left', async ({ page }) => {
  await page.goto('/app/');
  await page.getByTestId('phone').fill('9876501234');
  await page.getByTestId('send-otp').click();
  await page.getByTestId('otp').fill('000000');
  await page.getByTestId('verify-otp').click();
  await expect(page.getByTestId('error')).toContainText('4 left');
});

test('perimeter walk captured offline is queued encrypted, then syncs by itself on reconnect', async ({ page, context }) => {
  await signInUi(page);
  await page.getByTestId('new-capture').click();
  await expect(page.getByTestId('gps-accuracy')).toBeVisible();
  await page.getByTestId('start-walk').click();
  await context.setOffline(true);
  await walk(context, page, perimeter(2, 2, 98, 78, 16));
  await expect(page.getByTestId('net-status')).toHaveText('Offline');
  await page.getByTestId('stop-walk').click();
  await expect(page.getByTestId('walk-points')).toContainText(/\d+ points/);
  await page.getByTestId('survey-no').fill('483/2');
  await page.getByTestId('consent').click();
  await page.getByTestId('save-capture').click();
  await expect(page.getByTestId('queued-note')).toBeVisible();
  await expect(page.getByTestId('outbox-count')).toHaveText('1 waiting to sync');

  // Nothing readable at rest: the IndexedDB outbox holds only AES-GCM ciphertext.
  const raw = await page.evaluate(async () => {
    const db: IDBDatabase = await new Promise((res, rej) => {
      const r = indexedDB.open('bhoomiproof-vault');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const all: any[] = await new Promise((res) => {
      const q = db.transaction('outbox').objectStore('outbox').getAll();
      q.onsuccess = () => res(q.result);
    });
    return { n: all.length, text: all.map((a) => new TextDecoder().decode(a.ct)).join('') };
  });
  expect(raw.n).toBe(1);
  expect(raw.text).not.toContain('483/2');
  expect(raw.text).not.toContain('PERIMETER_WALK');

  await context.setOffline(false);
  await expect(page.getByTestId('outbox-count')).toHaveText('All synced', { timeout: 15000 });
  await expect(page.getByTestId('plot-screen')).toBeVisible();
  await expect(page.getByTestId('lock-status')).toHaveText('LOCKED_ALIGNED');
  await expect(page.getByTestId('report-survey')).toContainText('483/2');
  await expect(page.getByTestId('preview-chip')).toBeVisible();
});

test('single-point pin captures and syncs', async ({ page, context }) => {
  await signInUi(page);
  await page.getByTestId('new-capture').click();
  await page.getByTestId('mode-SINGLE_POINT').click();
  await walk(context, page, [[50, 40], [50.5, 40.2], [49.8, 39.9]]);
  await page.getByTestId('drop-pin').click();
  await page.getByTestId('survey-no').fill('483/2');
  await page.getByTestId('consent').click();
  await page.getByTestId('save-capture').click();
  await expect(page.getByTestId('lock-status')).toHaveText('LOCKED_SINGLE_POINT', { timeout: 15000 });
});

test('offline district field pack: parcel lookup and a 5 m drift vibration while walking', async ({ page, context }) => {
  await signInUi(page);
  await page.getByTestId('open-packs').click();
  await page.getByTestId('download-Chamarajanagar').click();
  await expect(page.getByTestId('pack-row')).toHaveCount(1, { timeout: 30000 });
  await expect(page.getByTestId('pack-name')).toHaveText('Chamarajanagar');
  await page.getByTestId('back').click();

  await context.setOffline(true);
  await page.getByTestId('new-capture').click();
  await expect(page.getByTestId('parcel-here')).toContainText('483/2');
  await expect(page.getByTestId('survey-no')).toHaveValue('483/2');
  await page.getByTestId('start-walk').click();
  await walk(context, page, [[50, 40], [50, 60], [50, 78], [50, 83]]); // 3 m outside: within tolerance
  await expect(page.getByTestId('drift-alert')).toHaveCount(0);
  expect(await page.evaluate(() => window.__bpVibrations ?? 0)).toBe(0);
  await walk(context, page, [[50, 88], [50, 95]]); // 15 m outside
  await expect(page.getByTestId('drift-alert')).toContainText('outside the official boundary');
  expect(await page.evaluate(() => window.__bpVibrations ?? 0)).toBeGreaterThan(0);
});

test('plot field pack renders offline and the ES256 badge is verified on the device', async ({ page, context, request }) => {
  const { owner } = await apiListedPlot(request);
  await signInUi(page, { phone: owner.phone });
  await page.getByTestId('plot-483-2').click();
  await expect(page.getByTestId('badge-ok')).toBeVisible();
  await page.getByTestId('plot-pack').click();
  await expect(page.getByTestId('map-screen')).toBeVisible({ timeout: 30000 });

  await context.setOffline(true);
  await page.getByTestId('back').click();
  await page.getByTestId('back').click();
  await page.getByTestId('open-packs').click();
  await page.getByTestId('open-map').click();
  await expect(page.getByTestId('pack-report').getByTestId('badge-ok')).toContainText('Signature verified offline');
  // Vector tiles come from IndexedDB through the pmtiles:// protocol (no network).
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const m = window.__bpMap;
          if (!m || !m.isSourceLoaded('pack')) return [];
          return m.querySourceFeatures('pack', { sourceLayer: 'parcels' }).map((f) => String(f.properties?.survey));
        }),
      { timeout: 20000 },
    )
    .toContain('483/2');
});

test('watermark guards on the seller preview and the buyer report', async ({ page, browser, request }) => {
  const { owner, code } = await apiListedPlot(request);
  const unpaid = await apiListedPlot(request, { pass: false, phone: undefined });
  await signInUi(page, { phone: unpaid.owner.phone });
  await page.getByTestId('plot-483-2').click();
  await expect(page.getByTestId('preview-chip')).toBeVisible();
  await expect(page.getByTestId('watermark')).toHaveAttribute('aria-label', /FREE PREVIEW/);

  const buyerCtx = await browser.newContext({ permissions: ['geolocation'] });
  const buyer = await buyerCtx.newPage();
  const buyerPhone = await signInUi(buyer, { role: 'BUYER', name: 'Asha', path: `/app/v/${code}` });
  await expect(buyer.getByTestId('listing-screen')).toBeVisible();
  await expect(buyer.getByTestId('badge-ok')).toBeVisible();
  await expect(buyer.getByTestId('watermark')).toHaveAttribute('aria-label', new RegExp(buyerPhone.slice(-5)));
  await expect(buyer.getByTestId('watermark')).not.toHaveAttribute('aria-label', /FREE PREVIEW/);
  expect(await buyer.getByTestId('secure-root').evaluate((el) => getComputedStyle(el).userSelect)).toBe('none');
  await buyer.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(buyer.getByTestId('secure-blurred')).toBeVisible();
  await buyer.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(buyer.getByTestId('secure-clear')).toBeVisible();
  await buyer.emulateMedia({ media: 'print' });
  expect(await buyer.evaluate(() => getComputedStyle(document.body).display)).toBe('none');
  await buyerCtx.close();
  expect(owner.phone).not.toBe(unpaid.owner.phone);
});

test('geo-locked photo: shutter only unlocks inside the plot, then the photo syncs', async ({ page, context, request }) => {
  const { owner, plotId } = await apiListedPlot(request, { pass: false });
  await signInUi(page, { phone: owner.phone });
  await page.getByTestId('plot-483-2').click();
  await expect(page.getByTestId('lock-status')).toBeVisible();
  await page.getByTestId('add-photo').click();
  await context.setGeolocation({ ...(await localPoint(50, 120)), accuracy: 4 });
  await expect(page.getByTestId('geo-lock-closed')).toContainText('40 m outside');
  await expect(page.getByTestId('shutter')).toBeDisabled();
  await context.setGeolocation({ ...(await localPoint(50, 40)), accuracy: 4 });
  await expect(page.getByTestId('geo-lock-open')).toBeVisible();
  // Phone compass (Android Chrome style absolute orientation): alpha 300 = facing 60° (North-East).
  await turnPhone(page, 60);
  await expect(page.getByTestId('photo-compass-reading')).toHaveText('North-East 60°');
  await page.getByTestId('photo-input').setInputFiles({ name: 'site.jpg', mimeType: 'image/jpeg', buffer: readFileSync('e2e/app/site.jpg') });
  await expect(page.getByTestId('photos-queued')).toBeVisible();
  await expect(page.getByTestId('outbox-count')).toHaveText('All synced', { timeout: 15000 });
  const media = await (await request.get(`/api/v1/plots/${plotId}/media`, { headers: owner.headers })).json();
  expect(media.media).toHaveLength(1);
  expect(media.media[0]).toMatchObject({ inside_boundary_verified: true, heading_deg: 60, facing: 'NE' });
  // Back on the plot: the photo is a pin with a direction arrow, and the sides are labelled by direction.
  await page.getByTestId('back').click();
  await expect(page.getByTestId('photo-pins')).toContainText('1 photos');
  await expect(page.getByTestId('plot-sides')).toContainText('East side');
  await expect(page.getByTestId('plot-sides')).toContainText('North side');
});

test('compass on the capture screen and chakbandi sides after a perimeter walk', async ({ page, context }) => {
  await signInUi(page, { role: 'OWNER', name: 'Dikku Test' });
  await page.getByTestId('new-capture').click();
  await turnPhone(page, 182);
  await expect(page.getByTestId('compass-reading')).toHaveText('South 182°');
  await context.setGeolocation({ ...(await localPoint(0, 0)), accuracy: 4 });
  await page.waitForTimeout(1500);
  await page.getByTestId('start-walk').click();
  await walk(context, page, [[0, 0], [0, 80], [100, 80], [100, 0], [0, 0]]);
  await page.getByTestId('stop-walk').click();
  const sides = page.getByTestId('walk-sides');
  for (const d of ['North', 'East', 'South', 'West']) await expect(sides).toContainText(`${d} side`);
  await expect(sides.getByTestId('side-N')).toContainText(/North side · 10\d\.\d m|North side · 9\d\.\d m/);
});

test('a laptop without a compass says so instead of showing a wrong direction', async ({ page }) => {
  await signInUi(page, { role: 'OWNER', name: 'Laptop User' });
  await page.getByTestId('new-capture').click();
  await expect(page.getByTestId('compass-unavailable')).toContainText('No compass', { timeout: 6000 });
});

test('Path A: signed i-RTC, i-MR and 30-year EC are accepted; a scan is rejected', async ({ page, request }) => {
  const { owner } = await apiListedPlot(request, { pass: false });
  const p12 = ensureDevDocSigner(E2E_ENV.DEV_KEY_DIR).p12;
  const now = new Date();
  const pdf = (f: { title: string; lines: string[] }) => signedPdf(f.title, f.lines, p12);
  await signInUi(page, { phone: owner.phone });
  await page.getByTestId('plot-483-2').click();
  await page.getByTestId('open-docs').click();

  const choose = async (slot: string, name: string, buffer: Buffer) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId(`pick-${slot}`).click();
    await (await chooser).setFiles({ name, mimeType: 'application/pdf', buffer });
    await expect(page.getByTestId(`picked-${slot}`)).toHaveText(name);
  };
  await choose('rtc', 'scan.pdf', await unsignedPdf(rtcFixture(now).title, rtcFixture(now).lines));
  await page.getByTestId('upload-docs').click();
  await expect(page.getByTestId('doc-REJECTED')).toContainText('NO_SIGNATURE');

  await choose('rtc', 'rtc.pdf', await pdf(rtcFixture(now)));
  await choose('mutation_register', 'mr.pdf', await pdf(mutationRegisterFixture(now)));
  await choose('ec', 'ec.pdf', await pdf(ecFixture(now, { years: 30 })));
  await page.getByTestId('upload-docs').click();
  await expect(page.getByTestId('doc-ACCEPTED')).toHaveCount(3);
  await expect(page.getByTestId('docs-result')).toContainText('30_YR_EC');
  await expect(page.getByTestId('requeued')).toBeVisible();
});

test('seller-to-buyer lead: deep link, gated report, chat (incl. offline send) and a site visit', async ({ page, browser, request }) => {
  const { owner, code, plotId } = await apiListedPlot(request);
  const buyerCtx = await browser.newContext();
  const buyer = await buyerCtx.newPage();
  await signInUi(buyer, { role: 'BUYER', name: 'Asha', path: `/app/v/${code}` });
  await expect(buyer.getByTestId('report-survey')).toContainText('483/2');
  await buyer.getByTestId('lead-message').fill('Is the road access all-weather?');
  await buyer.getByTestId('send-lead').click();
  await expect(buyer.getByTestId('chat-screen')).toBeVisible();
  await expect(buyer.getByTestId('msg-mine')).toHaveText(/all-weather/);

  // Seller sees the lead and replies.
  await signInUi(page, { phone: owner.phone });
  await page.getByTestId('open-leads').click();
  await expect(page.getByTestId('unread')).toHaveText('1');
  await page.getByTestId('lead-row').click();
  await expect(page.getByTestId('msg-theirs')).toHaveText(/all-weather/);
  await page.getByTestId('chat-input').fill('Yes, tar road on the south side.');
  await page.getByTestId('chat-send').click();
  await expect(page.getByTestId('msg-mine')).toHaveText(/tar road/, { timeout: 15000 });

  // Buyer goes offline, writes, and the message syncs on reconnect.
  await buyerCtx.setOffline(true);
  await buyer.getByTestId('chat-input').fill('Can I visit on Saturday?');
  await buyer.getByTestId('chat-send').click();
  await expect(buyer.getByTestId('msg-pending')).toBeVisible();
  await buyerCtx.setOffline(false);
  await expect(buyer.getByTestId('msg-pending')).toHaveCount(0, { timeout: 20000 });
  await expect(buyer.getByTestId('msg-theirs')).toHaveText(/tar road/, { timeout: 20000 });

  await buyer.getByTestId('slot-EVENING').click();
  await buyer.getByTestId('request-visit').click();
  await expect(buyer.getByTestId('lead-status')).toHaveText('VISIT_REQUESTED');
  await expect(buyer.getByTestId('visit-chip')).toContainText('Evening');

  const a = await (await request.get(`/api/v1/plots/${plotId}/analytics`, { headers: owner.headers })).json();
  expect(a.totals).toMatchObject({ leads: 1, site_visit_requests: 1 });
  expect(a.totals.app_listing_views).toBeGreaterThanOrEqual(1);
  await buyerCtx.close();
});
