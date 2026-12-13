# End-to-End Engineering & Product Specification: Geo-Verified Land Due-Diligence & Seller Marketing Platform (V1 — Karnataka Launch)

**Target Audience:** AI Coding Assistant (Claude) & Full-Stack Engineering Team  
**Primary Launch Jurisdiction:** State of Karnataka, India (`KA`) — Pan-India App Store availability with State-Capability Geo-Fence  
**Core Stack:**  
* **Backend:** Java / Spring Boot (or Node.js/TypeScript) + PostgreSQL 15+ with **PostGIS** + Redis (Circuit Breaker & Rate Limiting)  
* **Storage & Media:** AWS S3 / GCS (Encrypted private bucket for raw KYC/media; Public CDN bucket for rendered Instagram ad PNGs & `.fieldpack` tiles)  
* **Payments:** Razorpay Orders & Webhooks (`payment.captured`, `payment.failed`, `refund.processed`)  
* **Mobile App:** Flutter / React Native + **MapLibre GL Native** (`.pmtiles` offline rendering) + Encrypted SQLite Outbox + Native `FLAG_SECURE` / Screen-Capture Guard  
* **Public Verification Web:** Next.js / Lightweight SSR Mobile-First Web (`https://yourdomain.in/v/{short_code}`)  

---

## 1. Product Overview, Scope & Legal Safeguards

### 1.1 Core Value Proposition
A B2B2C offline-first GPS land due-diligence and verifiable seller marketing platform. Landowners and real-estate brokers either capture a **Single-Point GPS Pin** inside the plot or walk the plot's physical perimeter (`PERIMETER_WALK`), lock coordinates against official **Karnataka Dishaank** cadastral polygons, fetch **Bhoomi RTC (Pahani)**, **Kaveri 2.0 Encumbrance (EC)**, **K-GIS Road/Buffer layers**, and **ISRO VEDAS** soil/groundwater analytics, and purchase a time-bound **Verified Listing Pass** via Razorpay.

Unlocking a pass generates:
1. A cryptographically signed, revocable **Public Web Verification Page** (`yourdomain.in/v/{short_code}`) with a `ಕನ್ನಡ | EN` toggle.
2. Un-watermarked **Instagram Ad Graphics** (`4:5` Feed PNG with dynamic QR code + `9:16` Story PNG optimized for Instagram Link Stickers) in English, Kannada, or Bilingual formats.
3. A **Deferred Deep-Link Funnel** bringing high-intent Instagram buyers directly into the mobile app to inspect gated survey maps, multi-year ISRO water trends, and contact the verified seller.

### 1.2 Mandatory Legal Disclaimers, DPDP Compliance & Dispute Controls
* **Point-in-Time Data Snapshot Disclaimer (Bilingual):** Every public verification page, ad graphic, and in-app report MUST display the exact IST timestamp (`verified_at`) and the following notice:
  * **EN:** *"Data-Verified Record Snapshot as of [DD-MMM-YYYY HH:MM IST]. Sourced from official Karnataka Revenue (Bhoomi/Dishaank/Kaveri) and ISRO VEDAS portals at the time shown above. Land records, mutations, loans, or court stays may change after this timestamp. This is a digital record snapshot, not a legal title guarantee."*
  * **KN:** *"[DD-MMM-YYYY HH:MM IST] ರಂದು ಪರಿಶೀಲಿಸಲಾದ ಅಧಿಕೃತ ದಾಖಲೆಗಳ ವರದಿ. ಈ ಸಮಯದಲ್ಲಿ ಕರ್ನಾಟಕ ಕಂದಾಯ ಇಲಾಖೆ (ಭೂಮಿ/ದಿಶಾಂಕ್/ಕಾವೇರಿ) ಮತ್ತು ಇಸ್ರೋ ವೇದಾಸ್ ಪೋರ್ಟಲ್‌ಗಳಿಂದ ಪಡೆದ ಮಾಹಿತಿಯಾಗಿದೆ. ಈ ಸಮಯದ ನಂತರ ದಾಖಲೆಗಳು, ಮ್ಯುಟೇಶನ್, ಸಾಲ ಅಥವಾ ನ್ಯಾಯಾಲಯದ ತಡೆಯಾಜ್ಞೆಗಳು ಬದಲಾಗಬಹುದು. ಇದು ಡಿಜಿಟಲ್ ದಾಖಲೆ ವರದಿಯಾಗಿದ್ದು, ಕಾನೂನುಬದ್ಧ ಮಾಲೀಕತ್ವದ ಖಾತರಿಯಲ್ಲ."*
* **DPDP Act Explicit Consent:** Sellers must explicitly check a timestamped consent box (`dpdp_consent_at`) before publishing owner-matched status, Khata summary, or geo-tagged photos publicly.
* **Public Dispute Takedown (`DISPUTE_HOLD`):** The public web page includes a **"Report Incorrect Info / Dispute Listing"** modal. Submitting a supported dispute immediately transitions the pass to `DISPUTE_HOLD` (hiding the green badge pending admin review) to protect the platform from legal notice.

---

## 2. State-Capability Registry & Pan-India Geo-Fence

Because Indian land records are state-specific, V1 launches official revenue/cadastral verification exclusively for **Karnataka (`KA`)**, while remaining installable across India on Google Play and Apple App Store (supporting NRI/out-of-state buyers evaluating Karnataka plots, plus pan-India ISRO analytics).

### 2.1 State Capability Matrix
```json
{
  "KA": {
    "state_name": "Karnataka",
    "revenue_records_enabled": true,
    "cadastral_lock_enabled": true,
    "isro_vedas_enabled": true,
    "digilocker_owner_match_enabled": true,
    "paid_listing_pass_enabled": true
  },
  "DEFAULT_OUTSIDE_KA": {
    "revenue_records_enabled": false,
    "cadastral_lock_enabled": false,
    "isro_vedas_enabled": true,
    "digilocker_owner_match_enabled": false,
    "paid_listing_pass_enabled": false,
    "banner_en": "Official Revenue Record (RTC/EC) & Dishaank Boundary Lock is currently live only for Karnataka. You can still run ISRO Soil & Groundwater Analytics and GPS Area Measurement here.",
    "banner_kn": "ಅಧಿಕೃತ ಕಂದಾಯ ದಾಖಲೆ (RTC/EC) ಮತ್ತು ದಿಶಾಂಕ್ ಗಡಿ ಪರಿಶೀಲನೆ ಪ್ರಸ್ತುತ ಕರ್ನಾಟಕಕ್ಕೆ ಮಾತ್ರ ಲಭ್ಯವಿದೆ. ನೀವು ಇಲ್ಲಿ ಇಸ್ರೋ ಮಣ್ಣು ಮತ್ತು ಅಂತರ್ಜಲ ವಿಶ್ಲೇಷಣೆ ಹಾಗೂ ಜಿಪಿಎಸ್ ಅಳತೆಯನ್ನು ಬಳಸಬಹುದು."
  }
}
```
* **Backend Adapter Pattern:** Implement `LandRecordProvider` interface with `KarnatakaBhoomiProvider` (`state_code = 'KA'`) and `UnsupportedStateProvider` (returns `HTTP 422 STATE_NOT_SUPPORTED` if someone attempts to purchase a Verified Listing Pass for coordinates outside Karnataka's boundary polygon).

---

## 3. User Roles & Permissions Matrix

| Role | Code | Capabilities & Access Scope |
| :--- | :--- | :--- |
| **Individual Landowner** | `OWNER` | Capture single-point pin or walk GPS boundaries, run free watermarked preview, complete DigiLocker/Aadhaar owner match, capture geo-locked site media, purchase Single Plot Passes (`45d`/`90d`), refresh records, receive buyer leads. |
| **Broker / Promoter** | `BROKER` | Everything in `OWNER` plus monthly multi-plot bundles (`10` active slots), agency profile badge on public pages, bulk ad-kit export, and conversion analytics dashboard. |
| **Land Buyer** | `BUYER` | Inspect public web verification pages free; install app to inspect gated survey maps, multi-year ISRO water trends, PTCL/road flags; message verified sellers; purchase ₹199 deep-dive reports on unverified plots. |
| **Platform Admin** | `ADMIN` | Review `DISPUTE_HOLD` flags, manage Bhoomi/Kaveri circuit-breaker overrides, audit refresh logs, issue refunds. |

---

## 4. Pricing Tiers & Razorpay Integration (INR)

### 4.1 Pricing Catalog (GST-Exclusive Base + 18% GST)

| Tier Code | Target | Base Price | 18% GST | Total Charged (`amount_paise`) | Validity & Entitlements |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `FREE_PREVIEW` | All Users | ₹0 | ₹0 | `0` | In-app watermarked draft preview (`FLAG_SECURE` active), no public URL or QR code. |
| `SINGLE_45D` | Owner / Broker | ₹799 | ₹144 | `94300` | 45-day live public verification URL, dynamic QR code, EN/KN `4:5` + `9:16` Instagram ad kit, **3 record refresh credits**, lead alerts. |
| `SINGLE_90D` | Owner / Broker | ₹1,299 | ₹234 | `153300` | 90-day live pass, ad kit, **6 record refresh credits**, priority lead alerts. |
| `BROKER_10_30D` | Broker / Agency | ₹2,999 | ₹540 | `353900` | Monthly subscription/pack: up to **10 concurrent active plots** (30-day rolling), agency badge, **3 refreshes/plot**, conversion analytics. |
| `REFRESH_ADDON` | Pass Holder | ₹99 | ₹18 | `11700` | Adds **+2 manual record refresh credits** to an active pass after included credits are exhausted. |
| `BUYER_DEEPDIVE` | Buyer | ₹199 | ₹36 | `23500` | Unlocks full survey/Hissa details, PTCL/road audit, and ISRO VEDAS trends on an unverified plot captured by the buyer. |

### 4.2 Payment Gate Guard & Razorpay Webhook Flow
1. **Payment Gate Guard:** `POST /api/v1/passes/order` MUST verify:
   * `plot.state_code == 'KA'`
   * `plot.boundary_lock_status IN ('LOCKED_ALIGNED', 'LOCKED_SINGLE_POINT', 'PARTIAL_UNPHODIED_HISSA')` (blocks `BLOCKED_ENCROACHMENT` and `EDGE_AMBIGUOUS_PIN`)
   * `plot.overall_sync_status == 'COMPLETE'` (never allow payment while Bhoomi/Kaveri checks are still queued due to govt server downtime)
   * `plot.dpdp_consent_at IS NOT NULL`
2. **Order Creation:** Call Razorpay Orders API (`currency: "INR"`, `receipt: pass_id`, `notes: { plot_id, tier_code, user_id }`).
3. **Idempotent Webhook (`POST /api/v1/webhooks/razorpay`):**
   * Verify `X-Razorpay-Signature` using `HMAC-SHA256(raw_body, RAZORPAY_WEBHOOK_SECRET)`.
   * Deduplicate by `razorpay_event_id`.
   * On `payment.captured`:
     1. Activate `listing_passes` (`status = 'ACTIVE'`, set `valid_from = NOW()`, `expires_at = NOW() + interval`).
     2. Generate 8-char Base62 `short_code` (e.g., `K9xP4mQ2`).
     3. Sign **ES256 Verification JWT** binding the snapshot SHA-256 hash.
     4. Enqueue async PNG renderer to build English + Kannada `4:5` Feed and `9:16` Story ad graphics and upload to S3/GCS CDN.
     5. Send FCM push notification to seller: *"Your Verified Listing Pass is live! Download your Instagram Ad Kit now."*

---

## 5. Dual-Mode Spatial Capture & Three-Tier Boundary Locking (PostGIS)

To handle both quick site visits (overgrown farms, dense plantations, or unknown fence lines) and full physical perimeter audits—while preventing brokers from misrepresenting neighboring plots—the system supports two capture modes (`capture_mode = 'SINGLE_POINT'` vs `'PERIMETER_WALK'`):

1. **Mode A — Single-Point GPS Pin (`SINGLE_POINT`):**
   * User stands anywhere inside the farm (or drops a map pin) and records a single `POINT(lng, lat)`.
   * PostGIS runs `ST_Contains(official_cadastral_geom, user_point)` to resolve the exact District, Taluk, Hobli, Village, Survey Number, and Hissa Number from Dishaank/K-GIS.
   * **Boundary Edge Guard (`5.0m` Proximity Check):** If `ST_Distance(ST_Boundary(official_cadastral_geom), user_point) < 5.0m` (where smartphone GPS drift could flip between adjacent survey numbers), return `EDGE_AMBIGUOUS_PIN` and prompt the user to step ~10m inward toward the center of the plot or confirm the Survey Number manually.
   * **Badge Disclosure:** Public page and ad kit clearly display: *"Cadastral Survey & Records Verified (Single-Point Pin Lock — Physical Fence Walk Not Performed)"* (`LOCKED_SINGLE_POINT`).
2. **Mode B — Full Perimeter Walk (`PERIMETER_WALK`):**
   * **Layer 1 — Immutable Official Cadastral Lock (`official_cadastral_geom`):** Fetched from Dishaank / K-GIS cadastral vector layer (`EPSG:32643`, UTM Zone 43N). Neither seller nor broker can drag vertices.
   * **Layer 2 — Tree-Canopy GPS Drift Tolerance (`5.0m` Buffer):** Apply `ST_Buffer(official_cadastral_geom, 5.0)` to absorb ±3m–8m consumer smartphone GNSS drift under coconut/areca/coffee plantations. During the walk, vibrate and alert the user in real time if they step outside the 5m buffer.
   * **Layer 3 — Overlap & Un-Phodied Hissa Detection:**
     * **Clean Alignment (`LOCKED_ALIGNED`):** `overlap_ratio >= 0.90` AND `encroachment_pct <= 10.0%` AND Bhoomi RTC area matches Dishaank area within ±5%.
     * **Neighbor Spillover (`BLOCKED_ENCROACHMENT`):** `encroachment_pct > 10.0%`. Block Verified Pass purchase, highlight red spillover polygon on map, and list `overlapping_survey_numbers`.
     * **Un-Phodied Hissa (`PARTIAL_UNPHODIED_HISSA`):** Bhoomi RTC lists multiple joint owners on a parent survey number, but Dishaank lacks an internal 11E/Phodi sub-polygon. Lock to the parent boundary and display an explicit amber badge: *"Parent Survey Verified — Internal Hissa Split Un-Phodied (11E Sketch / Phodi Pending)"*.

### 5.1 PostGIS Validation Function (Supports Both `SINGLE_POINT` and `PERIMETER_WALK`)
```sql
CREATE OR REPLACE FUNCTION validate_plot_capture(
    p_capture_mode VARCHAR,
    p_official_geom GEOMETRY,
    p_walked_geom GEOMETRY,
    p_pin_point GEOMETRY,
    p_rtc_area_sqm NUMERIC,
    p_is_unphodied_hissa BOOLEAN
) RETURNS TABLE (
    lock_status VARCHAR,
    overlap_ratio NUMERIC,
    encroachment_sqm NUMERIC,
    area_variance_pct NUMERIC
) AS $$
DECLARE
    v_official_utm GEOMETRY := ST_Transform(p_official_geom, 32643);
    v_official_area NUMERIC := NULLIF(ST_Area(v_official_utm), 0);
    v_variance NUMERIC := ROUND((ABS(v_official_area - p_rtc_area_sqm) / NULLIF(p_rtc_area_sqm, 0) * 100)::numeric, 2);
    v_pin_utm GEOMETRY;
    v_dist_to_edge NUMERIC;
    v_walked_utm GEOMETRY;
    v_buffered_official GEOMETRY;
    v_walked_area NUMERIC;
    v_intersection_area NUMERIC;
    v_encroachment NUMERIC;
    v_overlap NUMERIC;
BEGIN
    IF p_capture_mode = 'SINGLE_POINT' THEN
        v_pin_utm := ST_Transform(p_pin_point, 32643);
        IF NOT ST_Contains(ST_Buffer(v_official_utm, 5.0), v_pin_utm) THEN
            RETURN QUERY SELECT 'EDGE_AMBIGUOUS_PIN'::VARCHAR, 0.0000::NUMERIC, 0.00::NUMERIC, v_variance;
            RETURN;
        END IF;
        v_dist_to_edge := ST_Distance(ST_Boundary(v_official_utm), v_pin_utm);
        IF v_dist_to_edge < 5.0 AND ST_Contains(v_official_utm, v_pin_utm) THEN
            RETURN QUERY SELECT 'EDGE_AMBIGUOUS_PIN'::VARCHAR, 1.0000::NUMERIC, 0.00::NUMERIC, v_variance;
        ELSIF p_is_unphodied_hissa THEN
            RETURN QUERY SELECT 'PARTIAL_UNPHODIED_HISSA'::VARCHAR, 1.0000::NUMERIC, 0.00::NUMERIC, v_variance;
        ELSE
            RETURN QUERY SELECT 'LOCKED_SINGLE_POINT'::VARCHAR, 1.0000::NUMERIC, 0.00::NUMERIC, v_variance;
        END IF;
        RETURN;
    END IF;

    -- PERIMETER_WALK validation
    v_walked_utm := ST_Transform(p_walked_geom, 32643);
    v_buffered_official := ST_Buffer(v_official_utm, 5.0);
    v_walked_area := NULLIF(ST_Area(v_walked_utm), 0);
    v_intersection_area := ST_Area(ST_Intersection(v_walked_utm, v_buffered_official));
    v_encroachment := ST_Area(ST_Difference(v_walked_utm, v_buffered_official));
    v_overlap := ROUND((v_intersection_area / v_walked_area)::numeric, 4);

    IF (v_encroachment / v_walked_area) > 0.10 THEN
        RETURN QUERY SELECT 'BLOCKED_ENCROACHMENT'::VARCHAR, v_overlap, ROUND(v_encroachment::numeric, 2), v_variance;
    ELSIF p_is_unphodied_hissa THEN
        RETURN QUERY SELECT 'PARTIAL_UNPHODIED_HISSA'::VARCHAR, v_overlap, ROUND(v_encroachment::numeric, 2), v_variance;
    ELSE
        RETURN QUERY SELECT 'LOCKED_ALIGNED'::VARCHAR, v_overlap, ROUND(v_encroachment::numeric, 2), v_variance;
    END IF;
END;
$$ LANGUAGE plpgsql;
```

---

## 6. Data Acquisition, Red-Flag Engine & Dual-Offline Resilience

### 6.1 External Data Pipelines & Red-Flag Rules
1. **Bhoomi RTC (Pahani) via API Setu (`landrecordskar`) + Signed RTC PDF Fallback:**
   * Extract Khatedar names (Kannada & English), extent (Acres-Guntas), land class, and Mutation (`MR`) numbers.
   * **PTCL / Grant & Litigation Rule Engine:** Parse Column 9 (`ಹಕ್ಕು ಮತ್ತು ಋಣಗಳು`) and Column 11 (`ಇತರೆ ವಿವರಗಳು`) for keywords: `ದರ್ಖಾಸ್ತು` (Darkhast), `ಮಂಜೂರಾತಿ` (Granted), `ಸಾಗುವಳಿ ಚೀಟಿ` (Saguvali Chit), `PTCL`, `ಪರಭಾರೆ ನಿಷೇಧ` (Non-alienation), `ತಡೆಯಾಜ್ಞೆ` (Stay Order), `O.S. No.`, `ಭೂಸ್ವಾಧೀನ` (Land Acquisition), `ಬ್ಯಾಂಕ್ ಸಾಲ` (Bank Loan). Flag `HIGH_RISK_GRANT` or `ACTIVE_LIEN_OR_STAY` immediately.
2. **K-GIS Road Frontage & Eco-Buffer Audit (PostGIS):**
   * Intersect `official_cadastral_geom` (`EPSG:32643`) against K-GIS road network (`NH`, `SH`, `MDR`, `Village Road`, `ಬಂಡಿದಾರಿ / ಕಾಲುದಾರಿ`).
   * `ST_DWithin(plot, road, 3.0)` → `DIRECT_ROAD_ACCESS`; otherwise `LANDLOCKED_EASEMENT_CHECK` with exact distance in meters to nearest gazetted road.
   * Run `ST_DWithin` against K-GIS Lake (`ಕೆರೆ`), Rajakaluve, and State Forest layers to flag 30m/50m eco-buffers.
3. **Kaveri 2.0 Encumbrance (EC) & Guidance Value:** Fetch 15-year transaction history summary and village/survey guidance value (`ಮಾರ್ಗಸೂಚಿ ದರ`).
4. **ISRO VEDAS Soil & Groundwater Analytics:** Fetch multi-year soil moisture index (`0–100`), depth-to-water-table class, and agro-climatic suitability.
5. **DigiLocker / MeriPehchaan Owner-Verified Match:** Retrieve consented e-KYC `full_name` and `care_of`, discard raw XML immediately, and run Kannada-to-Latin transliteration + Jaro-Winkler fuzzy match (`>= 0.85`) against Bhoomi Khatedar names to award `OWNER_VERIFIED` (`ಮಾಲೀಕರ ದೃಢೀಕರಣ`).
6. **Geo-Locked In-App Camera Media:** Allow up to 5 photos / 15s video captured exclusively via the in-app camera while GNSS coordinates sit inside `ST_Buffer(official_cadastral_geom, 5.0)`, embedding survey/timestamp watermarks.

### 6.2 Dual-Offline Sync & Government Server Retry Architecture
1. **Mobile Offline Outbox (Zero Cellular Signal on Farm):**
   * Store single-point coordinates or walked polygons, survey inputs, and geo-locked photos in encrypted SQLite (`client_capture_uuid`, `sync_status = 'PENDING_UPLOAD'`).
   * Use Android `WorkManager` / iOS `BGProcessingTask` (`NetworkType.CONNECTED`) to upload automatically once signal returns.
2. **Backend Asynchronous Saga & Circuit Breaker (Govt Portal Downtime):**
   * `POST /api/v1/plots/submit` returns `202 Accepted` immediately and enqueues independent `ingestion_jobs` for `DISHAANK`, `BHOOMI`, `KAVERI`, and `ISRO_VEDAS`.
   * Workers claim rows with `FOR UPDATE SKIP LOCKED`, retrying on HTTP 5xx/timeout with backoff (`1m → 5m → 15m → 30m → 60m`, up to 48 hours).
   * **Redis Circuit Breaker:** If 5 consecutive calls to a govt endpoint fail, trip `circuit:{source}:open` for 10 minutes and show live per-source badges (`VERIFIED` vs `QUEUED_SERVER_BUSY`).
   * Fire an FCM push notification when `overall_sync_status` flips to `COMPLETE`.
3. **On-Demand & Scheduled Record Refresh:**
   * Sellers can trigger `POST /api/v1/plots/{plot_id}/refresh` anytime using pass refresh credits (or ₹99 add-on).
   * Weekly cron job re-checks active passes; if a buyer requests a site visit on a snapshot older than 7 days, trigger an automatic refresh.
   * Archive every prior snapshot in `plot_snapshot_history` (`version = 1, 2, ...`) while keeping the existing Instagram `short_code` URL and QR code unchanged.

---

## 7. Kannada (`kn-IN`) Localization & Voice Read-Aloud

* **Persistent `ಕನ್ನಡ | EN` Toggle:** Available on both the Public Web Verification Page and Mobile App; defaults to Kannada if device locale is `kn-IN` or URL has `?lang=kn`.
* **Native Script Preservation:** Store `district_kn`, `taluk_kn`, `hobli_kn`, `village_kn`, and raw Bhoomi Khatedar Kannada strings directly without double-translating.
* **Audio Summary (`ವಿವರ ಕೇಳಿ` / Listen in Kannada):** Use native `kn-IN` Text-to-Speech (or cached server-side neural TTS MP3 for web browsers lacking local `kn-IN` voices) to read the verification summary aloud for low-literacy landowners and farmers.
* **Canonical i18n Dictionary Sample (`en.json` / `kn.json`):**
  * `badge.verified`: `"Data-Verified Record Snapshot"` / `"ದಾಖಲೆ ಪರಿಶೀಲಿತ ವರದಿ"`
  * `boundary.locked`: `"Official Dishaank Boundary & Physical Walk Aligned"` / `"ದಿಶಾಂಕ್ ಅಧಿಕೃತ ಗಡಿ ಮತ್ತು ಜಿಪಿಎಸ್ ನಡಿಗೆ ಸರಿಯಾಗಿದೆ"`
  * `boundary.single_point`: `"Cadastral Survey Verified (Single-Point Pin Lock)"` / `"ದಿಶಾಂಕ್ ಸರ್ವೇ ದಾಖಲೆ ಪರಿಶೀಲಿಸಲಾಗಿದೆ (ಒಂದು ಬಿಂದುವಿನ ಜಿಪಿಎಸ್ ಲಾಕ್)"`
  * `boundary.edge_ambiguous`: `"Pin Too Close to Boundary Edge — Move 10m Inward"` / `"ಬಿಂದು ಗಡಿಯ ಅಂಚಿಗೆ ತುಂಬಾ ಹತ್ತಿರದಲ್ಲಿದೆ — 10 ಮೀಟರ್ ಒಳಗೆ ಸರಿಸಿ"`
  * `boundary.spillover`: `"Warning: Walked GPS Crosses Neighbor Survey"` / `"ಎಚ್ಚರಿಕೆ: ಗುರುತಿಸಿದ ಗಡಿ ಪಕ್ಕದ ಸರ್ವೇ ನಂಬರ್‌ಗೆ ಸೇರಿದೆ"`
  * `boundary.unphodied`: `"Parent Survey Verified — Hissa Phodi Pending"` / `"ಮೂಲ ಸರ್ವೇ ಪರಿಶೀಲಿಸಲಾಗಿದೆ — ಹಿಸ್ಸಾ ಪೋಡಿ ಬಾಕಿ ಇದೆ"`
  * `rtc.matched`: `"Bhoomi RTC (Pahani) Matched"` / `"ಭೂಮಿ ಪಹಣಿ (RTC) ಹೊಂದಾಣಿಕೆಯಾಗಿದೆ"`
  * `ptcl.flagged`: `"Alert: Granted Land / Restriction Noted in RTC"` / `"ಎಚ್ಚರಿಕೆ: ಪಹಣಿಯಲ್ಲಿ ಮಂಜೂರಾತಿ / ಪರಭಾರೆ ನಿರ್ಬಂಧ ದಾಖಲಾಗಿದೆ"`
  * `road.direct`: `"Direct Gazetted Road Access Verified"` / `"ಅಧಿಕೃತ ರಸ್ತೆ ಸಂಪರ್ಕ ದೃಢಪಟ್ಟಿದೆ"`
  * `road.landlocked`: `"No Direct Public Road Touching Boundary"` / `"ಗಡಿಗೆ ನೇರ ಸಾರ್ವಜನಿಕ ರಸ್ತೆ ಸಂಪರ್ಕವಿಲ್ಲ"`
  * `sync.queued`: `"Govt Server Busy — Auto-Retrying"` / `"ಸರ್ಕಾರಿ ಸರ್ವರ್ ಕಾರ್ಯನಿರತವಾಗಿದೆ — ಸ್ವಯಂಚಾಲಿತವಾಗಿ ಮರುಪ್ರಯತ್ನಿಸಲಾಗುತ್ತಿದೆ"`

---

## 8. PostgreSQL + PostGIS Database Schema

```sql
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Users
CREATE TABLE users (
    user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_e164 VARCHAR(15) UNIQUE NOT NULL,
    full_name VARCHAR(120),
    role VARCHAR(20) NOT NULL DEFAULT 'OWNER', -- 'OWNER', 'BROKER', 'BUYER', 'ADMIN'
    preferred_lang VARCHAR(5) NOT NULL DEFAULT 'en', -- 'en', 'kn'
    rera_or_gstin VARCHAR(30),
    fcm_token TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Plots & Current Verified Snapshot
CREATE TABLE plot_verifications (
    plot_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_capture_uuid UUID UNIQUE NOT NULL,
    owner_user_id UUID NOT NULL REFERENCES users(user_id),
    state_code VARCHAR(5) NOT NULL DEFAULT 'KA',
    capture_mode VARCHAR(20) NOT NULL DEFAULT 'PERIMETER_WALK', -- 'SINGLE_POINT', 'PERIMETER_WALK'
    district VARCHAR(60) NOT NULL,
    district_kn VARCHAR(80),
    taluk VARCHAR(60) NOT NULL,
    taluk_kn VARCHAR(80),
    hobli VARCHAR(60) NOT NULL,
    hobli_kn VARCHAR(80),
    village VARCHAR(80) NOT NULL,
    village_kn VARCHAR(100),
    survey_number VARCHAR(30) NOT NULL,
    hissa_number VARCHAR(20),

    -- Spatial Geometries (WGS84 storage, transformed to EPSG:32643 for metric math)
    official_cadastral_geom GEOMETRY(Polygon, 4326),
    walked_gps_geom GEOMETRY(Polygon, 4326),
    pin_point_geom GEOMETRY(Point, 4326),
    boundary_lock_status VARCHAR(30) NOT NULL, -- 'LOCKED_ALIGNED', 'LOCKED_SINGLE_POINT', 'PARTIAL_UNPHODIED_HISSA', 'BLOCKED_ENCROACHMENT', 'EDGE_AMBIGUOUS_PIN'
    boundary_overlap_ratio NUMERIC(5, 4),
    encroachment_sqm NUMERIC(10, 2),
    overlapping_survey_numbers TEXT[],
    area_guntas NUMERIC(10, 2),

    -- Per-Source Sync Statuses
    overall_sync_status VARCHAR(20) NOT NULL DEFAULT 'IN_PROGRESS', -- 'IN_PROGRESS', 'COMPLETE', 'PARTIAL_RETRYING'
    dishaank_status VARCHAR(25) NOT NULL DEFAULT 'QUEUED',
    bhoomi_status VARCHAR(25) NOT NULL DEFAULT 'QUEUED',
    kaveri_status VARCHAR(25) NOT NULL DEFAULT 'QUEUED',
    isro_status VARCHAR(25) NOT NULL DEFAULT 'QUEUED',

    -- Public-Safe Verification Flags
    rtc_match_flag VARCHAR(20),            -- 'MATCHED', 'MISMATCH', 'PENDING'
    land_classification VARCHAR(40),       -- 'AGRICULTURAL', 'NA_CONVERTED'
    ptcl_grant_flag VARCHAR(25),           -- 'CLEAR', 'HIGH_RISK_GRANT', 'ACTIVE_LIEN_OR_STAY'
    road_access_flag VARCHAR(30),          -- 'DIRECT_ROAD_ACCESS', 'LANDLOCKED_EASEMENT_CHECK'
    distance_to_road_m NUMERIC(8, 1),
    eco_buffer_flag VARCHAR(25),           -- 'CLEAR', 'BUFFER_PROXIMITY_WARNING'
    ec_status VARCHAR(25),                 -- 'CLEAR_HISTORY', 'ENCUMBRANCE_NOTED'
    groundwater_rating VARCHAR(20),        -- 'HIGH', 'MODERATE_HIGH', 'MODERATE', 'LOW'
    soil_moisture_score SMALLINT,          -- 0..100
    owner_kyc_verified BOOLEAN NOT NULL DEFAULT FALSE,

    -- Gated Payloads & Audit
    raw_bhoomi_snapshot JSONB,
    raw_kaveri_ec_summary JSONB,
    isro_vedas_timeseries JSONB,
    snapshot_version INT NOT NULL DEFAULT 1,
    snapshot_sha256 VARCHAR(64),
    dpdp_consent_at TIMESTAMPTZ,
    verified_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_capture_geom CHECK (
        (capture_mode = 'SINGLE_POINT' AND pin_point_geom IS NOT NULL) OR
        (capture_mode = 'PERIMETER_WALK' AND walked_gps_geom IS NOT NULL)
    )
);

-- 3. Immutable Snapshot Audit History (Preserves Point-in-Time Records Across Refreshes)
CREATE TABLE plot_snapshot_history (
    history_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plot_id UUID NOT NULL REFERENCES plot_verifications(plot_id),
    snapshot_version INT NOT NULL,
    snapshot_sha256 VARCHAR(64) NOT NULL,
    public_summary_json JSONB NOT NULL,
    gated_payload_json JSONB NOT NULL,
    captured_at TIMESTAMPTZ NOT NULL,
    UNIQUE(plot_id, snapshot_version)
);

-- 4. Async Govt Portal Ingestion & Retry Queue
CREATE TABLE ingestion_jobs (
    job_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plot_id UUID NOT NULL REFERENCES plot_verifications(plot_id),
    source_name VARCHAR(20) NOT NULL, -- 'DISHAANK', 'BHOOMI', 'KAVERI', 'ISRO_VEDAS'
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING', -- 'PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED_FINAL'
    attempt_count SMALLINT NOT NULL DEFAULT 0,
    max_attempts SMALLINT NOT NULL DEFAULT 12,
    next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_error_code VARCHAR(50),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Geo-Locked Site Photos & Videos
CREATE TABLE plot_media (
    media_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plot_id UUID NOT NULL REFERENCES plot_verifications(plot_id),
    media_type VARCHAR(10) NOT NULL, -- 'PHOTO', 'VIDEO'
    s3_key TEXT NOT NULL,
    capture_lat NUMERIC(10, 7) NOT NULL,
    capture_lng NUMERIC(10, 7) NOT NULL,
    inside_boundary_verified BOOLEAN NOT NULL,
    captured_at TIMESTAMPTZ NOT NULL
);

-- 6. Paid Listing Passes, Tokens & Ad Kit Assets
CREATE TABLE listing_passes (
    pass_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plot_id UUID NOT NULL REFERENCES plot_verifications(plot_id),
    purchased_by UUID NOT NULL REFERENCES users(user_id),
    tier_code VARCHAR(30) NOT NULL,
    short_code VARCHAR(12) UNIQUE NOT NULL,
    verification_jwt TEXT,
    token_version INT NOT NULL DEFAULT 1,
    status VARCHAR(25) NOT NULL DEFAULT 'PENDING_PAYMENT', -- 'ACTIVE', 'EXPIRED', 'DISPUTE_HOLD', 'REVOKED'
    amount_paise INT NOT NULL,
    razorpay_order_id VARCHAR(64) UNIQUE,
    razorpay_payment_id VARCHAR(64),
    refresh_credits_remaining SMALLINT NOT NULL DEFAULT 3,
    ig_feed_png_en_url TEXT,
    ig_story_png_en_url TEXT,
    ig_feed_png_kn_url TEXT,
    ig_story_png_kn_url TEXT,
    valid_from TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Public Disputes & Takedown Flags
CREATE TABLE listing_disputes (
    dispute_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pass_id UUID NOT NULL REFERENCES listing_passes(pass_id),
    reporter_phone VARCHAR(15),
    reason_code VARCHAR(40) NOT NULL, -- 'COURT_STAY', 'UNAUTHORIZED_BROKER', 'WRONG_BOUNDARY', 'OTHER'
    notes TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'OPEN', -- 'OPEN', 'RESOLVED_VALID', 'REVOKED_CONFIRMED'
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Attribution & Lead Conversion Events
CREATE TABLE verification_events (
    event_id BIGSERIAL PRIMARY KEY,
    pass_id UUID NOT NULL REFERENCES listing_passes(pass_id),
    event_type VARCHAR(30) NOT NULL, -- 'PUBLIC_WEB_VIEW', 'QR_SCAN', 'APP_DEEP_LINK', 'LEAD_REQUEST'
    viewer_user_id UUID REFERENCES users(user_id),
    utm_source VARCHAR(50),
    client_ip_hash VARCHAR(64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_plot_official_geom ON plot_verifications USING GIST (official_cadastral_geom);
CREATE INDEX idx_ingestion_jobs_poll ON ingestion_jobs (status, next_retry_at) WHERE status = 'PENDING';
CREATE INDEX idx_listing_passes_short_code ON listing_passes (short_code);
```

---

## 9. Public Web vs. Gated In-App Data Split & Cryptographic Tokens

### 9.1 Two-Layer Verification Token
* **Layer A (`short_code`):** 8-char Base62 random code (`https://yourdomain.in/v/K9xP4mQ2?src=ig`) embedded in QR codes and Instagram Link Stickers for low-density scanning and instant server-side revocation/expiry/dispute holds.
* **Layer B (ES256 `verification_jwt`):** Signed with server ECDSA P-256 private key; truncated SHA-256 fingerprint (`SHA-256: 8f94...c21a`) shown on public page and verified offline by the mobile app.

### 9.2 Public Browser Page vs. Gated App View

| Data Field | Public Web Page (`yourdomain.in/v/{short_code}`) | Gated Mobile App View (Login Required + `FLAG_SECURE`) |
| :--- | :--- | :--- |
| **Status, Timestamp & Disclaimer** | Active/Expired/Dispute badge, `verified_at` IST timestamp, snapshot version, bilingual disclaimer | Full historical audit trail of all refresh versions (`v1, v2...`) |
| **Capture Method Disclosure** | Shows `"Full Perimeter Walk"` vs `"Single-Point Pin Lock (Fence Unwalked)"` | Displays walked path vs official polygon overlay (or pin location) |
| **Administrative Location** | District, Taluk, Hobli, Village (EN + KN) | Exact Survey Number, Hissa Number, interactive GPS polygon |
| **Boundary & Map** | Blurred/low-zoom silhouette without neighbor survey numbers | Full offline-capable Dishaank vector overlay + live GNSS walk mode |
| **Bhoomi, PTCL & Road Flags** | High-level status pills (`RTC Matched`, `PTCL Clear`, `Direct Road Access`, `Owner-Verified`) — *no owner names scraped publicly* | Full Khata details, Mutation (`MR`) numbers, exact road distance, Kaveri 15-yr EC summary & Guidance Value |
| **ISRO Water & Soil** | Summary badge (`Groundwater: Moderate-High • Soil Moisture: 68/100`) | Multi-year ISRO VEDAS time-series graphs & crop suitability |
| **Action CTA** | **"Inspect Full Survey Map & Contact Seller in App"** (Deferred Deep Link) + **"Report Dispute"** | Direct in-app chat, masked call, and **"Request Site Visit"** scheduler |

---

## 10. Instagram Ad Kit Pipeline & Offline Field Packs

### 10.1 Automated Instagram Ad Kit Renderer
Upon Razorpay `payment.captured`, generate four high-DPI PNG assets using **Node Canvas / Skia / Pillow with HarfBuzz + `Noto Sans Kannada`** (essential for proper Kannada `ಒತ್ತಕ್ಷರ` conjunct shaping):
1. `4:5` Feed Graphic (`1080×1350`) — English & Kannada variants with high-contrast QR code (`https://yourdomain.in/v/{short_code}?src=ig_feed`), capture mode pill (`Perimeter Walk` / `Single-Point Pin`), and truncated SHA-256 proof ID.
2. `9:16` Story Graphic (`1080×1920`) — English & Kannada variants with a bottom safe-zone callout box (`"Tap Link Sticker Below to Verify Live Record"`) positioned above Instagram's UI chrome.

### 10.2 Offline Field Pack (`.fieldpack`) for Zero-Signal Farms
When a user taps **"Save Offline Field Pack"** on Wi-Fi, package a `2 km × 2 km` bounding box around the plot (~4–12 MB ZIP):
* `tiles.pmtiles` — Zoom 14–19 satellite/street vector tiles rendered locally by **MapLibre GL Native**.
* `cadastral_overlay.geojson` — Official Dishaank polygon, 5m drift buffer, neighbor survey polygons, and K-GIS roads/water buffers.
* `signed_report.json` — Bilingual report + ES256 JWT so the app verifies authenticity completely offline.

---

## 11. Core REST API Endpoints

* `POST /api/v1/plots/submit` — Accepts offline outbox payload (`client_capture_uuid`, `capture_mode`, `pin_point` or `walked_geojson`, `survey_no`, `hissa_no`), runs State Geo-Fence + PostGIS `validate_plot_capture()`, enqueues `ingestion_jobs`, returns `202 Accepted`.
* `GET /api/v1/plots/{plot_id}/status` — Returns live per-source sync statuses (`DISHAANK`, `BHOOMI`, `KAVERI`, `ISRO_VEDAS`) and boundary lock result.
* `POST /api/v1/plots/{plot_id}/refresh` — Consumes 1 refresh credit (or verifies ₹99 add-on), archives current snapshot into `plot_snapshot_history`, increments `snapshot_version`, and re-queues govt checks.
* `POST /api/v1/kyc/digilocker/callback` — Completes MeriPehchaan/DigiLocker name match against Bhoomi Khatedars and sets `owner_kyc_verified = true`.
* `POST /api/v1/passes/order` — Validates Payment Gate Guards (`KA` state, `COMPLETE` sync, valid boundary lock, DPDP consent) and creates Razorpay order.
* `POST /api/v1/webhooks/razorpay` — Verifies HMAC signature, activates pass, mints `short_code` + ES256 JWT, triggers ad-kit PNG generation.
* `GET /api/v1/public/v/{short_code}?lang=kn|en` — Public verification endpoint; logs `PUBLIC_WEB_VIEW` / `QR_SCAN` attribution event and returns public-safe bilingual payload.
* `POST /api/v1/public/v/{short_code}/dispute` — Logs dispute report and places pass into `DISPUTE_HOLD` if threshold/evidence criteria met.
* `GET /api/v1/plots/{plot_id}/analytics` — Returns seller/broker attribution metrics (Instagram clicks, QR scans, app deep-links, site-visit leads).

---

## 12. Mandatory Automated Testing Standards & Iterative Build Roadmap (Instructions for Claude)

### 12.1 Non-Negotiable Automated Test Coverage Rules (Apply to EVERY Milestone)
1. **Server-Side Unit & Integration Tests (100% of Business Logic & Endpoints):**
   * Claude MUST write comprehensive automated unit and integration tests for all backend code (using JUnit 5 + Testcontainers/MockMvc for Java/Spring Boot, or Jest/Vitest + Supertest for Node.js/TypeScript, or Pytest for Python).
   * Required test suites include: PostGIS `validate_plot_capture()` spatial edge cases (`LOCKED_ALIGNED`, `LOCKED_SINGLE_POINT`, `EDGE_AMBIGUOUS_PIN`, `BLOCKED_ENCROACHMENT`, `PARTIAL_UNPHODIED_HISSA`), PTCL/Darkhast Kannada & English keyword regex rules, K-GIS road frontage distance math, State Geo-Fence guards, Razorpay HMAC webhook signature verification & idempotency, ES256 JWT signing/verification, circuit-breaker retry backoff, and snapshot refresh versioning.
2. **Client-Side End-to-End Tests with Playwright (All Web & Web-Bundled UI Flows):**
   * Claude MUST write **Playwright (`@playwright/test`)** end-to-end test suites covering all client-side user journeys, including mobile viewport emulation (`iPhone 14` / `Pixel 7`), `ಕನ್ನಡ | EN` language switching, bilingual disclaimer & timestamp rendering, PII redaction checks, dispute submission (`DISPUTE_HOLD`), expired pass states, offline network interception (`page.route` / `context.setOffline(true)`), and mobile web/hybrid app screens wherever web/PWA/responsive views exist.
3. **Green Build Gate Before Pausing:**
   * Before stopping at the end of any Milestone, Claude MUST execute the full backend unit/integration test suite and Playwright test suite, verify **0 failing tests**, and provide the exact test runner commands (e.g., `./mvnw test` / `npm test` and `npx playwright test`) alongside the manual UAT steps.

### 12.2 Iterative Milestone Execution Protocol
**CRITICAL EXECUTION RULE FOR CLAUDE:** Build strictly **one Milestone at a time**. At the end of each Milestone, **STOP**, run all unit and Playwright tests to confirm they pass, provide exact commands to start local services and run the test suites, and walk the user through the **User Acceptance Testing (UAT) Checklist**. Do NOT start the next Milestone until the user confirms they have tested and approved the current Milestone.

### Milestone 1: Database, PostGIS Dual-Mode Boundary Lock, State Guard & Resilient Mock Ingestion
* **Deliverables:**
  * Docker Compose (`PostgreSQL 15 + PostGIS` + `Redis`), SQL migrations for all tables + `validate_plot_capture()` (supporting both `SINGLE_POINT` and `PERIMETER_WALK`).
  * State Geo-Fence (`KA` vs outside-`KA`), realistic mock adapters for Dishaank/Bhoomi (including PTCL keyword triggers)/K-GIS roads/ISRO VEDAS, background `SKIP LOCKED` retry worker with simulated govt-server outage toggle, and snapshot refresh versioning.
  * **Automated Tests:** Full server-side unit & PostGIS integration test suite covering all 5 boundary lock outcomes, out-of-state rejection, PTCL/road flag rules, Bhoomi 503 retry recovery, and refresh versioning.
* **Pause & UAT Checklist for User:**
  1. Run backend unit & integration tests (`npm test` / `./mvnw test` / `pytest`) → confirm 100% pass.
  2. Test a plot outside Karnataka (e.g., Tamil Nadu coords) → verify graceful out-of-state response and blocked pass purchase.
  3. Test a **Single-Point Pin** inside Kollegal Survey 483/2 (and a pin <5m from the edge) → verify `LOCKED_SINGLE_POINT` vs `EDGE_AMBIGUOUS_PIN`.
  4. Test a clean **Perimeter Walk** on Survey 483/2 → verify `LOCKED_ALIGNED` and `COMPLETE` status.
  5. Test a walked polygon spilling >10% into neighbor Survey 484 → verify `BLOCKED_ENCROACHMENT`.
  6. Test an un-phodied joint survey → verify `PARTIAL_UNPHODIED_HISSA`.
  7. Toggle simulated Bhoomi 503 outage → verify `QUEUED_SERVER_BUSY` state, automatic retry recovery, and `POST /refresh` incrementing `snapshot_version` to `2`.

### Milestone 2: Razorpay Payment Gate, ES256 Tokens, DigiLocker Match & Bilingual Ad Kit Renderer
* **Deliverables:**
  * Payment Gate Guards, Razorpay order + HMAC webhook handler, Base62 `short_code` + ES256 JWT signer, DigiLocker mock/sandbox bilingual name matcher, and `Noto Sans Kannada` + English `4:5` Feed & `9:16` Story PNG generator with QR codes.
  * **Automated Tests:** Server-side unit & integration tests for Payment Gate Guards, HMAC signature validation, duplicate webhook idempotency, ES256 JWT claims & expiration, Jaro-Winkler Kannada-to-Latin owner matching, and PNG asset generation assertions.
* **Pause & UAT Checklist for User:**
  1. Run backend unit & integration test suite → confirm 100% pass.
  2. Attempt order creation while Bhoomi is queued or boundary is `BLOCKED_ENCROACHMENT` / `EDGE_AMBIGUOUS_PIN` → verify rejection.
  3. Simulate Razorpay `payment.captured` webhook → verify `ACTIVE` pass, `short_code`, and ES256 JWT.
  4. Open generated English and Kannada `4:5` Feed and `9:16` Story PNGs → verify crisp Kannada conjunct rendering (`ಒತ್ತಕ್ಷರ`) and scannable QR URLs.

### Milestone 3: Public Web Verification Page (`domain.in/v/{short_code}`) & Playwright E2E Suite
* **Deliverables:**
  * Mobile-first web page with `ಕನ್ನಡ | EN` instant toggle, capture-mode disclosure (`Perimeter Walk` vs `Single-Point Pin`), `verified_at` timestamp + bilingual disclaimer, `ವಿವರ ಕೇಳಿ` (Kannada audio read-aloud), Dispute report modal (`DISPUTE_HOLD`), and deferred deep-link CTA.
  * **Automated Tests:** Comprehensive **Playwright E2E test suite** (`npx playwright test`) verifying mobile viewport rendering, `ಕನ್ನಡ | EN` toggle state persistence, point-in-time timestamp & disclaimer visibility, PII redaction in DOM & network responses, `ವಿವರ ಕೇಳಿ` TTS trigger, dispute submission transitioning UI to `DISPUTE_HOLD`, and expired pass banner rendering.
* **Pause & UAT Checklist for User:**
  1. Run `npx playwright test` → confirm all client-side E2E tests pass across Chromium & mobile viewports.
  2. Scan the Milestone 2 QR code on a phone → verify sub-second load and `ಕನ್ನಡ | EN` toggle.
  3. Verify sensitive owner names and exact survey coordinates are hidden publicly while status badges appear clearly.
  4. Submit a dispute → verify page switches to `DISPUTE_HOLD` warning state.

### Milestone 4: Offline-First Mobile Client, `.pmtiles` Field Pack, `FLAG_SECURE` & Full E2E Suite
* **Deliverables:**
  * Mobile client screens (`Single-Point Pin Drop` + `Perimeter Field Walk` with live 5m boundary vibration, watermarked preview with `FLAG_SECURE`, SQLite/IndexedDB offline outbox + background sync, `.fieldpack` offline MapLibre bundle, bilingual gated report, and buyer-seller lead chat).
  * **Automated Tests:** Backend unit/integration tests for `.fieldpack` bundle creation, geo-locked media boundary verification, and lead analytics; plus **Playwright E2E tests** (using `context.setOffline(true)` and mocked geolocation) verifying offline plot capture queuing, automatic sync upon network restoration, watermarked preview guards, `.fieldpack` offline rendering, and end-to-end seller-to-buyer lead submission.
* **Pause & UAT Checklist for User:**
  1. Run full backend unit test suite and `npx playwright test` → confirm 100% pass.
  2. Enable Airplane Mode → drop a single-point pin or walk a test plot and capture a geo-tagged photo → disable Airplane Mode and verify automatic background upload and verification.
  3. Attempt a screenshot on the unpaid preview screen → verify OS screenshot block / watermark protection.
  4. Open a downloaded `.fieldpack` in Airplane Mode → verify offline MapLibre satellite tiles, Dishaank polygon, and offline ES256 badge verification.