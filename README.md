# BhoomiProof — backend (Milestone 1)

**BhoomiProof** (`https://bhoomiproof.in`) is an offline-first, geo-verified land due-diligence and
seller-marketing platform for Karnataka.

> **Not a government service.** BhoomiProof is an independent private platform. It is not affiliated
> with, endorsed by, or operated by the Government of Karnataka, the Revenue Department, Bhoomi,
> Dishaank, Kaveri, K-GIS, ISRO or any government body. Every verification is a point-in-time
> digital record snapshot, not a legal title guarantee.

Full specification: [`docs/land_verification_blueprint.md`](docs/land_verification_blueprint.md).
Milestone 1 decisions and deviations: [`docs/milestone-1-notes.md`](docs/milestone-1-notes.md).

## Stack

Node.js 20+ / TypeScript, Fastify 5, PostgreSQL 15 + PostGIS 3.5, Redis 7, Vitest + Supertest.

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

## Run it

```bash
cp .env.example .env            # once
npm install                     # once
docker compose up -d --wait     # PostgreSQL 15 + PostGIS 3.5 on :5432, Redis 7 on :6379
npm run db:setup                # migrations + mock seed data (re-runnable)
npm test                        # 125 unit + integration tests (uses database bhoomiproof_test, Redis db 15)
npm run dev                     # API + in-process worker on http://localhost:8080
```

`npm run worker` runs a standalone worker (set `WORKER_ENABLED=false` for the API process if you do).

The tests recreate the `bhoomiproof_test` database on every run and never touch `bhoomiproof`.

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
