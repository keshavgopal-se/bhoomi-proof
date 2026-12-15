import { readFileSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

interface Fixtures {
  active: string;
  singlePoint: string;
  expired: string;
  revoked: string;
  held: string;
  spare: string[];
}
const fx = (): Fixtures => JSON.parse(readFileSync('e2e/.fixtures.json', 'utf8'));
const PROJECTS = ['desktop-chromium', 'pixel-7', 'iphone-14'];
/** Each project gets its own untouched ACTIVE passes for tests that change state (disputes). */
const spare = (info: TestInfo, n: number) => fx().spare[PROJECTS.indexOf(info.project.name) * 4 + n]!;

/** Text that must never reach the public browser: owner/Khatedar names, survey number, ids, coordinates, JWTs. */
const PRIVATE = [/Manjunath/i, /ಮಂಜುನಾಥ/, /Siddappa/i, /ಸಿದ್ದಪ್ಪ/, /483\/2/, /\b12\.1[45]\d{2,}/, /\b77\.1[01]\d{2,}/, /eyJ[A-Za-z0-9_-]{10,}/, /plot_id|pass_id/];

/** Replace the browser's speech engine with a recorder, so ವಿವರ ಕೇಳಿ can be tested without audio. */
async function stubSpeech(page: Page, voices: { lang: string; name: string }[]) {
  await page.addInitScript((vs) => {
    const spoken: { text: string; lang: string; voice: string | null }[] = [];
    (window as unknown as { __spoken: typeof spoken }).__spoken = spoken;
    class Utterance {
      text: string;
      lang = '';
      voice: { name: string } | null = null;
      rate = 1;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(t: string) {
        this.text = t;
      }
    }
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: Utterance, configurable: true });
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        getVoices: () => vs,
        cancel: () => undefined,
        speak: (u: Utterance) => spoken.push({ text: u.text, lang: u.lang, voice: u.voice?.name ?? null }),
      },
    });
  }, voices);
}
const spoken = (page: Page) => page.evaluate(() => (window as unknown as { __spoken: { text: string; lang: string; voice: string | null }[] }).__spoken);

test.describe('ACTIVE pass', () => {
  test('renders mobile-first: status, place, capture mode, checks, no sideways scroll', async ({ page }) => {
    const res = await page.goto(`/v/${fx().active}`);
    expect(res!.status()).toBe(200);
    await expect(page.getByTestId('status-banner')).toHaveAttribute('data-status', 'ACTIVE');
    await expect(page.getByTestId('status-banner')).toContainText('Records verified', { useInnerText: true });
    await expect(page.getByTestId('status-banner')).toContainText(/Valid until \d{2}-[A-Z][a-z]{2}-\d{4} \d{2}:\d{2} IST/, { useInnerText: true });
    await expect(page.getByTestId('village')).toHaveText('Kollegal', { useInnerText: true });
    await expect(page.getByTestId('location')).toContainText('Chamarajanagar', { useInnerText: true });
    await expect(page.getByTestId('capture-mode')).toHaveAttribute('data-mode', 'PERIMETER_WALK');
    await expect(page.getByTestId('capture-mode')).toContainText('Full Perimeter Walk', { useInnerText: true });
    await expect(page.getByTestId('checks').locator('li')).toHaveCount(7);
    await expect(page.getByTestId('checks')).toContainText('Owner-Verified (DigiLocker)', { useInnerText: true });
    await expect(page.getByTestId('silhouette')).toBeVisible();
    await expect(page.getByTestId('open-app')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    for (const id of ['lang-kn', 'lang-en', 'listen', 'open-app', 'report']) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box!.height, `${id} tap target`).toBeGreaterThanOrEqual(40);
    }
  });

  test('loads in under a second', async ({ page }) => {
    await page.goto(`/v/${fx().active}`);
    const t = await page.evaluate(() => {
      const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
      return n.domContentLoadedEventEnd - n.startTime;
    });
    expect(t).toBeLessThan(1000);
  });

  test('shows the point-in-time IST timestamp, snapshot, proof id and the bilingual disclaimer', async ({ page }) => {
    await page.goto(`/v/${fx().active}`);
    const verified = page.getByTestId('verified-at');
    await expect(verified).toContainText(/Verified: \d{2}-[A-Z][a-z]{2}-\d{4} \d{2}:\d{2} IST/, { useInnerText: true });
    await expect(verified).toContainText(/Snapshot v\d+/, { useInnerText: true });
    await expect(page.getByTestId('proof-id')).toHaveText(/^SHA-256: [0-9a-f]{4}\.\.\.[0-9a-f]{4}$/, { useInnerText: true });
    const ts = (await verified.locator('b').textContent())!;
    await expect(page.getByTestId('disclaimer-primary')).toContainText(`Data-Verified Record Snapshot as of ${ts}`, { useInnerText: true });
    await expect(page.getByTestId('disclaimer-primary')).toContainText('not a legal title guarantee', { useInnerText: true });
    await expect(page.getByTestId('disclaimer-secondary')).toContainText(`${ts} ರಂದು ಪರಿಶೀಲಿಸಲಾದ`, { useInnerText: true });
    await expect(page.getByTestId('disclaimer-secondary')).toBeVisible();
    await expect(page.getByTestId('non-govt')).toContainText('not affiliated with', { useInnerText: true });
  });

  test('ಕನ್ನಡ | EN toggles instantly, survives a reload and carries to the next listing', async ({ page }) => {
    await page.goto(`/v/${fx().active}`);
    await expect(page.locator('html')).toHaveAttribute('data-lang', 'en');
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    await page.getByTestId('lang-kn').click();
    await expect(page.locator('html')).toHaveAttribute('data-lang', 'kn');
    await expect(page.getByTestId('village')).toHaveText('ಕೊಳ್ಳೇಗಾಲ', { useInnerText: true });
    await expect(page.getByTestId('status-banner')).toContainText('ದಾಖಲೆ ಪರಿಶೀಲಿತ', { useInnerText: true });
    await expect(page.getByTestId('lang-kn')).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(/[?&]lang=kn/);
    expect(requests.filter((u) => u.includes('/v/'))).toEqual([]); // no reload needed
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-lang', 'kn');
    await page.goto(`/v/${fx().singlePoint}`); // no ?lang: the saved choice applies
    await expect(page.locator('html')).toHaveAttribute('data-lang', 'kn');
    await expect(page.getByTestId('village')).toHaveText('ಕೊಳ್ಳೇಗಾಲ', { useInnerText: true });
    await page.getByTestId('lang-en').click();
    await expect(page.getByTestId('village')).toHaveText('Kollegal', { useInnerText: true });
    await page.goto(`/v/${fx().active}`);
    await expect(page.locator('html')).toHaveAttribute('data-lang', 'en');
  });

  test('opens in Kannada for ?lang=kn', async ({ page }) => {
    await page.goto(`/v/${fx().active}?lang=kn`);
    await expect(page.locator('html')).toHaveAttribute('lang', 'kn');
    await expect(page.getByTestId('checks')).toContainText('ಭೂಮಿ ಪಹಣಿ (RTC) ಹೊಂದಾಣಿಕೆಯಾಗಿದೆ', { useInnerText: true });
    await expect(page.getByTestId('open-app')).toContainText('ಆ್ಯಪ್‌ನಲ್ಲಿ ಪೂರ್ಣ ಸರ್ವೇ ನಕ್ಷೆ', { useInnerText: true });
  });

  test('keeps owner names, survey number, coordinates and tokens out of the DOM and every response', async ({ page }) => {
    const bodies: string[] = [];
    page.on('response', async (r) => {
      const type = r.headers()['content-type'] ?? '';
      if (/json|html|javascript|text/.test(type)) bodies.push(await r.text().catch(() => ''));
    });
    await page.goto(`/v/${fx().active}`);
    await page.getByTestId('lang-kn').click();
    const api = await page.request.get(`/api/v1/public/v/${fx().active}`);
    bodies.push(await api.text());
    bodies.push(await page.content());
    bodies.push(await page.evaluate(() => document.body.innerText));
    expect(bodies.length).toBeGreaterThanOrEqual(4);
    for (const body of bodies) for (const re of PRIVATE) expect(body, `leaked ${re}`).not.toMatch(re);
    await expect(page.locator('body')).toContainText('ಲಾಗಿನ್ ನಂತರ ಭೂಮಿಪ್ರೂಫ್ ಆ್ಯಪ್‌ನಲ್ಲಿ ಮಾತ್ರ', { useInnerText: true });
  });

  test('the deep-link button counts the tap and opens the app page', async ({ page }) => {
    await page.goto(`/v/${fx().active}`);
    await page.getByTestId('open-app').click();
    await expect(page.getByTestId('open-app-page')).toContainText('coming soon', { useInnerText: true });
    await page.getByTestId('back-to-verification').click();
    await expect(page.getByTestId('status-banner')).toHaveAttribute('data-status', 'ACTIVE');
  });

  test('a Single-Point Pin listing discloses that the fence was not walked', async ({ page }) => {
    await page.goto(`/v/${fx().singlePoint}`);
    await expect(page.getByTestId('capture-mode')).toHaveAttribute('data-mode', 'SINGLE_POINT');
    await expect(page.getByTestId('capture-mode')).toContainText('Single-Point Pin Lock (Fence Unwalked)', { useInnerText: true });
    await expect(page.getByTestId('capture-disclosure')).toContainText('Physical Fence Walk Not Performed', { useInnerText: true });
  });
});

test.describe('ವಿವರ ಕೇಳಿ read-aloud', () => {
  test('reads the Kannada summary with a kn-IN voice', async ({ page }) => {
    await stubSpeech(page, [{ lang: 'en-IN', name: 'Rishi' }, { lang: 'kn-IN', name: 'Kannada' }]);
    await page.goto(`/v/${fx().active}?lang=kn`);
    await page.getByTestId('listen').click();
    const said = await spoken(page);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ lang: 'kn-IN', voice: 'Kannada' });
    expect(said[0]!.text).toContain('ಕೊಳ್ಳೇಗಾಲ');
    expect(said[0]!.text).toContain('ಕಾನೂನುಬದ್ಧ ಮಾಲೀಕತ್ವದ ಖಾತರಿಯಲ್ಲ');
    await expect(page.getByTestId('listen')).toHaveAttribute('data-speaking', 'true');
    await expect(page.getByTestId('listen')).toContainText('ನಿಲ್ಲಿಸಿ', { useInnerText: true });
    await page.getByTestId('listen').click();
    await expect(page.getByTestId('listen')).not.toHaveAttribute('data-speaking', 'true');
  });

  test('falls back to English and says so when the device has no Kannada voice', async ({ page }) => {
    await stubSpeech(page, [{ lang: 'en-IN', name: 'Rishi' }]);
    await page.goto(`/v/${fx().active}?lang=kn`);
    await page.getByTestId('listen').click();
    const said = await spoken(page);
    expect(said[0]).toMatchObject({ lang: 'en-IN', voice: 'Rishi' });
    expect(said[0]!.text).toContain('Kollegal');
    await expect(page.getByTestId('listen-note')).toContainText('ಕನ್ನಡ ಧ್ವನಿ ಇಲ್ಲ', { useInnerText: true });
  });

  test('reads English in English', async ({ page }) => {
    await stubSpeech(page, [{ lang: 'en-IN', name: 'Rishi' }, { lang: 'kn-IN', name: 'Kannada' }]);
    await page.goto(`/v/${fx().active}?lang=en`);
    await page.getByTestId('listen').click();
    expect((await spoken(page))[0]).toMatchObject({ lang: 'en-IN', voice: 'Rishi' });
  });
});

test.describe('Dispute report', () => {
  test('a court-stay report with a phone number switches the page to DISPUTE_HOLD', async ({ page }, info) => {
    const code = spare(info, 0);
    await page.goto(`/v/${code}`);
    await page.getByTestId('report').click();
    const modal = page.getByTestId('dispute-modal');
    await expect(modal).toBeVisible();
    await page.getByTestId('dispute-submit').click();
    await expect(page.getByTestId('dispute-error')).toHaveText('Choose what is wrong.', { useInnerText: true });
    await page.getByTestId('reason-COURT_STAY').check();
    await page.getByTestId('dispute-phone').fill('12345');
    await page.getByTestId('dispute-submit').click();
    await expect(page.getByTestId('dispute-error')).toHaveText('Enter a 10-digit Indian mobile number.', { useInnerText: true });
    await page.getByTestId('dispute-notes').fill('O.S. 412/2026 pending at Kollegal civil court');
    await page.getByTestId('dispute-phone').fill('98765 43210');
    await page.getByTestId('dispute-submit').click();
    await expect(page.getByTestId('status-banner')).toHaveAttribute('data-status', 'DISPUTE_HOLD');
    await expect(page.getByTestId('status-banner')).toContainText('Under review', { useInnerText: true });
    await expect(page.getByTestId('toast')).toContainText('The listing is now on hold', { useInnerText: true });
    await expect(page.getByTestId('checks')).toHaveCount(0);
    await expect(page.getByTestId('open-app')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('Records verified', { useInnerText: true });
    expect((await page.request.get(`/api/v1/public/v/${code}`).then((r) => r.json())).status).toBe('DISPUTE_HOLD');
  });

  test('a report in Kannada without a phone number is recorded but does not hold the listing', async ({ page }, info) => {
    const code = spare(info, 1);
    await page.goto(`/v/${code}?lang=kn`);
    await page.getByTestId('report').click();
    await page.getByTestId('reason-OTHER').check();
    await page.getByTestId('dispute-submit').click();
    await expect(page.getByTestId('toast')).toContainText('ನಿಮ್ಮ ವರದಿಯನ್ನು ದಾಖಲಿಸಲಾಗಿದೆ', { useInnerText: true });
    await expect(page.getByTestId('dispute-modal')).not.toBeVisible();
    await expect(page.getByTestId('status-banner')).toHaveAttribute('data-status', 'ACTIVE');
  });

  test('when the network drops, the report is not lost silently', async ({ page, context }, info) => {
    const code = spare(info, 2);
    await page.goto(`/v/${code}`);
    await page.getByTestId('report').click();
    await page.getByTestId('reason-WRONG_BOUNDARY').check();
    await context.setOffline(true);
    await page.getByTestId('dispute-submit').click();
    await expect(page.getByTestId('dispute-error')).toHaveText('Could not send the report. Please check the details and try again.', { useInnerText: true });
    await expect(page.getByTestId('dispute-modal')).toBeVisible();
    await context.setOffline(false);
    await page.getByTestId('dispute-submit').click();
    await expect(page.getByTestId('toast')).toContainText('Your report has been recorded', { useInnerText: true });
  });

  test('a server error keeps the modal open with a message', async ({ page }, info) => {
    const code = spare(info, 3);
    await page.route('**/dispute', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"INTERNAL_ERROR"}' }));
    await page.goto(`/v/${code}`);
    await page.getByTestId('report').click();
    await page.getByTestId('reason-OTHER').check();
    await page.getByTestId('dispute-submit').click();
    await expect(page.getByTestId('dispute-error')).toContainText('Could not send the report', { useInnerText: true });
    await expect(page.getByTestId('status-banner')).toHaveAttribute('data-status', 'ACTIVE');
  });

  test('a listing already on hold shows the warning and no green checks', async ({ page }) => {
    await page.goto(`/v/${fx().held}`);
    await expect(page.getByTestId('status-banner')).toHaveAttribute('data-status', 'DISPUTE_HOLD');
    await expect(page.getByTestId('status-banner')).toContainText('Do not pay any advance', { useInnerText: true });
    await expect(page.getByTestId('checks')).toHaveCount(0);
    await expect(page.getByTestId('report')).toBeVisible();
  });
});

test.describe('Expired and revoked passes', () => {
  for (const [name, status, heading] of [
    ['expired', 'EXPIRED', 'This verification has expired'],
    ['revoked', 'REVOKED', 'This verification is no longer valid'],
  ] as const) {
    test(`${status} shows the no-longer-valid banner and hides the checks`, async ({ page }) => {
      await page.goto(`/v/${fx()[name]}`);
      const banner = page.getByTestId('status-banner');
      await expect(banner).toHaveAttribute('data-status', status);
      await expect(banner).toContainText(heading, { useInnerText: true });
      await expect(banner).toContainText('Ask the seller for a fresh BhoomiProof check', { useInnerText: true });
      await expect(page.getByTestId('checks')).toHaveCount(0);
      await expect(page.getByTestId('silhouette')).toHaveCount(0);
      await expect(page.getByTestId('open-app')).toHaveCount(0);
      await expect(page.getByTestId('report')).toHaveCount(0);
      await expect(page.getByTestId('verified-at')).toContainText('IST', { useInnerText: true });
      await expect(page.getByTestId('disclaimer')).toBeVisible();
      await page.getByTestId('lang-kn').click();
      await expect(banner).toContainText(status === 'EXPIRED' ? 'ಅವಧಿ ಮುಗಿದಿದೆ' : 'ಇನ್ನು ಮಾನ್ಯವಲ್ಲ', { useInnerText: true });
    });
  }

  test('an unknown code shows a friendly not-found page', async ({ page }) => {
    const res = await page.goto('/v/ZZZZZZZZ');
    expect(res!.status()).toBe(404);
    await expect(page.getByTestId('not-found')).toContainText('Verification not found', { useInnerText: true });
  });
});
