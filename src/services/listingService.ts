import type { Clock } from '../clock.js';
import type { Db } from '../db.js';
import { formatIst, snapshotDisclaimer } from '../domain/disclaimer.js';
import { ApiError } from '../errors.js';
import type { Lang } from '../i18n/index.js';
import { buildGatedPayload } from '../ingestion/apply.js';
import type { Notifier } from '../notify.js';
import { surveyLabel } from '../spatial/capture.js';
import { proofId, type VerificationKey } from '../tokens/verificationJwt.js';
import type { MediaService } from './mediaService.js';
import type { Actor, PlotService } from './plotService.js';

const SHORT_CODE = /^[0-9A-Za-z]{6,12}$/;
const firstName = (n: string | null | undefined) => (n?.trim().split(/\s+/)[0] ?? null) || null;
export const SNAPSHOT_STALE_DAYS = 7;

/**
 * Gated in-app views (blueprint 9.2, right-hand column), buyer -> seller leads and chat, site visits,
 * and seller attribution analytics.
 */
export class ListingService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly plots: PlotService,
    private readonly media: MediaService,
    private readonly key: VerificationKey,
    private readonly notifier: Notifier,
  ) {}

  private async passByCode(code: string) {
    if (!SHORT_CODE.test(code)) throw new ApiError(404, 'LISTING_NOT_FOUND', 'Listing not found');
    const now = this.clock.now();
    await this.db.query(`UPDATE listing_passes SET status = 'EXPIRED' WHERE short_code = $1 AND status = 'ACTIVE' AND expires_at <= $2`, [code, now]);
    const { rows } = await this.db.query(
      `SELECT l.*, p.owner_user_id, p.village, p.village_kn, p.taluk, p.taluk_kn, p.hobli, p.hobli_kn, p.district, p.district_kn,
              p.capture_mode, p.records_source, p.ec_years_covered::float AS ec_years_covered, u.full_name AS seller_name
         FROM listing_passes l JOIN plot_verifications p ON p.plot_id = l.plot_id JOIN users u ON u.user_id = p.owner_user_id
        WHERE l.short_code = $1 AND l.status <> 'PENDING_PAYMENT'`,
      [code],
    );
    if (!rows[0]) throw new ApiError(404, 'LISTING_NOT_FOUND', 'Listing not found');
    return rows[0];
  }

  /** GET /api/v1/listings/{short_code} - full report for a signed-in user (buyer or seller). */
  async gatedListing(actor: Actor, code: string, lang: Lang, src?: string) {
    const l = await this.passByCode(code);
    const isSeller = l.owner_user_id === actor.userId;
    const base = {
      short_code: code,
      status: l.status,
      is_seller: isSeller,
      seller_first_name: firstName(l.seller_name),
      capture_mode: l.capture_mode,
      location: {
        district: l.district, district_kn: l.district_kn, taluk: l.taluk, taluk_kn: l.taluk_kn,
        hobli: l.hobli, hobli_kn: l.hobli_kn, village: l.village, village_kn: l.village_kn,
      },
    };
    if (!isSeller) {
      await this.db.query(
        `INSERT INTO verification_events (pass_id, event_type, viewer_user_id, utm_source, created_at) VALUES ($1, 'APP_LISTING_VIEW', $2, $3, $4)`,
        [l.pass_id, actor.userId, src?.slice(0, 50) ?? 'app', this.clock.now()],
      );
    }
    if (l.status !== 'ACTIVE') return { ...base, gated: null };

    const snap = (
      await this.db.query(
        `SELECT snapshot_version, snapshot_sha256, gated_payload_json, public_summary_json, captured_at
           FROM plot_snapshot_history WHERE plot_id = $1 AND snapshot_version = $2`,
        [l.plot_id, l.snapshot_version],
      )
    ).rows[0];
    const history = (
      await this.db.query(
        `SELECT snapshot_version, snapshot_sha256, captured_at FROM plot_snapshot_history WHERE plot_id = $1 ORDER BY snapshot_version`,
        [l.plot_id],
      )
    ).rows.map((h) => ({ version: h.snapshot_version, proof_id: proofId(h.snapshot_sha256), captured_at: h.captured_at, captured_at_ist: formatIst(h.captured_at) }));
    const lead = (await this.db.query(`SELECT lead_id, status FROM leads WHERE pass_id = $1 AND buyer_user_id = $2`, [l.pass_id, actor.userId])).rows[0] ?? null;
    const verifiedAt: Date = snap.captured_at;
    return {
      ...base,
      gated: {
        survey: surveyLabel(snap.gated_payload_json.survey_number, snap.gated_payload_json.hissa_number),
        ...snap.gated_payload_json,
        flags: snap.public_summary_json.flags,
        boundary_lock_status: snap.public_summary_json.boundary_lock_status,
        records_source: l.records_source,
        ec_years_covered: l.ec_years_covered,
        media: await this.media.list(l.plot_id),
        snapshot_history: history,
      },
      snapshot_version: snap.snapshot_version,
      verified_at: verifiedAt,
      verified_at_ist: formatIst(verifiedAt),
      proof_id: proofId(snap.snapshot_sha256),
      snapshot_sha256: snap.snapshot_sha256,
      verification_jwt: l.verification_jwt,
      jwk: this.key.publicJwk,
      valid_until: l.expires_at,
      disclaimer: { en: snapshotDisclaimer('en', verifiedAt), kn: snapshotDisclaimer('kn', verifiedAt) },
      lead,
      lang,
    };
  }

  /** GET /api/v1/plots/{plot_id}/report - seller's own report; a watermarked FREE_PREVIEW until a pass is ACTIVE. */
  async plotReport(actor: Actor, plotId: string, lang: Lang) {
    const status = await this.plots.status(actor, plotId, lang);
    const { rows } = await this.db.query(
      `SELECT *, ST_AsGeoJSON(official_cadastral_geom) AS official_geom, ST_AsGeoJSON(walked_gps_geom) AS walked_geom,
              ST_AsGeoJSON(pin_point_geom) AS pin_geom, ec_years_covered::float AS ec_years
         FROM plot_verifications WHERE plot_id = $1`,
      [plotId],
    );
    const p = rows[0];
    const pass = (
      await this.db.query(
        `SELECT pass_id, short_code, status, expires_at, verification_jwt, refresh_credits_remaining FROM listing_passes
          WHERE plot_id = $1 AND status IN ('ACTIVE', 'DISPUTE_HOLD') ORDER BY created_at DESC LIMIT 1`,
        [plotId],
      )
    ).rows[0] ?? null;
    return {
      ...status,
      preview: !pass || pass.status !== 'ACTIVE',
      pass,
      records_source: p.records_source,
      ec_years_covered: p.ec_years,
      gated: buildGatedPayload(p),
      media: await this.media.list(plotId),
      jwk: this.key.publicJwk,
    };
  }

  /** GET /api/v1/plots (seller's plots, newest first) */
  async myPlots(actor: Actor) {
    const { rows } = await this.db.query(
      `SELECT p.plot_id, p.client_capture_uuid, p.capture_mode, p.village, p.village_kn, p.taluk, p.district, p.survey_number, p.hissa_number,
              p.boundary_lock_status, p.overall_sync_status, p.verified_at, p.created_at, p.records_source,
              (SELECT json_build_object('pass_id', l.pass_id, 'short_code', l.short_code, 'status', l.status, 'expires_at', l.expires_at)
                 FROM listing_passes l WHERE l.plot_id = p.plot_id AND l.status <> 'PENDING_PAYMENT' ORDER BY l.created_at DESC LIMIT 1) AS pass,
              (SELECT COUNT(*)::int FROM leads WHERE plot_id = p.plot_id) AS lead_count
         FROM plot_verifications p WHERE p.owner_user_id = $1 ORDER BY p.created_at DESC LIMIT 200`,
      [actor.userId],
    );
    return rows.map((r) => ({ ...r, survey: surveyLabel(r.survey_number, r.hissa_number) }));
  }

  /** POST /api/v1/listings/{short_code}/leads - buyer asks to contact the seller (idempotent per buyer). */
  async createLead(actor: Actor, code: string, body: { message?: string; source?: string; client_message_uuid?: string }) {
    const l = await this.passByCode(code);
    if (l.status !== 'ACTIVE') throw new ApiError(409, 'LISTING_NOT_ACTIVE', 'This listing is not active');
    if (l.owner_user_id === actor.userId) throw new ApiError(400, 'OWN_LISTING', 'This is your own listing');
    const now = this.clock.now();
    const ins = await this.db.query<{ lead_id: string; inserted: boolean }>(
      `INSERT INTO leads (pass_id, plot_id, buyer_user_id, seller_user_id, source, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (pass_id, buyer_user_id) DO UPDATE SET source = leads.source
       RETURNING lead_id, (xmax = 0) AS inserted`,
      [l.pass_id, l.plot_id, actor.userId, l.owner_user_id, body.source?.slice(0, 30) ?? 'app', now],
    );
    const lead = ins.rows[0]!;
    if (lead.inserted) {
      await this.db.query(
        `INSERT INTO verification_events (pass_id, event_type, viewer_user_id, utm_source, created_at) VALUES ($1, 'LEAD_REQUEST', $2, $3, $4)`,
        [l.pass_id, actor.userId, body.source?.slice(0, 50) ?? 'app', now],
      );
      await this.notifier.send({
        userId: l.owner_user_id, kind: 'NEW_LEAD', plotId: l.plot_id,
        title: 'New buyer enquiry', body: `A buyer wants to talk about your ${l.village} listing.`,
      });
    }
    if (body.message?.trim()) await this.postMessage(actor, lead.lead_id, { body: body.message, client_message_uuid: body.client_message_uuid });
    return { lead_id: lead.lead_id, created: lead.inserted };
  }

  private async leadFor(actor: Actor, leadId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(leadId)) throw new ApiError(404, 'LEAD_NOT_FOUND', 'Not found');
    const { rows } = await this.db.query(
      `SELECT l.*, p.village, p.verified_at FROM leads l JOIN plot_verifications p ON p.plot_id = l.plot_id WHERE l.lead_id = $1`,
      [leadId],
    );
    const lead = rows[0];
    if (!lead || (lead.buyer_user_id !== actor.userId && lead.seller_user_id !== actor.userId)) {
      throw new ApiError(404, 'LEAD_NOT_FOUND', 'Not found');
    }
    return lead;
  }

  /** GET /api/v1/leads */
  async myLeads(actor: Actor) {
    const { rows } = await this.db.query(
      `SELECT l.lead_id, l.status, l.site_visit_on, l.site_visit_slot, l.created_at, l.last_message_at, lp.short_code,
              p.village, p.village_kn, p.survey_number, p.hissa_number,
              CASE WHEN l.buyer_user_id = $1 THEN 'BUYER' ELSE 'SELLER' END AS my_side,
              CASE WHEN l.buyer_user_id = $1 THEN s.full_name ELSE b.full_name END AS other_name,
              (SELECT body FROM lead_messages m WHERE m.lead_id = l.lead_id ORDER BY message_id DESC LIMIT 1) AS last_message,
              (SELECT COUNT(*)::int FROM lead_messages m WHERE m.lead_id = l.lead_id AND m.sender_user_id <> $1 AND m.read_at IS NULL) AS unread
         FROM leads l
         JOIN plot_verifications p ON p.plot_id = l.plot_id
         JOIN listing_passes lp ON lp.pass_id = l.pass_id
         JOIN users b ON b.user_id = l.buyer_user_id
         JOIN users s ON s.user_id = l.seller_user_id
        WHERE l.buyer_user_id = $1 OR l.seller_user_id = $1
        ORDER BY COALESCE(l.last_message_at, l.created_at) DESC LIMIT 200`,
      [actor.userId],
    );
    return rows.map(({ other_name, survey_number, hissa_number, ...r }) => ({
      ...r,
      other_first_name: firstName(other_name),
      // Buyers see the survey number only once they're in a conversation about it.
      survey: surveyLabel(survey_number, hissa_number),
    }));
  }

  /** GET /api/v1/leads/{id}/messages?after= */
  async messages(actor: Actor, leadId: string, after = 0) {
    const lead = await this.leadFor(actor, leadId);
    const { rows } = await this.db.query(
      `SELECT message_id::int AS message_id, sender_user_id, body, created_at, client_message_uuid
         FROM lead_messages WHERE lead_id = $1 AND message_id > $2 ORDER BY message_id LIMIT 200`,
      [leadId, after],
    );
    await this.db.query(
      `UPDATE lead_messages SET read_at = $3 WHERE lead_id = $1 AND sender_user_id <> $2 AND read_at IS NULL`,
      [leadId, actor.userId, this.clock.now()],
    );
    return {
      lead_id: leadId,
      status: lead.status,
      my_side: lead.buyer_user_id === actor.userId ? 'BUYER' : 'SELLER',
      site_visit_on: lead.site_visit_on,
      site_visit_slot: lead.site_visit_slot,
      messages: rows.map((m) => ({ ...m, mine: m.sender_user_id === actor.userId, sender_user_id: undefined })),
    };
  }

  /** POST /api/v1/leads/{id}/messages - idempotent on client_message_uuid (sent from the outbox). */
  async postMessage(actor: Actor, leadId: string, body: { body: string; client_message_uuid?: string }) {
    const lead = await this.leadFor(actor, leadId);
    if (lead.status === 'CLOSED') throw new ApiError(409, 'LEAD_CLOSED', 'This conversation is closed');
    const text = body.body.trim();
    if (!text || text.length > 1000) throw new ApiError(400, 'BAD_MESSAGE', 'Message must be 1-1000 characters');
    const now = this.clock.now();
    const { rows } = await this.db.query(
      `INSERT INTO lead_messages (lead_id, sender_user_id, client_message_uuid, body, created_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (client_message_uuid) DO NOTHING RETURNING message_id::int AS message_id, created_at`,
      [leadId, actor.userId, body.client_message_uuid ?? null, text, now],
    );
    if (!rows[0]) {
      const prev = (await this.db.query(`SELECT message_id::int AS message_id, created_at FROM lead_messages WHERE client_message_uuid = $1`, [body.client_message_uuid])).rows[0];
      return { ...prev, idempotent_replay: true };
    }
    await this.db.query(`UPDATE leads SET last_message_at = $2 WHERE lead_id = $1`, [leadId, now]);
    await this.db.query(
      `INSERT INTO verification_events (pass_id, event_type, viewer_user_id, utm_source, created_at) VALUES ($1, 'CHAT_MESSAGE', $2, 'app', $3)`,
      [lead.pass_id, actor.userId, now],
    );
    const to = lead.buyer_user_id === actor.userId ? lead.seller_user_id : lead.buyer_user_id;
    await this.notifier.send({ userId: to, kind: 'CHAT_MESSAGE', plotId: lead.plot_id, title: 'New message', body: text.slice(0, 80) });
    return { ...rows[0], idempotent_replay: false };
  }

  /**
   * POST /api/v1/leads/{id}/site-visit - buyer proposes a date and slot. If the record snapshot is
   * older than 7 days, a refresh is started on the seller's pass so the buyer visits on fresh records
   * (blueprint 6.2 step 3).
   */
  async requestSiteVisit(actor: Actor, leadId: string, body: { date: string; slot: 'MORNING' | 'AFTERNOON' | 'EVENING' }) {
    const lead = await this.leadFor(actor, leadId);
    if (lead.buyer_user_id !== actor.userId) throw new ApiError(403, 'FORBIDDEN', 'Only the buyer can request a site visit');
    const now = this.clock.now();
    const day = new Date(`${body.date}T00:00:00+05:30`);
    const todayIst = new Date(now.getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
    if (Number.isNaN(day.getTime()) || body.date < todayIst || day.getTime() - now.getTime() > 60 * 86400000) {
      throw new ApiError(400, 'BAD_VISIT_DATE', 'Pick a date between today and the next 60 days');
    }
    await this.db.query(`UPDATE leads SET status = 'VISIT_REQUESTED', site_visit_on = $2, site_visit_slot = $3 WHERE lead_id = $1`, [leadId, body.date, body.slot]);
    await this.db.query(
      `INSERT INTO verification_events (pass_id, event_type, viewer_user_id, utm_source, created_at) VALUES ($1, 'SITE_VISIT_REQUEST', $2, 'app', $3)`,
      [lead.pass_id, actor.userId, now],
    );
    const slotEn = { MORNING: 'morning', AFTERNOON: 'afternoon', EVENING: 'evening' }[body.slot];
    await this.postMessage(actor, leadId, { body: `Site visit requested: ${body.date}, ${slotEn}.` });
    await this.notifier.send({ userId: lead.seller_user_id, kind: 'SITE_VISIT', plotId: lead.plot_id, title: 'Site visit request', body: `${body.date}, ${slotEn}` });

    let autoRefresh: string | null = null;
    const ageDays = lead.verified_at ? (now.getTime() - new Date(lead.verified_at).getTime()) / 86400000 : 0;
    if (ageDays > SNAPSHOT_STALE_DAYS) {
      try {
        await this.plots.refresh({ userId: lead.seller_user_id, role: 'OWNER' }, lead.plot_id);
        autoRefresh = 'STARTED';
      } catch (e) {
        autoRefresh = (e as ApiError).code ?? 'FAILED';
      }
    }
    return { lead_id: leadId, status: 'VISIT_REQUESTED', site_visit_on: body.date, site_visit_slot: body.slot, auto_refresh: autoRefresh };
  }

  /** GET /api/v1/plots/{plot_id}/analytics - attribution for the seller / broker. */
  async analytics(actor: Actor, plotId: string) {
    await this.plots.loadOwnedPlot(actor, plotId);
    const byType = await this.db.query<{ event_type: string; n: number }>(
      `SELECT e.event_type, COUNT(*)::int AS n FROM verification_events e JOIN listing_passes l ON l.pass_id = e.pass_id
        WHERE l.plot_id = $1 GROUP BY e.event_type`,
      [plotId],
    );
    const bySource = await this.db.query<{ utm_source: string; n: number }>(
      `SELECT CASE WHEN e.event_type = 'APP_LISTING_VIEW' THEN 'app' ELSE COALESCE(e.utm_source, 'direct') END AS utm_source, COUNT(*)::int AS n
         FROM verification_events e JOIN listing_passes l ON l.pass_id = e.pass_id
        WHERE l.plot_id = $1 AND e.event_type IN ('PUBLIC_WEB_VIEW', 'QR_SCAN', 'APP_LISTING_VIEW') GROUP BY 1 ORDER BY 2 DESC`,
      [plotId],
    );
    const daily = await this.db.query<{ day: string; views: number; leads: number }>(
      `SELECT to_char(d, 'YYYY-MM-DD') AS day,
              COUNT(*) FILTER (WHERE e.event_type IN ('PUBLIC_WEB_VIEW', 'QR_SCAN', 'APP_LISTING_VIEW'))::int AS views,
              COUNT(*) FILTER (WHERE e.event_type = 'LEAD_REQUEST')::int AS leads
         FROM generate_series(($2::timestamptz AT TIME ZONE 'Asia/Kolkata')::date - 29, ($2::timestamptz AT TIME ZONE 'Asia/Kolkata')::date, '1 day') d
         LEFT JOIN verification_events e ON (e.created_at AT TIME ZONE 'Asia/Kolkata')::date = d
              AND e.pass_id IN (SELECT pass_id FROM listing_passes WHERE plot_id = $1)
        GROUP BY d ORDER BY d`,
      [plotId, this.clock.now()],
    );
    const leads = await this.db.query<{ total: number; visits: number }>(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'VISIT_REQUESTED')::int AS visits FROM leads WHERE plot_id = $1`,
      [plotId],
    );
    const t = Object.fromEntries(byType.rows.map((r) => [r.event_type, r.n]));
    const views = (t.PUBLIC_WEB_VIEW ?? 0) + (t.QR_SCAN ?? 0);
    const allViews = views + (t.APP_LISTING_VIEW ?? 0);
    const igClicks = bySource.rows.filter((r) => r.utm_source.startsWith('ig')).reduce((a, r) => a + r.n, 0);
    return {
      plot_id: plotId,
      totals: {
        public_views: views,
        qr_scans: t.QR_SCAN ?? 0,
        instagram_clicks: igClicks,
        app_deep_links: t.APP_DEEP_LINK ?? 0,
        app_listing_views: t.APP_LISTING_VIEW ?? 0,
        leads: leads.rows[0]!.total,
        site_visit_requests: leads.rows[0]!.visits,
        chat_messages: t.CHAT_MESSAGE ?? 0,
        disputes: t.DISPUTE_REPORTED ?? 0,
      },
      // Every view counts, whether it came through the public page, a QR scan or the app.
      lead_conversion_pct: allViews ? Math.round((leads.rows[0]!.total / allViews) * 1000) / 10 : 0,
      by_source: bySource.rows,
      daily: daily.rows,
    };
  }
}
