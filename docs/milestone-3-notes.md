# Milestone 3 — notes, decisions and UAT walkthrough

Scope (blueprint §Milestone 3): the public verification page at `/v/{short_code}` with the
`ಕನ್ನಡ | EN` toggle, capture-mode disclosure, `verified_at` IST timestamp with the bilingual
disclaimer, `ವಿವರ ಕೇಳಿ` read-aloud, the dispute modal (`DISPUTE_HOLD`), the deferred deep-link
button, and a Playwright E2E suite.

## What was built

| Area | Where |
| --- | --- |
| Disputes, hold timestamp, event types | `migrations/006_public_page_disputes.sql` |
| Public-safe view, disputes, admin resolve, attribution events | `src/services/publicService.ts` |
| Server-rendered page + small inline script (toggle, read-aloud, dispute modal) | `src/web/publicPage.ts` |
| Routes | `src/app.ts` (Milestone 3 section) |
| Page strings, English + Kannada | `src/i18n/en.json`, `src/i18n/kn.json` |
| Backend tests (33 new) | `tests/integration/publicPage.test.ts`, `tests/unit/publicPage.test.ts` |
| Playwright suite (19 specs × 3 devices = 57 runs) | `e2e/`, `playwright.config.ts` |
| UAT helper / E2E fixtures | `src/scripts/uatM3.ts` (`npm run uat:m3`) |

### API

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/v/{short_code}` | The page. `?lang=kn\|en`, else the saved `bp_lang` cookie, else a `kn`/`kn-IN` browser. `?src=ig_feed\|ig_story` is logged as `QR_SCAN`, anything else as `PUBLIC_WEB_VIEW`. 404 page for unknown codes. |
| `GET` | `/api/v1/public/v/{short_code}` | Same data as JSON (blueprint §11). |
| `POST` | `/api/v1/public/v/{short_code}/dispute` | `{reason_code, notes?, reporter_phone?}`. Returns `{status, placed_hold}`. `409 PASS_NOT_ACTIVE` once expired/revoked. 5 per hour per IP. |
| `GET` | `/open/{short_code}` | Deferred deep link: logs `APP_DEEP_LINK`, then redirects to `APP_STORE_URL` with `referrer=bp_code={short_code}`; until the app exists it shows an "app coming soon" page. |
| `GET` | `/api/v1/admin/disputes?status=OPEN` | Admin queue (reporter phone visible to admins only). |
| `POST` | `/api/v1/admin/disputes/{id}/resolve` | `{outcome: RESOLVED_VALID \| REVOKED_CONFIRMED}`. |
| `GET` | `/static/fonts/kn-400.ttf`, `kn-700.ttf` | Noto Sans Kannada, cached for a year, only downloaded when Kannada is on screen. |

## Decisions and deviations — please confirm

1. **Lightweight server-rendered page instead of Next.js.** The blueprint allows "Next.js /
   Lightweight SSR". The page is rendered by the existing Fastify API: one HTML response, no
   framework, no third-party requests, a strict nonce Content-Security-Policy. It loads in well under a
   second (checked by the E2E suite) and adds no new service to deploy. The mobile app in Milestone 4
   doesn't depend on this choice.
2. **When a dispute puts a listing on hold.** The blueprint says a *supported* dispute holds the pass
   at once. I defined "supported" as: reason is court case / stay / loan, seller not the owner, or wrong
   boundary, **and** the reporter leaves a valid Indian mobile number (so an admin can follow up). A
   report with reason "Something else", or without a number, is recorded but does not hold the
   listing, unless **3 different people** report the same listing within 7 days. Reporters are told
   their number is never shown publicly.
3. **A held, expired or revoked page hides all checks**, not only the green badge, so a buyer never
   sees old green ticks on a listing that's no longer current. The place, capture method, timestamp,
   proof ID and disclaimer stay visible.
4. **ವಿವರ ಕೇಳಿ uses the phone's own `kn-IN` voice.** If the phone has no Kannada voice (common on
   older Android and on desktop), the page says so and reads the English summary instead. The
   blueprint's alternative, a cached server-side neural Kannada MP3, needs a TTS provider (for example
   Google Cloud TTS or Bhashini). Tell me which one, and I'll add it.
5. **Public data.** As in blueprint §9.2: village, hobli, taluk and district in both scripts; no
   survey/hissa number, owner names, coordinates, ids or JWT. The boundary is a blurred outline scaled
   to a box, so it has no position and no neighbours. The E2E suite checks the HTML, the JSON and
   every network response for leaks.
6. **Both disclaimers are always shown**, the current language first. The toggle switches everything
   else instantly, without reloading the page, and remembers the choice (URL, localStorage and a cookie).
7. **Deep link.** "Inspect Full Survey Map & Contact Seller in App" goes to `/open/{code}`. Once
   `APP_STORE_URL` is set (Milestone 4), it redirects to the store with the code in the Play Install
   Referrer, so the app can open the same listing after install.
8. **Admin review is API-only for now** (list and resolve). Clearing a hold returns the pass to
   ACTIVE, or EXPIRED if its time ran out during the hold. Confirming revokes it.
9. **Kannada copy** for the new page was written by me. Please have a native speaker read it once
   (all strings are in `src/i18n/kn.json`, keys `page.*`, `status.*`, `dispute.*`, `open.*`).

## Run it

```bash
docker compose up -d --wait
npm install
npx playwright install chromium webkit   # once
npm run db:setup
npm test                                  # 247 unit + integration tests
npx playwright test                       # 57 E2E runs (desktop Chrome, Pixel 7, iPhone 14 / WebKit)
```

`npx playwright test` starts its own API on :8181 with its own database (`bhoomiproof_e2e`) and
Redis DB 14, so it never touches your dev data. Report: `npx playwright show-report`.

## UAT walkthrough

1. **E2E suite.** `npx playwright test` → `57 passed`.
2. **Create one listing in every state.** With `npm run dev` running: `npm run uat:m3`. It prints a
   link for each: ACTIVE (walk + owner verified), ACTIVE (single-point pin), EXPIRED, REVOKED,
   DISPUTE_HOLD, and a spare ACTIVE one for your own dispute test.
3. **On your phone.** Connect it to the same Wi-Fi as the Mac and get the Mac's address with
   `ipconfig getifaddr en0`. Open `http://<that address>:8080/v/<code>` from step 2. Check that it
   loads in under a second and that `ಕನ್ನಡ | EN` switches instantly and stays after a reload.
   To scan a real QR code instead: set `PUBLIC_BASE_URL=http://<that address>:8080` in `.env`,
   restart `npm run dev`, run `npm run uat:m3` again, and scan the Feed PNG of the new ACTIVE pass
   (its URLs are in `GET /api/v1/passes/{pass_id}`).
4. **Privacy.** On the ACTIVE page, check that the owner's name, the survey number (483/2) and the
   exact location appear nowhere, while the status pills do.
5. **Dispute.** On the spare ACTIVE link, tap "Report Incorrect Info / Dispute Listing", pick "There
   is a court case, stay order or loan", enter any 10-digit mobile number and submit. The page should
   switch to the amber "Under review" state with no green checks.
6. **Expired / revoked.** Open those two links: grey banner, no checks, no buttons except read-aloud.
7. **Optional: clear the hold as admin.**

   ```bash
   ADMIN=$(curl -s localhost:8080/api/v1/dev/login -H 'content-type: application/json' \
     -d '{"phone_e164":"+919900000002","role":"ADMIN"}' | sed -E 's/.*"token":"([^"]+)".*/\1/')
   curl -s localhost:8080/api/v1/admin/disputes -H "authorization: Bearer $ADMIN"
   curl -s -X POST localhost:8080/api/v1/admin/disputes/<dispute_id>/resolve \
     -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' -d '{"outcome":"RESOLVED_VALID"}'
   ```
