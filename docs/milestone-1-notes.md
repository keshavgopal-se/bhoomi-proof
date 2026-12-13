# Milestone 1 — notes, decisions and UAT walkthrough

## Decisions and deviations from the blueprint

1. **Backend stack:** Node.js / TypeScript (Fastify) — one of the two stacks the blueprint allows. Tests use Vitest + Supertest as §12.1 lists for Node.
2. **`validate_plot_capture()` fixes** (signature and return shape unchanged, each fix has a test):
   - A pin *outside* the official polygon but within 5 m of its edge returned `LOCKED_SINGLE_POINT` in the draft, because the edge guard also required `ST_Contains`. §5 says any pin < 5.0 m from the boundary is `EDGE_AMBIGUOUS_PIN`, so the guard now applies on both sides of the edge.
   - A zero-area walk made `encroachment / NULL` evaluate to `NULL`, which skipped the block test and returned `LOCKED_ALIGNED`. It now raises `WALKED_GEOM_ZERO_AREA`.
   - Unknown capture modes silently ran the perimeter path; they now raise.
3. **When the lock is computed:** `submit` computes a *preliminary* lock synchronously from the cached Dishaank layer (as §11 requires). The RTC area and the un-phodied fact only exist after the `BHOOMI` job, which re-runs `validate_plot_capture()` with them. So an un-phodied plot shows `LOCKED_ALIGNED` / `LOCKED_SINGLE_POINT` for the few seconds before Bhoomi answers, then `PARTIAL_UNPHODIED_HISSA`. `EDGE_AMBIGUOUS_PIN` and `BLOCKED_ENCROACHMENT` can never be upgraded by later data.
4. **RTC area vs Dishaank area** (decided 13-Dec-2026): §5's SQL never returns a status for an area mismatch, so it is a flag, not a lock status. Variance ≤ 5% → `rtc_match_flag = MATCHED`. 5–20% → `AREA_VARIANCE_NOTED`, a warning badge that shows both the RTC extent and the Dishaank map area; the pass is still allowed (Kharab deductions, historical digitisation skew). Above 20% → `MISMATCH`, which blocks the pass (`pass_eligibility.blocking_reasons` includes `AREA_VARIANCE_ABOVE_20_PCT`; Milestone 2's order endpoint enforces it). The status response carries the numbers in `area_check`.
5. **Un-phodied rule:** RTC lists more than one hissa / joint holding on the survey **and** Dishaank has no 11E/Phodi polygon for the claimed hissa. The area check then compares the parent polygon with the parent survey's total RTC extent.
6. **PTCL engine is deliberately conservative:** any keyword hit flags, even "loan closed". A grant/PTCL hit outranks a lien/stay in `ptcl_grant_flag`; every match is kept in the gated payload. Kannada text is NFC-normalised and zero-width joiners removed before matching.
7. **Retry window vs `max_attempts`:** the schema default is 12 attempts (~8 h on the spec schedule) but §6.2 says retry up to 48 h. Jobs are inserted with `max_attempts = 52` (what fits in 48 h) and also stop when the next retry would land after 48 h. Both are configurable (`RETRY_BACKOFF_SECONDS`, `RETRY_WINDOW_HOURS`).
8. **`overall_sync_status = 'FAILED'`** was added to the blueprint's three values, so a permanent failure (404 from a portal, or 48 h of 5xx) does not look "in progress" forever. A refresh can recover it.
9. **Circuit breaker:** 5 consecutive 5xx/timeouts on a source → `circuit:{source}:open` for 600 s. While open the worker does not call the portal and pushes the job past the window without spending an attempt. After expiry one trial call is made; a failure re-opens it immediately, a success resets it. 4xx responses do not count against the portal.
10. **Out-of-state submit:** returns `422 STATE_NOT_SUPPORTED` with the bilingual banner, the outside-KA capability matrix (`paid_listing_pass_enabled: false`) and, for a walk, the GPS area measurement. Nothing is stored. `UnsupportedStateProvider.assertPassPurchasable()` is the guard Milestone 2's `POST /passes/order` will call.
11. **Refresh credits before Milestone 2:** with an `ACTIVE` pass, a refresh spends one `refresh_credits_remaining` (402 + ₹99 add-on hint at zero). With no pass yet, 3 free preview refreshes per plot per day. The `short_code` lives on `listing_passes` and is never touched by a refresh.
12. **Snapshots:** every time all four sources succeed, the snapshot is hashed (SHA-256 over canonical JSON of the public summary + gated payload) and appended to `plot_snapshot_history`. A trigger makes that table append-only. The public summary never includes owner names, survey numbers or coordinates.
13. **Auth:** Milestone 1 uses HS256 session tokens minted by a dev-only login. Phone OTP login is not in any of the four milestones; we need to decide when to build it.
14. **Mock data:** the Karnataka outline is an approximation (±5–15 km at borders), approved for development through Milestones 1–4. **TODO(prod):** swap in the official K-GIS Karnataka state boundary GeoJSON before production (most important for border taluks like Kollegal). The Kollegal parcels, RTC entries, EC rows and ISRO numbers are synthetic.
15. **PostGIS image:** `postgis/postgis` is amd64-only, so Compose defaults to the multi-arch `imresamu/postgis:15-3.5` (published by a docker-postgis maintainer). Override with `POSTGIS_IMAGE=postgis/postgis:15-3.5`.
16. **Playwright:** Milestone 1 has no web or client-side surface, so there is no Playwright suite yet. It starts with the public verification page in Milestone 3.

## UAT walkthrough

Start everything first (from the repo root):

```bash
docker compose up -d --wait
npm run db:setup
npm test
npm run dev
```

In a second terminal, the quickest route is the scripted walkthrough, which runs steps 2–7 below and prints PASS/FAIL for each:

```bash
npm run uat
```

To do it by hand with curl, generate request bodies with real coordinates and get tokens:

```bash
npm run uat -- fixtures
```

```bash
export OWNER=$(curl -s -X POST localhost:8080/api/v1/dev/login -H 'content-type: application/json' -d '{"phone_e164":"+919900000001","role":"OWNER"}' | jq -r .token)
```

```bash
export ADMIN=$(curl -s -X POST localhost:8080/api/v1/dev/login -H 'content-type: application/json' -d '{"phone_e164":"+919900000002","role":"ADMIN"}' | jq -r .token)
```

Helper used below (paste into the shell):

```bash
submit() { curl -s -X POST localhost:8080/api/v1/plots/submit -H "authorization: Bearer $OWNER" -H 'content-type: application/json' -d @"uat/$1.json"; }
```

Re-run `npm run uat -- fixtures` whenever you want fresh plots: re-sending the same file is an idempotent replay and returns the same plot with HTTP 200.

1. **Tests:** `npm test` → `Tests 125 passed`.
2. **Tamil Nadu pin (Coimbatore):** `submit 1_out_of_state_tamil_nadu | jq` → HTTP 422, `error: STATE_NOT_SUPPORTED`, `capabilities.paid_listing_pass_enabled: false`, English + Kannada banners. Also try `curl -s 'localhost:8080/api/v1/geo/capabilities?lat=11.0168&lng=76.9558' | jq`.
3. **Single-Point Pin on Kollegal 483/2:** `submit 2a_single_point_483_2_centre | jq .boundary` → `LOCKED_SINGLE_POINT` with the "Physical Fence Walk Not Performed" disclosure. Then `submit 2b_single_point_483_2_edge_2m | jq .boundary` → `EDGE_AMBIGUOUS_PIN`, "Move 10m Inward", `overlapping_survey_numbers: ["484"]`.
4. **Clean Perimeter Walk on 483/2:** `export P=$(submit 3_perimeter_walk_483_2_clean | jq -r .plot_id)`, wait ~3 s, then `curl -s localhost:8080/api/v1/plots/$P/status -H "authorization: Bearer $OWNER" | jq '{lock: .boundary.lock_status, overall: .overall_sync_status, verified: .verified_at_ist, flags}'` → `LOCKED_ALIGNED`, `COMPLETE`, `rtc_match_flag MATCHED`, `DIRECT_ROAD_ACCESS`. Add `?lang=kn` to see Kannada labels and the Kannada disclaimer.
5. **>10% spillover into 484:** `submit 4_perimeter_walk_spill_into_484 | jq .boundary` → `BLOCKED_ENCROACHMENT`, `encroachment_pct` ≈ 16, `overlapping_survey_numbers: ["484"]`, `pass_eligible_lock: false`.
6. **Un-phodied joint survey 512 / Hissa 2:** `export U=$(submit 5_unphodied_survey_512_hissa_2 | jq -r .plot_id)`, wait ~3 s, then check status as in step 4 → `PARTIAL_UNPHODIED_HISSA` with the amber "Parent Survey Verified — Internal Hissa Split Un-Phodied (11E Sketch / Phodi Pending)" disclosure.
7. **Bhoomi 503 outage, retry, refresh:**
   - Turn the outage on: `curl -s -X PUT localhost:8080/api/v1/dev/outages/BHOOMI -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' -d '{"mode":"HTTP_503"}'`
   - `export R=$(submit 6_outage_retry_refresh_483_2 | jq -r .plot_id)`, wait ~3 s, then `curl -s localhost:8080/api/v1/plots/$R/status -H "authorization: Bearer $OWNER" | jq '{overall: .overall_sync_status, bhoomi: .sources.BHOOMI}'` → `PARTIAL_RETRYING`, Bhoomi `QUEUED_SERVER_BUSY` ("Govt Server Busy — Auto-Retrying"), `next_retry_at` one minute out.
   - Turn the outage off: same PUT with `{"mode":"NONE"}`. Either wait for the scheduled retry (1 min, then 5 min…) or skip the wait with `curl -s -X POST localhost:8080/api/v1/dev/jobs/run-now -H "authorization: Bearer $ADMIN"`. Status → `COMPLETE`, `snapshot_version: 1`.
   - Refresh: `curl -s -X POST localhost:8080/api/v1/plots/$R/refresh -H "authorization: Bearer $OWNER" | jq` → 202, `snapshot_version: 2`. After ~3 s, `curl -s localhost:8080/api/v1/plots/$R/snapshots -H "authorization: Bearer $OWNER" | jq '.snapshots[] | {snapshot_version, snapshot_sha256}'` → versions 1 and 2 with different hashes.
   - Optional circuit breaker check: leave the outage on and call `run-now` 5 times; `curl -s localhost:8080/api/v1/dev/outages -H "authorization: Bearer $ADMIN" | jq .circuits.BHOOMI` shows `open: true` for 10 minutes. Reset with `POST /api/v1/dev/circuits/reset`.
