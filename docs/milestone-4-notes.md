# Milestone 4: offline-first mobile app

BhoomiProof is an independent private platform, not affiliated with the Government of Karnataka.

## What was built

### Mobile app (`mobile/`, Expo SDK 58, React Native 0.88)

One codebase for Android, iOS and a web build (the web build is what Playwright drives).

| Area | Android / iOS | Web build |
|---|---|---|
| Sign-in | Phone OTP. The mock provider accepts `123456`, and the screen shows the test code while the API is in test mode. | Same |
| Session, cached reports, outbox | SQLCipher database (expo-sqlite `useSQLCipher`). The random 256-bit key lives in Android Keystore / iOS Keychain (expo-secure-store, this device only). | IndexedDB. Every value is sealed with AES-GCM under a non-extractable WebCrypto key. |
| Sync | Outbox drains in order and is idempotent: client UUIDs for captures, photos and chat. It runs on reconnect, on start, every minute, and from a background task (WorkManager on Android, BGTaskScheduler on iOS, every 15 min or more). Wi-Fi only by default, with a toggle in Settings; "Sync now" overrides it. | Syncs on the `online` event and every minute |
| Capture | Perimeter Walk: live track, area in guntas, 1.5 m point spacing, fixes worse than ±30 m dropped. Single-Point Pin: weighted average of the last 10 fixes. Survey number is pre-filled from the offline parcel cache. DPDP consent checkbox. | Same (navigator.geolocation) |
| 5 m boundary vibration | Signed distance to the official parcel from the offline field pack. Beyond 5 m outside the app gives a vibration pattern plus a red banner, at most once every 3 s. | `navigator.vibrate` (Android Chrome) |
| Field packs | District pack (parcel lookup cache) or a 2 km plot pack. Contents: vector PMTiles z12–19, imagery PMTiles z14–18, GeoJSON overlay with the 5 m buffer, public keys, and the signed report. The SHA-256 is checked after download. Rendered offline with MapLibre Native through `pmtiles://file://…`; the GeoJSON overlay is always drawn as a fallback. | maplibre-gl with a `pmtiles://` protocol reading from IndexedDB |
| Offline badge | ES256 check of the report JWT with `@noble/curves` (pure JS, works in airplane mode). It checks the signature, expiry and snapshot hash. | Same |
| Geo-locked photos | In-app camera only (no gallery). The shutter unlocks only inside the plot + 5 m with GPS ±25 m or better. Photos queue offline, and the server re-checks and burns in the watermark. | `<input capture="environment">` |
| Screenshot protection | FLAG_SECURE on the report screens: Android screenshots, screen recordings and the recents thumbnail come out blank. iOS 13+ blocks screenshots and blurs the app switcher. | Browsers cannot block screenshots. The page blurs when the tab loses focus or is hidden, blocks copy, right-click and print, and shows a per-viewer watermark. |
| Watermark | Seller report before a pass: a red "FREE PREVIEW" diagonal watermark. Buyer report: viewer's masked phone, proof id and time, repeated across the screen. | Same |
| Path A | Upload signed i-RTC, i-MR and Kaveri EC Form 15/16 PDFs. Shows accepted or rejected for each document with the reason and signer, plus the 30-year EC badge. | Same |
| Buyer | Opens from `bhoomiproof://v/{code}`, the `/open/{code}` page link, or a code typed in. Shows the gated report, a message to the seller, chat (queued offline) and a site-visit request. | `/app/v/{code}` |
| Seller | My plots, pass purchase (mock checkout in test mode), lead inbox with unread counts, and analytics (views, leads, visits, sources, 30-day chart). | Same |
| Language | English / ಕನ್ನಡ toggle, saved on the device. | Same |

### Backend additions

- `POST /api/v1/auth/otp/request` and `/verify`, `GET/PATCH /api/v1/me`.
  - Rate limits: 3 codes per number per 10 min, 20 per IP per hour, 5 wrong tries per code.
  - Codes are stored only as HMACs.
  - Production refuses to start with the mock provider.
- `DEV_DYNAMIC_PLOT_FALLBACK=true` (never in production). A walk or pin in Karnataka that hits no seeded parcel gets a mock Dishaank parcel:
  - A walk gets its own walked shape (1.5 m buffer).
  - A pin gets a 60 m square.
  - The village is "Bengaluru Field Test", "Kollegal Field Test" or "Karnataka Field Test", whichever anchor is within 60 km.
  - It also gets a matching mock RTC with the seller's name as khatedar, tagged `[DEV FIELD TEST]`.
  - Seeded Kollegal parcels are never touched.
  - Field-test parcels are visible only to the user who created them.
- `POST /api/v1/plots/{plot_id}/upload-official-docs` (Path A). Each PDF must pass these checks in order:
  1. A valid PAdES/PKCS#7 signature that covers the whole file, with nothing appended.
  2. A signer chained to a trusted CA.
  3. Text that parses.
  4. The right document in the right slot.
  5. District, taluk, village, survey and hissa that match the plot.
  6. RTC from the current year; mutation register of 15 years or more; EC of 15 years or more that ends within 90 days.

  Accepted files switch the plot to `records_source = OFFICIAL_SIGNED_PDF` and re-run the same PTCL, area and EC rules. A 30-year EC earns the badge.
- `POST /api/v1/plots/{id}/media`: geo-locked photos, 5 m buffer, idempotent, 5 per plot, with the watermark burned in on the server.
- Listings and leads:
  - `GET /api/v1/listings/{code}`, which logs `APP_LISTING_VIEW`.
  - Leads, chat, and site visits. A visit on a snapshot older than 7 days auto-refreshes the records.
  - `GET /api/v1/plots/{id}/analytics`.
- `POST /api/v1/fieldpacks/district`, `POST /api/v1/plots/{id}/fieldpack`, `GET /api/v1/fieldpacks/{id}/download`.
- `POST /api/v1/dev/razorpay/mock-checkout`, for test mode only.
- Migration `007_mobile_otp_docs_leads.sql`.

## Tests

| Suite | Command | Result |
|---|---|---|
| Backend unit + integration (Vitest) | `npm test` | All green. The new M4 tests cover OTP, the dynamic fallback, Path A (valid set, scans, edited files, appended bytes, untrusted signer, wrong survey, old RTC, short history, wrong slot, PTCL), media boundary, leads, chat, visits, analytics, mock checkout, field packs (PMTiles and MVT decoded, JWT verified, other users' dev parcels excluded), the PMTiles writer, PDF text parsing, and the app's ES256 and geometry code. |
| Playwright (desktop Chrome, Pixel 7, iPhone 14) | `npm run test:e2e` | All green: the M3 public page plus 10 app flows on each device. The app flows are OTP onboarding, wrong OTP, an offline walk queued encrypted then auto-synced, a pin, district pack lookup plus the 5 m drift vibration, offline plot pack map plus the ES256 badge, watermark guards, the geo-locked photo, Path A, and seller to buyer lead with offline chat and a site visit. |
| Live API checks | `npm run uat:m4` | 16 checks |

## Setup

```bash
npm install
cd mobile && npm install && cd ..
docker compose up -d postgres redis
npm run db:migrate
npm run docs:fixtures
```

`.env` additions are listed in `.env.example` under "Milestone 4". The defaults work for local testing.

## Decisions for you (not blocking M4)

1. **SMS OTP provider.** Only the mock exists. MSG91 or Gupshup need DLT template registration (TRAI). Tell me which one, and I add an adapter behind the same interface.
2. **Satellite imagery for field packs.** Packs currently carry a rendered DEV basemap. Real imagery needs a licensed source that allows offline caching (for example NRSC Bhuvan with permission, or a commercial provider). Set `FIELDPACK_IMAGERY_URL` once you have one.
3. **Real i-RTC, i-MR and EC layouts.** The signature check is real (PKCS#7/PAdES). The text parser reads a DEV template. Send 2–3 real signed PDFs of your own land (redact if you want) so I can fit the parsers to the actual layouts.
4. **Production trust store.** `OFFICIAL_DOC_TRUSTED_CA_PEM` must hold the CCA India root plus the CA that signs Bhoomi and Kaveri PDFs. I take that from the real PDFs in item 3.
5. **Deferred:** video capture, masked calling between buyer and seller, real push notifications (FCM/APNs; it is a logging stub today), and a service worker for full offline reloads of the web build. The Android and iOS apps are fully offline already.
