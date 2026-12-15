import type { Redis } from 'ioredis';
import type { Clock } from '../clock.js';
import type { AppConfig } from '../config.js';
import { withTx, type Db, type DbClient } from '../db.js';
import { round, sqmToGuntas } from '../domain/area.js';
import { formatIst, snapshotDisclaimer } from '../domain/disclaimer.js';
import { providerFor } from '../domain/landRecordProvider.js';
import { TIERS } from '../domain/pricing.js';
import { AREA_MATCH_TOLERANCE_PCT, AREA_PASS_BLOCK_PCT, areaVarianceBlocksPass } from '../domain/areaVariance.js';
import { ApiError } from '../errors.js';
import { t, type Lang } from '../i18n/index.js';
import { maxAttemptsForWindow } from '../ingestion/backoff.js';
import { CircuitBreaker } from '../ingestion/circuitBreaker.js';
import { SOURCES, type SourceName } from '../ingestion/types.js';
import { createDevDynamicParcel } from '../spatial/devDynamicParcel.js';
import {
  assertValidCaptureGeometry,
  gpsAreaSqm,
  overlappingSurveyNumbers,
  resolveParcel,
  resolveStateCode,
  surveyLabel,
  validateCapture,
  type CaptureGeometry,
  type CaptureMode,
  type LockStatus,
} from '../spatial/capture.js';

export interface SubmitInput {
  client_capture_uuid: string;
  capture_mode: CaptureMode;
  pin_point?: { lat: number; lng: number; accuracy_m?: number };
  walked_geojson?: { type: 'Polygon'; coordinates: number[][][] };
  survey_no?: string;
  hissa_no?: string;
  dpdp_consent?: boolean;
}

export interface Actor {
  userId: string;
  role: 'OWNER' | 'BROKER' | 'BUYER' | 'ADMIN';
}

const LOCK_LABEL_KEY: Record<LockStatus, string> = {
  LOCKED_ALIGNED: 'boundary.locked',
  LOCKED_SINGLE_POINT: 'boundary.single_point',
  PARTIAL_UNPHODIED_HISSA: 'boundary.unphodied',
  BLOCKED_ENCROACHMENT: 'boundary.spillover',
  EDGE_AMBIGUOUS_PIN: 'boundary.edge_ambiguous',
};

const SOURCE_BADGE_KEY: Record<string, string> = {
  QUEUED: 'sync.pending',
  VERIFIED: 'sync.verified',
  QUEUED_SERVER_BUSY: 'sync.queued',
  NOT_FOUND: 'sync.not_found',
  FAILED: 'sync.failed',
};

/** "483/2" in survey_no is accepted as survey 483, hissa 2. */
export function splitSurvey(surveyNo?: string, hissaNo?: string): { survey?: string; hissa?: string } {
  if (!surveyNo) return { survey: undefined, hissa: hissaNo || undefined };
  const trimmed = surveyNo.trim();
  const slash = trimmed.indexOf('/');
  if (slash > 0 && !hissaNo) {
    return { survey: trimmed.slice(0, slash).trim(), hissa: trimmed.slice(slash + 1).trim() || undefined };
  }
  return { survey: trimmed, hissa: hissaNo?.trim() || undefined };
}

export function captureFromInput(input: SubmitInput): CaptureGeometry {
  if (input.capture_mode === 'SINGLE_POINT') {
    if (!input.pin_point) throw new ApiError(400, 'PIN_POINT_REQUIRED', 'pin_point is required for SINGLE_POINT');
    return {
      mode: 'SINGLE_POINT',
      geojson: JSON.stringify({ type: 'Point', coordinates: [input.pin_point.lng, input.pin_point.lat] }),
    };
  }
  if (!input.walked_geojson) throw new ApiError(400, 'WALKED_GEOJSON_REQUIRED', 'walked_geojson is required for PERIMETER_WALK');
  // Close the ring if the client did not repeat the first vertex.
  const ring = [...input.walked_geojson.coordinates[0]!];
  const first = ring[0]!;
  const last = ring[ring.length - 1]!;
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push(first);
  return { mode: 'PERIMETER_WALK', geojson: JSON.stringify({ type: 'Polygon', coordinates: [ring] }) };
}

/**
 * Payment Gate Guards (blueprint 4.2.1) plus the >20% area-variance block. Used by the status
 * endpoint and enforced by POST /api/v1/passes/order.
 */
export function passEligibility(p: {
  state_code: string;
  boundary_lock_status: string;
  overall_sync_status: string;
  rtc_match_flag: string | null;
  dpdp_consent_at: Date | null;
}) {
  const reasons: string[] = [];
  if (p.state_code !== 'KA') reasons.push('STATE_NOT_SUPPORTED');
  if (!['LOCKED_ALIGNED', 'LOCKED_SINGLE_POINT', 'PARTIAL_UNPHODIED_HISSA'].includes(p.boundary_lock_status)) {
    reasons.push(`BOUNDARY_${p.boundary_lock_status}`);
  }
  if (p.overall_sync_status !== 'COMPLETE') reasons.push('SYNC_NOT_COMPLETE');
  if (areaVarianceBlocksPass(p.rtc_match_flag)) reasons.push('AREA_VARIANCE_ABOVE_20_PCT');
  if (!p.dpdp_consent_at) reasons.push('DPDP_CONSENT_MISSING');
  return { eligible: reasons.length === 0, blocking_reasons: reasons };
}

export class PlotService {
  constructor(
    private readonly db: Db,
    private readonly redis: Redis,
    private readonly clock: Clock,
    private readonly config: AppConfig,
  ) {}

  /**
   * POST /api/v1/plots/submit - State Geo-Fence, cadastral lock, validate_plot_capture(), enqueue
   * the four govt ingestion jobs. Idempotent on client_capture_uuid (offline outbox replays).
   */
  async submit(actor: Actor, input: SubmitInput): Promise<{ created: boolean; plotId: string }> {
    const existing = await this.db.query<{ plot_id: string; owner_user_id: string }>(
      `SELECT plot_id, owner_user_id FROM plot_verifications WHERE client_capture_uuid = $1`,
      [input.client_capture_uuid],
    );
    if (existing.rows[0]) {
      if (existing.rows[0].owner_user_id !== actor.userId) {
        throw new ApiError(409, 'CAPTURE_UUID_CONFLICT', 'client_capture_uuid already used by another account');
      }
      return { created: false, plotId: existing.rows[0].plot_id };
    }

    const capture = captureFromInput(input);
    await assertValidCaptureGeometry(this.db, capture);

    // --- State Geo-Fence (blueprint 2): only Karnataka has revenue + cadastral verification.
    const stateCode = await resolveStateCode(this.db, capture.geojson);
    const provider = providerFor(stateCode);
    if (!provider.capabilities.revenue_records_enabled) {
      // Graceful out-of-state answer: banner + what still works there (GPS area measurement).
      const area = capture.mode === 'PERIMETER_WALK' ? await gpsAreaSqm(this.db, capture.geojson) : null;
      provider.assertRevenueRecordsAvailable({
        gps_measurement: area === null ? null : {
          area_sqm: round(area, 1),
          area_guntas: round(sqmToGuntas(area), 2),
          area_acres: round(sqmToGuntas(area) / 40, 3),
        },
      });
    }

    let { survey, hissa } = splitSurvey(input.survey_no, input.hissa_no);
    let parcel;
    try {
      parcel = await resolveParcel(this.db, capture, survey, hissa);
    } catch (err) {
      // Dev field testing: wrap a mock Dishaank parcel around a real-world capture (never in production).
      if (!(this.config.devDynamicPlotFallback && err instanceof ApiError && err.code === 'PARCEL_NOT_FOUND')) throw err;
      await createDevDynamicParcel(this.db, capture, actor.userId, survey, hissa);
      parcel = await resolveParcel(this.db, capture, undefined, undefined);
      survey = parcel.survey_number;
      hissa = parcel.hissa_number ?? undefined;
    }
    // Preliminary lock (RTC area / un-phodied facts arrive with the BHOOMI job, which re-validates).
    const v = await validateCapture(this.db, capture, parcel, null, false);
    const overlapping = await overlappingSurveyNumbers(this.db, capture, parcel);
    const walkedArea = capture.mode === 'PERIMETER_WALK' ? await gpsAreaSqm(this.db, capture.geojson) : null;
    const now = this.clock.now();
    const maxAttempts = maxAttemptsForWindow(this.config.retryBackoffSeconds, this.config.retryWindowHours);

    const plotId = await withTx(this.db, async (c) => {
      const inserted = await c.query<{ plot_id: string }>(
        `INSERT INTO plot_verifications (
            client_capture_uuid, owner_user_id, state_code, capture_mode,
            district, district_kn, taluk, taluk_kn, hobli, hobli_kn, village, village_kn,
            survey_number, hissa_number,
            official_cadastral_geom, walked_gps_geom, pin_point_geom,
            boundary_lock_status, boundary_overlap_ratio, encroachment_sqm, overlapping_survey_numbers,
            gps_area_sqm, rtc_match_flag, dpdp_consent_at, updated_at)
         VALUES ($1, $2, 'KA', $3::varchar, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
                 ST_SetSRID(ST_GeomFromGeoJSON($14), 4326),
                 CASE WHEN $3::varchar = 'PERIMETER_WALK' THEN ST_SetSRID(ST_GeomFromGeoJSON($15), 4326) END,
                 CASE WHEN $3::varchar = 'SINGLE_POINT' THEN ST_SetSRID(ST_GeomFromGeoJSON($15), 4326) END,
                 $16, $17, $18, $19, $20, 'PENDING', $21, $22)
         ON CONFLICT (client_capture_uuid) DO NOTHING
         RETURNING plot_id`,
        [
          input.client_capture_uuid, actor.userId, capture.mode,
          parcel.district, parcel.district_kn, parcel.taluk, parcel.taluk_kn, parcel.hobli, parcel.hobli_kn,
          parcel.village, parcel.village_kn, parcel.survey_number, hissa ?? parcel.hissa_number,
          parcel.geom_geojson, capture.geojson,
          v.lock_status, v.overlap_ratio, v.encroachment_sqm, overlapping,
          walkedArea === null ? null : round(walkedArea, 2),
          input.dpdp_consent ? now : null, now,
        ],
      );
      const row = inserted.rows[0];
      if (!row) return null; // lost an idempotency race; resolved below
      await this.enqueueJobs(c, row.plot_id, 1, now, maxAttempts);
      return row.plot_id;
    });

    if (!plotId) return this.submit(actor, input);
    return { created: true, plotId };
  }

  private async enqueueJobs(c: DbClient, plotId: string, version: number, now: Date, maxAttempts: number): Promise<void> {
    for (const source of SOURCES) {
      await c.query(
        `INSERT INTO ingestion_jobs (plot_id, source_name, snapshot_version, max_attempts, next_retry_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $5, $5)`,
        [plotId, source, version, maxAttempts, now],
      );
    }
  }

  async loadOwnedPlot(actor: Actor, plotId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(plotId)) throw new ApiError(404, 'PLOT_NOT_FOUND', 'Plot not found');
    const { rows } = await this.db.query(
      `SELECT *, ST_AsGeoJSON(official_cadastral_geom) AS official_geom,
              ST_Area(ST_Transform(official_cadastral_geom, 32643)) AS dishaank_area_sqm
         FROM plot_verifications WHERE plot_id = $1`,
      [plotId],
    );
    const plot = rows[0];
    // Same 404 for "missing" and "not yours", so plot ids cannot be probed.
    if (!plot || (plot.owner_user_id !== actor.userId && actor.role !== 'ADMIN')) {
      throw new ApiError(404, 'PLOT_NOT_FOUND', 'Plot not found');
    }
    return plot;
  }

  /** GET /api/v1/plots/{plot_id}/status */
  async status(actor: Actor, plotId: string, lang: Lang) {
    const p = await this.loadOwnedPlot(actor, plotId);
    const breaker = new CircuitBreaker(this.redis, this.config.circuitFailureThreshold, this.config.circuitOpenSeconds);
    const circuits = await breaker.snapshot(SOURCES);
    const jobs = await this.db.query<{ source_name: SourceName; status: string; attempt_count: number; next_retry_at: Date; last_error_code: string | null }>(
      `SELECT source_name, status, attempt_count, next_retry_at, last_error_code
         FROM ingestion_jobs WHERE plot_id = $1 AND snapshot_version = $2`,
      [plotId, p.snapshot_version],
    );
    const columnFor: Record<SourceName, string> = {
      DISHAANK: p.dishaank_status, BHOOMI: p.bhoomi_status, KAVERI: p.kaveri_status, ISRO_VEDAS: p.isro_status,
    };
    const sources = Object.fromEntries(
      SOURCES.map((s) => {
        const job = jobs.rows.find((j) => j.source_name === s);
        const status = columnFor[s];
        return [s, {
          status,
          badge: t(lang, SOURCE_BADGE_KEY[status] ?? 'sync.pending'),
          attempts: job?.attempt_count ?? 0,
          next_retry_at: job && job.status === 'PENDING' ? job.next_retry_at : null,
          last_error_code: job?.last_error_code ?? null,
          circuit_open: circuits[s]!.open,
        }];
      }),
    );
    const lock = p.boundary_lock_status as LockStatus;
    const verifiedAt: Date | null = p.verified_at;
    const encroachmentPct =
      p.capture_mode === 'PERIMETER_WALK' && p.gps_area_sqm ? round((p.encroachment_sqm / p.gps_area_sqm) * 100, 2) : 0;
    return {
      plot_id: p.plot_id,
      client_capture_uuid: p.client_capture_uuid,
      state_code: p.state_code,
      capture_mode: p.capture_mode,
      capture_label: t(lang, p.capture_mode === 'SINGLE_POINT' ? 'capture.single_point' : 'capture.perimeter_walk'),
      location: {
        district: p.district, district_kn: p.district_kn, taluk: p.taluk, taluk_kn: p.taluk_kn,
        hobli: p.hobli, hobli_kn: p.hobli_kn, village: p.village, village_kn: p.village_kn,
        survey: surveyLabel(p.survey_number, p.hissa_number),
      },
      boundary: {
        lock_status: lock,
        label: t(lang, LOCK_LABEL_KEY[lock]),
        disclosure:
          lock === 'LOCKED_SINGLE_POINT' ? t(lang, 'boundary.single_point_disclosure')
          : lock === 'PARTIAL_UNPHODIED_HISSA' ? t(lang, 'boundary.unphodied_disclosure')
          : null,
        pass_eligible_lock: ['LOCKED_ALIGNED', 'LOCKED_SINGLE_POINT', 'PARTIAL_UNPHODIED_HISSA'].includes(lock),
        overlap_ratio: p.boundary_overlap_ratio,
        encroachment_sqm: p.encroachment_sqm,
        encroachment_pct: encroachmentPct,
        overlapping_survey_numbers: p.overlapping_survey_numbers ?? [],
        area_variance_pct: p.area_variance_pct,
        gps_area_sqm: p.gps_area_sqm,
      },
      flags: {
        rtc_match_flag: p.rtc_match_flag,
        land_classification: p.land_classification,
        ptcl_grant_flag: p.ptcl_grant_flag,
        road_access_flag: p.road_access_flag,
        distance_to_road_m: p.distance_to_road_m,
        eco_buffer_flag: p.eco_buffer_flag,
        ec_status: p.ec_status,
        groundwater_rating: p.groundwater_rating,
        soil_moisture_score: p.soil_moisture_score,
        owner_kyc_verified: p.owner_kyc_verified,
      },
      area_check: this.areaCheck(p, lang),
      pass_eligibility: passEligibility(p),
      overall_sync_status: p.overall_sync_status,
      sources,
      snapshot_version: p.snapshot_version,
      snapshot_sha256: p.snapshot_sha256,
      verified_at: verifiedAt,
      verified_at_ist: verifiedAt ? formatIst(verifiedAt) : null,
      disclaimer: verifiedAt ? snapshotDisclaimer(lang, verifiedAt) : null,
      dpdp_consent_at: p.dpdp_consent_at,
      non_govt_notice: t(lang, 'brand.non_govt_notice'),
      lang,
    };
  }

  private areaCheck(p: any, lang: Lang) {
    const flag: string = p.rtc_match_flag ?? 'PENDING';
    const extent: string | null = p.raw_bhoomi_snapshot?.compared_extent_acre_gunta ?? null;
    const dishaankSqm = p.dishaank_area_sqm === null ? null : round(p.dishaank_area_sqm, 1);
    const vars = {
      rtc: extent ? `${extent} (A-G) = ${round(p.rtc_area_sqm, 0)} m²` : '-',
      map: dishaankSqm === null ? '-' : `${round(sqmToGuntas(dishaankSqm), 1)} guntas = ${round(dishaankSqm, 0)} m²`,
      pct: p.area_variance_pct === null ? '-' : String(p.area_variance_pct),
    };
    const key = flag === 'MATCHED' ? 'rtc.matched' : flag === 'AREA_VARIANCE_NOTED' ? 'rtc.area_variance_noted' : flag === 'MISMATCH' ? 'rtc.mismatch' : null;
    return {
      flag,
      label: key ? t(lang, key, vars) : null,
      rtc_extent_acre_gunta: extent,
      rtc_area_sqm: p.rtc_area_sqm,
      dishaank_area_sqm: dishaankSqm,
      dishaank_area_guntas: dishaankSqm === null ? null : round(sqmToGuntas(dishaankSqm), 2),
      variance_pct: p.area_variance_pct,
      warn_above_pct: AREA_MATCH_TOLERANCE_PCT,
      block_above_pct: AREA_PASS_BLOCK_PCT,
    };
  }

  /** POST /api/v1/plots/{plot_id}/consent - DPDP explicit, timestamped consent (blueprint 1.2). */
  async recordConsent(actor: Actor, plotId: string) {
    await this.loadOwnedPlot(actor, plotId);
    const { rows } = await this.db.query<{ dpdp_consent_at: Date }>(
      `UPDATE plot_verifications SET dpdp_consent_at = COALESCE(dpdp_consent_at, $2), updated_at = $2
        WHERE plot_id = $1 RETURNING dpdp_consent_at`,
      [plotId, this.clock.now()],
    );
    return { plot_id: plotId, dpdp_consent_at: rows[0]!.dpdp_consent_at };
  }

  /** GET /api/v1/plots/{plot_id}/snapshots - immutable audit trail (gated, owner only). */
  async snapshots(actor: Actor, plotId: string) {
    await this.loadOwnedPlot(actor, plotId);
    const { rows } = await this.db.query(
      `SELECT snapshot_version, snapshot_sha256, captured_at, public_summary_json
         FROM plot_snapshot_history WHERE plot_id = $1 ORDER BY snapshot_version`,
      [plotId],
    );
    return rows;
  }

  /**
   * POST /api/v1/plots/{plot_id}/refresh - consume a refresh credit on the plot's ACTIVE pass
   * (or, before any pass is bought, a rate-limited free preview refresh), archive the current
   * snapshot, bump snapshot_version and re-queue all four govt checks. The listing's short_code
   * lives on listing_passes and is untouched, so Instagram QR codes keep working.
   */
  async refresh(actor: Actor, plotId: string) {
    const plot = await this.loadOwnedPlot(actor, plotId);
    if (plot.state_code !== 'KA') throw new ApiError(422, 'STATE_NOT_SUPPORTED', 'Record refresh is only available in Karnataka');

    const now = this.clock.now();
    const maxAttempts = maxAttemptsForWindow(this.config.retryBackoffSeconds, this.config.retryWindowHours);

    return withTx(this.db, async (c) => {
      const locked = await c.query(
        `SELECT plot_id, overall_sync_status, snapshot_version, snapshot_sha256, verified_at
           FROM plot_verifications WHERE plot_id = $1 FOR UPDATE`,
        [plotId],
      );
      const p = locked.rows[0]!;
      if (!['COMPLETE', 'FAILED'].includes(p.overall_sync_status)) {
        throw new ApiError(409, 'REFRESH_IN_PROGRESS', 'Govt record checks are still running for this plot');
      }

      // Credits: an ACTIVE pass pays for refreshes; otherwise a small free preview allowance.
      const pass = await c.query<{ pass_id: string; refresh_credits_remaining: number }>(
        `SELECT pass_id, refresh_credits_remaining FROM listing_passes
          WHERE plot_id = $1 AND status = 'ACTIVE' AND (expires_at IS NULL OR expires_at > $2)
          ORDER BY expires_at DESC NULLS LAST LIMIT 1 FOR UPDATE`,
        [plotId, now],
      );
      let creditSource: 'PASS_CREDIT' | 'FREE_PREVIEW';
      let creditsRemaining: number | null = null;
      const activePass = pass.rows[0];
      if (activePass) {
        if (activePass.refresh_credits_remaining <= 0) {
          throw new ApiError(402, 'REFRESH_CREDITS_EXHAUSTED', 'No refresh credits left on this pass; buy the ₹99 REFRESH_ADDON (+2 credits)', {
            addon_tier_code: 'REFRESH_ADDON',
            addon_amount_paise: TIERS.REFRESH_ADDON.amountPaise,
          });
        }
        const upd = await c.query<{ refresh_credits_remaining: number }>(
          `UPDATE listing_passes SET refresh_credits_remaining = refresh_credits_remaining - 1
            WHERE pass_id = $1 RETURNING refresh_credits_remaining`,
          [activePass.pass_id],
        );
        creditSource = 'PASS_CREDIT';
        creditsRemaining = upd.rows[0]!.refresh_credits_remaining;
      } else {
        const key = `ratelimit:preview-refresh:${plotId}:${now.toISOString().slice(0, 10)}`;
        const used = await this.redis.incr(key);
        if (used === 1) await this.redis.expire(key, 86400);
        if (used > this.config.previewRefreshesPerDay) {
          throw new ApiError(429, 'PREVIEW_REFRESH_LIMIT', `Free preview refreshes are limited to ${this.config.previewRefreshesPerDay} per day`);
        }
        creditSource = 'FREE_PREVIEW';
      }

      // Make sure the outgoing version is archived (normally already written when it completed).
      if (p.overall_sync_status === 'COMPLETE' && p.snapshot_sha256) {
        const archived = await c.query(`SELECT 1 FROM plot_snapshot_history WHERE plot_id = $1 AND snapshot_version = $2`, [
          plotId, p.snapshot_version,
        ]);
        if (archived.rowCount === 0) {
          throw new ApiError(500, 'SNAPSHOT_NOT_ARCHIVED', 'Current snapshot missing from history');
        }
      }

      const nextVersion = p.snapshot_version + 1;
      await c.query(
        `UPDATE ingestion_jobs SET status = 'FAILED_FINAL', last_error_code = 'SUPERSEDED_BY_REFRESH', updated_at = $2
          WHERE plot_id = $1 AND status IN ('PENDING', 'RUNNING')`,
        [plotId, now],
      );
      await c.query(
        `UPDATE plot_verifications
            SET snapshot_version = $2, overall_sync_status = 'IN_PROGRESS',
                dishaank_status = 'QUEUED', bhoomi_status = 'QUEUED', kaveri_status = 'QUEUED', isro_status = 'QUEUED',
                updated_at = $3
          WHERE plot_id = $1`,
        [plotId, nextVersion, now],
      );
      await this.enqueueJobs(c, plotId, nextVersion, now, maxAttempts);
      return {
        plot_id: plotId,
        previous_snapshot_version: p.snapshot_version,
        snapshot_version: nextVersion,
        overall_sync_status: 'IN_PROGRESS',
        credit_source: creditSource,
        refresh_credits_remaining: creditsRemaining,
      };
    });
  }
}
