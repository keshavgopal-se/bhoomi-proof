# BhoomiProof — backend, public page and mobile app (Milestones 1–5)

**BhoomiProof** (`https://bhoomiproof.in`) is an offline-first, geo-verified land due-diligence and
seller-marketing platform for Karnataka.

> **Not a government service.** BhoomiProof is an independent private platform. It is not affiliated
> with, endorsed by, or operated by the Government of Karnataka, the Revenue Department, Bhoomi,
> Dishaank, Kaveri, K-GIS, ISRO or any government body. Every verification is a point-in-time
> digital record snapshot, not a legal title guarantee.

Full specification: [`docs/land_verification_blueprint.md`](docs/land_verification_blueprint.md).
Decisions, deviations and UAT walkthroughs: [`docs/milestone-1-notes.md`](docs/milestone-1-notes.md),
[`docs/milestone-2-notes.md`](docs/milestone-2-notes.md), [`docs/milestone-3-notes.md`](docs/milestone-3-notes.md),
[`docs/milestone-4-notes.md`](docs/milestone-4-notes.md).
Data-source roadmap (signed PDF upload + aggregators, then direct API Setu): [`docs/data-acquisition-plan.md`](docs/data-acquisition-plan.md).

## Stack

Node.js 20+ / TypeScript, Fastify 5, PostgreSQL 15 + PostGIS 3.5, Redis 7, Vitest + Supertest.
Milestone 2 adds `jose` (ES256), Razorpay Orders API, `@napi-rs/canvas` (Skia + HarfBuzz shaping),
`qrcode`, and the OFL Noto Sans / Noto Sans Kannada fonts.

## What Milestone 1 contains

| Area | Where |
| --- | --- |
| Docker Compose (PostGIS + Redis) | `docker-compose.yml` |
| Blueprint schema (verbatim) + guards, worker columns, reference layers | `migrations/001`–`003` |
| `validate_plot_capture()` (SINGLE_POINT + PERIMETER_WALK) | `migrations/004_validate_plot_capture.sql` |
| State Geo-Fence + `LandRecordProvider` (`KarnatakaBhoomiProvider` / `UnsupportedStateProvider`) | `src/domain/landRecordProvider.ts`, `src/spatial/capture.ts` |
| Mock Karnataka boundary + mock Kollegal cadastral / K-GIS layers | `seeds/` |
| Mock Dishaank / Bhoomi / Kaveri / ISRO VEDAS adapters + outage toggle | `src/ingestion/adapters/`, `src/ingestion/outage.ts` |
| PTCL / grant / litigation keyword engine (Kannada + English) | `src/domain/ptcl.ts` |
| K-GIS road frontage + eco-buffer audit | `src/spatial/kgis.ts` |
| `FOR UPDATE SKIP LOCKED` worker, 1m→5m→15m→30m→60m backoff (48h), Redis circuit breaker | `src/ingestion/worker.ts`, `backoff.ts`, `circuitBreaker.ts` |
| Snapshot sealing (SHA-256), append-only history, refresh versioning | `src/ingestion/apply.ts`, `src/services/plotService.ts` |
| `en` / `kn` dictionaries, IST timestamp + bilingual disclaimer | `src/i18n/`, `src/domain/disclaimer.ts` |

### API (Milestone 1)

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/v1/plots/submit` | Geo-Fence → cadastral lock → `validate_plot_capture()` → 4 ingestion jobs. `202` (new) / `200` (idempotent replay of the same `client_capture_uuid`). |
| `GET` | `/api/v1/plots/{plot_id}/status?lang=kn\|en` | Per-source sync badges, lock result, flags, IST timestamp + disclaimer. |
| `GET` | `/api/v1/plots/{plot_id}/snapshots` | Immutable snapshot history (owner / admin only). |
| `POST` | `/api/v1/plots/{plot_id}/refresh` | Spend a pass credit (or a free preview refresh), bump `snapshot_version`, re-queue checks. |
| `GET` | `/api/v1/geo/capabilities?lat=&lng=` | State capability matrix for a location. |
| dev | `/api/v1/dev/login`, `/api/v1/dev/outages[/:source]`, `/api/v1/dev/jobs/run-now`, `/api/v1/dev/circuits/reset` | Only when `ENABLE_DEV_ENDPOINTS=true` and `NODE_ENV≠production`. Outage / jobs / circuits need an `ADMIN` token. |

## What Milestone 2 adds

| Area | Where |
| --- | --- |
| Payments, passes, render jobs, KYC audit tables | `migrations/005_payments_tokens_kyc_adkit.sql` |
| Tier catalog (base + 18% GST, paise) | `src/domain/pricing.ts` |
| Payment Gate Guards → Razorpay order; HMAC-SHA256 webhook (raw bytes, timing-safe, event-id dedupe) | `src/services/passService.ts`, `src/payments/razorpay.ts` |
| CSPRNG Base62 `short_code`, ES256 verification JWT bound to the snapshot SHA-256, JWKS | `src/domain/shortCode.ts`, `src/tokens/verificationJwt.ts` |
| DigiLocker (mock) OAuth state + Kannada→Latin transliteration + Jaro-Winkler owner match | `src/services/kycService.ts`, `src/kyc/` |
| Instagram ad kit: Feed 1080×1350 + Story 1080×1920, English + Kannada, QR, disclaimer | `src/adkit/renderer.ts`, `src/adkit/worker.ts`, `src/adkit/storage.ts` |

### API (Milestone 2)

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/v1/plots/{plot_id}/consent` | Records DPDP consent (needed before payment). |
| `POST` | `/api/v1/passes/order` | `{plot_id, tier_code}`. `422 PAYMENT_GATE_BLOCKED` lists `blocking_reasons`; `201` new order, `200` reused pending order. |
| `GET` | `/api/v1/passes/{pass_id}` | Status, `short_code`, public/QR URLs, JWT, proof id, ad kit URLs. |
| `POST` | `/api/v1/webhooks/razorpay` | `payment.captured`, `payment.failed`, `refund.processed`. `400 INVALID_SIGNATURE` on a bad HMAC. |
| `POST` | `/api/v1/kyc/digilocker/start`, `/callback` | Signed 10-minute OAuth state; mock codes `mock:<Name>\|<care_of>`, `mock-invalid`, `mock-down`. |
| `GET` | `/.well-known/jwks.json` | Public ES256 key for offline verification of pass JWTs. |
| `GET` | `/cdn/adkit/{short_code}/v{n}-{feed\|story}-{en\|kn}.png` | Local stand-in for the CDN. |
| dev | `/api/v1/dev/razorpay/simulate`, `/api/v1/dev/adkit/run-now` | Admin only: deliver a correctly signed webhook; render queued ad kits now. |

## What Milestone 5 adds

Sentinel-2 cloudless imagery in offline field packs, online Esri / EOX satellite layers with attribution, the MSG91 SMS OTP adapter (mock `123456` stays the dev default), a compass on the capture, photo and map screens, chakbandi (direction-facing) boundary sides, and photos tagged with GPS, altitude and compass direction (EXIF for the owner, stripped for buyers). Details and UAT: [`docs/milestone-5-notes.md`](docs/milestone-5-notes.md).

## What Milestone 4 adds

The offline-first app in [`mobile/`](mobile) (Expo, Android / iOS / web): phone OTP sign-in (mock code
`123456`), Perimeter Walk and Single-Point Pin capture with a live 5 m boundary vibration, an encrypted
SQLCipher / IndexedDB outbox with Wi-Fi background sync, offline `.fieldpack` maps (PMTiles) with an
on-device ES256 badge check, geo-locked photos, FLAG_SECURE + watermarked reports, Path A signed PDF
upload (`POST /api/v1/plots/{plot_id}/upload-official-docs`), and buyer leads, chat and site visits.
`DEV_DYNAMIC_PLOT_FALLBACK=true` wraps a mock cadastral boundary around any real walk in Karnataka for
field testing. Details and UAT: [`docs/milestone-4-notes.md`](docs/milestone-4-notes.md).

```bash
(cd mobile && npm install)             # once
npm run docs:fixtures                  # sample signed PDFs in uat/official-docs/
npm run test:e2e                       # builds the app's web version, then Playwright on 3 devices
npm run uat:m4                         # with npm run dev running (DEV_DYNAMIC_PLOT_FALLBACK=true)
```

## What Milestone 3 adds

The public verification page buyers reach from the QR code: `GET /v/{short_code}`, server-rendered,
mobile-first, with the `ಕನ್ನಡ | EN` toggle, capture-mode disclosure, IST timestamp and bilingual
disclaimer, `ವಿವರ ಕೇಳಿ` read-aloud, the dispute modal (`DISPUTE_HOLD`), expired/revoked states and the
"open in app" deep link. JSON twin at `GET /api/v1/public/v/{short_code}`, disputes at
`POST /api/v1/public/v/{short_code}/dispute`, admin review at `/api/v1/admin/disputes`. Details,
decisions and the UAT walkthrough: [`docs/milestone-3-notes.md`](docs/milestone-3-notes.md).

```bash
npx playwright install chromium webkit   # once
npm run test:e2e                         # E2E on desktop Chrome, Pixel 7, iPhone 14 (WebKit)
npm run uat:m3                           # with npm run dev running: one listing in every public state
```

## Run it

```bash
cp .env.example .env            # once
npm install                     # once
docker compose up -d --wait     # PostgreSQL 15 + PostGIS 3.5 on :5432, Redis 7 on :6379
npm run db:setup                # migrations + mock seed data (re-runnable)
npm test                        # unit + integration tests (uses database bhoomiproof_test, Redis db 15)
npm run dev                     # API + in-process worker on http://localhost:8080
```

`npm run worker` runs a standalone worker (set `WORKER_ENABLED=false` for the API process if you do).

The tests recreate the `bhoomiproof_test` database on every run and never touch `bhoomiproof`.

## Milestone 2 UAT

With `npm run dev` running: `npm run uat:m2`. Full walkthrough in
[`docs/milestone-2-notes.md`](docs/milestone-2-notes.md).

## Milestone 1 UAT

With the API running (`npm run dev`), either run the scripted walkthrough:

```bash
npm run uat
```

…or step through manually with curl — see [`docs/milestone-1-notes.md`](docs/milestone-1-notes.md#uat-walkthrough).

## Mock data layout (synthetic Kollegal village)

Metres east (x) / north (y) of a local origin at lng 77.1050, lat 12.1500 (EPSG:32643):

| Survey | Extent (x, y) | Purpose |
| --- | --- | --- |
| 483/1 | -100..0, 0..80 | neighbour hissa |
| **483/2** | 0..100, 0..80 | main UAT plot, clean RTC, village road 2 m south |
| 484 | 100..220, 0..80 | east neighbour (spillover target) |
| 485 | 0..220, 80..160 | RTC extent ~15% off → `AREA_VARIANCE_NOTED` warning, pass allowed |
| 486 | 220..300, 0..80 | RTC extent ~21% off → `MISMATCH`, pass blocked |
| 512 | 300..420, 0..120 | joint holding, RTC Hissa 1/2/3, no 11E polygons → un-phodied |
| 601 | -100..0, -150..-60 | Darkhast + PTCL → `HIGH_RISK_GRANT`, landlocked 58 m |
| 602 | 0..100, -150..-60 | bank loan + O.S. stay → `ACTIVE_LIEN_OR_STAY`, lake buffer |

The Karnataka state outline in `seeds/001` is a **hand-simplified approximation** (±5–15 km at the
borders), approved for development through Milestones 1–4.
**TODO(prod):** swap in the official K-GIS Karnataka state boundary GeoJSON before production,
especially for border taluks like Kollegal.
