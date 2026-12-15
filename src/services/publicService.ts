import { createHmac } from 'node:crypto';
import { statusRows } from '../adkit/renderer.js';
import type { Clock } from '../clock.js';
import type { AppConfig } from '../config.js';
import { withTx, type Db } from '../db.js';
import { formatIst, snapshotDisclaimer } from '../domain/disclaimer.js';
import { isShortCode, publicVerificationUrl } from '../domain/shortCode.js';
import { ApiError } from '../errors.js';
import { t, type Lang } from '../i18n/index.js';
import { proofId } from '../tokens/verificationJwt.js';

/**
 * Public verification page data (blueprint 9.2, "Public Web Page" column) and public disputes.
 *
 * Everything returned here is safe for anyone holding the QR code: no owner or Khatedar names, no
 * survey / hissa numbers, no coordinates, no plot or pass ids, no JWT, no phone numbers. The
 * boundary is only a normalised outline (shape, no position, no neighbours).
 */
export type PublicStatus = 'ACTIVE' | 'DISPUTE_HOLD' | 'EXPIRED' | 'REVOKED';
export const DISPUTE_REASONS = ['COURT_STAY', 'UNAUTHORIZED_BROKER', 'WRONG_BOUNDARY', 'OTHER'] as const;
export type DisputeReason = (typeof DISPUTE_REASONS)[number];
/** Reasons that put a listing on hold at once when the reporter leaves a reachable mobile number. */
const HOLD_REASONS: DisputeReason[] = ['COURT_STAY', 'UNAUTHORIZED_BROKER', 'WRONG_BOUNDARY'];
/** Reports without a hold-worthy reason still hold the listing once this many different people report it. */
export const DISPUTE_CROWD_THRESHOLD = 3;
const CROWD_WINDOW_DAYS = 7;

type Tone = 'ok' | 'warn' | 'alert' | 'info';
interface Bilingual {
  en: string;
  kn: string;
}

export interface PublicView {
  short_code: string;
  status: PublicStatus;
  lang: Lang;
  location: { village: Bilingual; hobli: Bilingual; taluk: Bilingual; district: Bilingual };
  capture_mode: 'SINGLE_POINT' | 'PERIMETER_WALK';
  capture_label: Bilingual;
  boundary_disclosure: Bilingual;
  /** Empty unless ACTIVE: a held, expired or revoked listing never shows green checks. */
  checks: { tone: Tone; en: string; kn: string }[];
  verified_at: string;
  verified_at_ist: string;
  snapshot_version: number;
  proof_id: string;
  valid_until: string | null;
  valid_until_ist: string | null;
  disclaimer: Bilingual;
  non_govt_notice: Bilingual;
  /** Outline normalised to a 0..100 box (only when ACTIVE). */
  silhouette: [number, number][] | null;
  app_link: string;
  dispute_url: string;
  dispute_reasons: DisputeReason[];
}

const bi = (key: string, vars: Record<string, string> = {}): Bilingual => ({ en: t('en', key, vars), kn: t('kn', key, vars) });

export class PublicService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: AppConfig,
  ) {}

  /** Salted hash of the viewer's IP: enough to count distinct reporters, useless for tracking anyone. */
  ipHash(ip: string | undefined): string {
    return createHmac('sha256', `bp-ip:${this.config.authJwtSecret}`).update(ip ?? 'unknown').digest('hex');
  }

  private async load(shortCode: string) {
    if (!isShortCode(shortCode)) throw new ApiError(404, 'VERIFICATION_NOT_FOUND', 'Verification not found');
    const now = this.clock.now();
    // A pass past its expiry is EXPIRED even if the sweeper has not run yet.
    await this.db.query(`UPDATE listing_passes SET status = 'EXPIRED' WHERE short_code = $1 AND status = 'ACTIVE' AND expires_at <= $2`, [
      shortCode,
      now,
    ]);
    const { rows } = await this.db.query(
      `SELECT lp.pass_id, lp.short_code, lp.status, lp.expires_at, lp.snapshot_version AS pass_snapshot_version,
              lp.snapshot_sha256 AS pass_snapshot_sha256,
              p.village, p.village_kn, p.hobli, p.hobli_kn, p.taluk, p.taluk_kn, p.district, p.district_kn,
              p.capture_mode, p.boundary_lock_status, p.rtc_match_flag, p.ptcl_grant_flag, p.ec_status,
              p.road_access_flag, p.eco_buffer_flag, p.groundwater_rating, p.soil_moisture_score, p.owner_kyc_verified,
              p.snapshot_version, p.snapshot_sha256, p.verified_at, p.area_variance_pct,
              ST_AsGeoJSON(ST_SimplifyPreserveTopology(ST_Transform(p.official_cadastral_geom, 32643), 0.5)) AS outline
         FROM listing_passes lp JOIN plot_verifications p ON p.plot_id = lp.plot_id
        WHERE lp.short_code = $1 AND lp.status IN ('ACTIVE', 'DISPUTE_HOLD', 'EXPIRED', 'REVOKED')`,
      [shortCode],
    );
    const r = rows[0];
    if (!r) throw new ApiError(404, 'VERIFICATION_NOT_FOUND', 'Verification not found');
    return r;
  }

  async view(shortCode: string, lang: Lang, opts: { src?: string; ip?: string; log?: boolean } = {}): Promise<PublicView> {
    const r = await this.load(shortCode);
    const status = r.status as PublicStatus;
    if (opts.log !== false) await this.logEvent(r.pass_id, sourceEvent(opts.src), opts.src, opts.ip);

    const verifiedAt = new Date(r.verified_at);
    const sha = r.pass_snapshot_sha256 ?? r.snapshot_sha256;
    const data = {
      shortCode: r.short_code,
      qrUrl: '',
      village: r.village,
      taluk: r.taluk,
      district: r.district,
      captureMode: r.capture_mode,
      boundaryLockStatus: r.boundary_lock_status,
      rtcMatchFlag: r.rtc_match_flag,
      areaVariancePct: r.area_variance_pct == null ? null : Number(r.area_variance_pct),
      ptclGrantFlag: r.ptcl_grant_flag,
      ecStatus: r.ec_status,
      roadAccessFlag: r.road_access_flag,
      ecoBufferFlag: r.eco_buffer_flag,
      groundwaterRating: r.groundwater_rating,
      soilMoistureScore: r.soil_moisture_score,
      ownerKycVerified: r.owner_kyc_verified,
      verifiedAt,
      snapshotSha256: sha,
      snapshotVersion: r.pass_snapshot_version ?? r.snapshot_version,
    };
    const en = statusRows(data, 'en');
    const kn = statusRows(data, 'kn');
    const checks = status === 'ACTIVE' ? en.map((row, i) => ({ tone: row.tone, en: row.text, kn: kn[i]!.text })) : [];
    const disclosureKey =
      r.boundary_lock_status === 'LOCKED_SINGLE_POINT'
        ? 'boundary.single_point_disclosure'
        : r.boundary_lock_status === 'PARTIAL_UNPHODIED_HISSA'
          ? 'boundary.unphodied_disclosure'
          : 'boundary.locked';
    const expires = r.expires_at ? new Date(r.expires_at) : null;
    return {
      short_code: r.short_code,
      status,
      lang,
      location: {
        village: { en: r.village, kn: r.village_kn ?? r.village },
        hobli: { en: r.hobli, kn: r.hobli_kn ?? r.hobli },
        taluk: { en: r.taluk, kn: r.taluk_kn ?? r.taluk },
        district: { en: r.district, kn: r.district_kn ?? r.district },
      },
      capture_mode: r.capture_mode,
      capture_label: bi(r.capture_mode === 'SINGLE_POINT' ? 'capture.single_point' : 'capture.perimeter_walk'),
      boundary_disclosure: bi(disclosureKey),
      checks,
      verified_at: verifiedAt.toISOString(),
      verified_at_ist: formatIst(verifiedAt),
      snapshot_version: data.snapshotVersion,
      proof_id: proofId(sha),
      valid_until: status === 'ACTIVE' && expires ? expires.toISOString() : null,
      valid_until_ist: status === 'ACTIVE' && expires ? formatIst(expires) : null,
      disclaimer: { en: snapshotDisclaimer('en', verifiedAt), kn: snapshotDisclaimer('kn', verifiedAt) },
      non_govt_notice: bi('brand.non_govt_notice'),
      silhouette: status === 'ACTIVE' ? normaliseOutline(r.outline) : null,
      app_link: `/open/${r.short_code}`,
      dispute_url: `/api/v1/public/v/${r.short_code}/dispute`,
      dispute_reasons: [...DISPUTE_REASONS],
    };
  }

  /** Deferred deep link: count the tap, return where the app (or its store page) lives. */
  async openInApp(shortCode: string, ip?: string): Promise<{ short_code: string; store_url: string | null; verification_url: string }> {
    const r = await this.load(shortCode);
    await this.logEvent(r.pass_id, 'APP_DEEP_LINK', 'web', ip);
    const store = this.config.appStoreUrl
      ? `${this.config.appStoreUrl}${this.config.appStoreUrl.includes('?') ? '&' : '?'}referrer=${encodeURIComponent(`bp_code=${r.short_code}`)}`
      : null;
    return { short_code: r.short_code, store_url: store, verification_url: publicVerificationUrl('', r.short_code) };
  }

  async dispute(
    shortCode: string,
    input: { reason_code: DisputeReason; notes?: string; reporter_phone?: string },
    ip?: string,
  ): Promise<{ status: PublicStatus; placed_hold: boolean; dispute_status: 'OPEN' }> {
    const r = await this.load(shortCode);
    if (r.status === 'EXPIRED' || r.status === 'REVOKED') {
      throw new ApiError(409, 'PASS_NOT_ACTIVE', 'This verification is no longer active, so there is nothing to put on hold');
    }
    const ipHash = this.ipHash(ip);
    const now = this.clock.now();
    const phone = normalisePhone(input.reporter_phone);
    return withTx(this.db, async (c) => {
      const pass = (await c.query(`SELECT pass_id, status FROM listing_passes WHERE pass_id = $1 FOR UPDATE`, [r.pass_id])).rows[0];
      let hold = HOLD_REASONS.includes(input.reason_code) && phone !== null;
      if (!hold) {
        const { rows } = await c.query(
          `SELECT COUNT(DISTINCT reporter_ip_hash)::int AS n FROM listing_disputes
            WHERE pass_id = $1 AND status = 'OPEN' AND created_at > $2 AND reporter_ip_hash <> $3`,
          [r.pass_id, new Date(now.getTime() - CROWD_WINDOW_DAYS * 86400_000), ipHash],
        );
        hold = rows[0].n + 1 >= DISPUTE_CROWD_THRESHOLD;
      }
      const placesHold = hold && pass.status === 'ACTIVE';
      await c.query(
        `INSERT INTO listing_disputes (pass_id, reporter_phone, reason_code, notes, reporter_ip_hash, placed_hold, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [r.pass_id, phone, input.reason_code, input.notes?.trim() || null, ipHash, placesHold, now],
      );
      if (placesHold) {
        await c.query(`UPDATE listing_passes SET status = 'DISPUTE_HOLD', hold_started_at = $2 WHERE pass_id = $1`, [r.pass_id, now]);
      }
      await c.query(
        `INSERT INTO verification_events (pass_id, event_type, utm_source, client_ip_hash, created_at) VALUES ($1, 'DISPUTE_REPORTED', 'web', $2, $3)`,
        [r.pass_id, ipHash, now],
      );
      return { status: (placesHold ? 'DISPUTE_HOLD' : pass.status) as PublicStatus, placed_hold: placesHold, dispute_status: 'OPEN' };
    });
  }

  /** Admin queue of disputes (reporter phone visible to admins only). */
  async listDisputes(status = 'OPEN') {
    const { rows } = await this.db.query(
      `SELECT d.dispute_id, d.reason_code, d.notes, d.reporter_phone, d.placed_hold, d.status, d.created_at, d.resolved_at,
              lp.short_code, lp.status AS pass_status, lp.hold_started_at
         FROM listing_disputes d JOIN listing_passes lp ON lp.pass_id = d.pass_id
        WHERE d.status = $1 ORDER BY d.created_at`,
      [status],
    );
    return rows;
  }

  /**
   * RESOLVED_VALID: the listing stands, every open dispute on it closes and the pass goes back to
   * ACTIVE (or EXPIRED if its time ran out during the hold). REVOKED_CONFIRMED: the pass is revoked.
   */
  async resolveDispute(adminUserId: string, disputeId: string, outcome: 'RESOLVED_VALID' | 'REVOKED_CONFIRMED') {
    if (!/^[0-9a-f-]{36}$/i.test(disputeId)) throw new ApiError(404, 'DISPUTE_NOT_FOUND', 'Dispute not found');
    const now = this.clock.now();
    return withTx(this.db, async (c) => {
      const d = (await c.query(`SELECT * FROM listing_disputes WHERE dispute_id = $1 FOR UPDATE`, [disputeId])).rows[0];
      if (!d) throw new ApiError(404, 'DISPUTE_NOT_FOUND', 'Dispute not found');
      if (d.status !== 'OPEN') throw new ApiError(409, 'DISPUTE_ALREADY_RESOLVED', 'Dispute already resolved');
      const pass = (await c.query(`SELECT * FROM listing_passes WHERE pass_id = $1 FOR UPDATE`, [d.pass_id])).rows[0];
      await c.query(
        `UPDATE listing_disputes SET status = $2, resolved_at = $3, resolved_by = $4 WHERE pass_id = $1 AND status = 'OPEN'`,
        [d.pass_id, outcome, now, adminUserId],
      );
      let passStatus: string = pass.status;
      if (outcome === 'REVOKED_CONFIRMED' && ['ACTIVE', 'DISPUTE_HOLD'].includes(pass.status)) {
        passStatus = 'REVOKED';
        await c.query(`UPDATE listing_passes SET status = 'REVOKED', revoked_reason = 'DISPUTE_CONFIRMED', hold_started_at = NULL WHERE pass_id = $1`, [
          d.pass_id,
        ]);
      } else if (outcome === 'RESOLVED_VALID' && pass.status === 'DISPUTE_HOLD') {
        passStatus = pass.expires_at && new Date(pass.expires_at) <= now ? 'EXPIRED' : 'ACTIVE';
        await c.query(`UPDATE listing_passes SET status = $2, hold_started_at = NULL WHERE pass_id = $1`, [d.pass_id, passStatus]);
      }
      return { dispute_id: disputeId, outcome, pass_status: passStatus, short_code: pass.short_code };
    });
  }

  private async logEvent(passId: string, type: 'PUBLIC_WEB_VIEW' | 'QR_SCAN' | 'APP_DEEP_LINK', src: string | undefined, ip: string | undefined) {
    await this.db.query(
      `INSERT INTO verification_events (pass_id, event_type, utm_source, client_ip_hash, created_at) VALUES ($1, $2, $3, $4, $5)`,
      [passId, type, cleanSource(src), this.ipHash(ip), this.clock.now()],
    );
  }
}

/** Instagram QR codes carry ?src=ig_feed / ig_story; anything else counts as a plain web view. */
function sourceEvent(src?: string): 'PUBLIC_WEB_VIEW' | 'QR_SCAN' {
  return src && /^(ig_|qr)/.test(src) ? 'QR_SCAN' : 'PUBLIC_WEB_VIEW';
}

function cleanSource(src?: string): string | null {
  if (!src) return null;
  const s = src.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 50);
  return s || null;
}

/** Accepts 98xxxxxxxx, +91 98xxx xxxxx, 091-98..., returns +91XXXXXXXXXX or null. */
export function normalisePhone(raw?: string): string | null {
  if (!raw) return null;
  const digits = raw.replace(/[^0-9]/g, '').replace(/^(0091|091|91|0)(?=[6-9][0-9]{9}$)/, '');
  return /^[6-9][0-9]{9}$/.test(digits) ? `+91${digits}` : null;
}

/** Projected (metres) outline -> points in a 0..100 box, aspect kept, y flipped for SVG. */
export function normaliseOutline(geojson: string | null): [number, number][] | null {
  if (!geojson) return null;
  const g = JSON.parse(geojson) as { type: string; coordinates: number[][][] };
  const ring = g.type === 'Polygon' ? g.coordinates[0] : null;
  if (!ring || ring.length < 4) return null;
  const xs = ring.map((p) => p[0]!);
  const ys = ring.map((p) => p[1]!);
  const minX = Math.min(...xs);
  const maxY = Math.max(...ys);
  const span = Math.max(Math.max(...xs) - minX, maxY - Math.min(...ys)) || 1;
  return ring.slice(0, -1).map((p) => [Math.round(((p[0]! - minX) / span) * 100), Math.round(((maxY - p[1]!) / span) * 100)]);
}
