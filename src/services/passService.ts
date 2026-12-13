import type { Clock } from '../clock.js';
import type { AppConfig } from '../config.js';
import { withTx, type Db, type DbClient } from '../db.js';
import { providerFor } from '../domain/landRecordProvider.js';
import { isTierCode, TIERS, type Tier } from '../domain/pricing.js';
import { generateShortCode, publicVerificationUrl } from '../domain/shortCode.js';
import { ApiError } from '../errors.js';
import type { Notifier } from '../notify.js';
import { RazorpayApiError, verifyRazorpaySignature, type RazorpayClient } from '../payments/razorpay.js';
import { proofId, signVerificationJwt, type VerificationKey } from '../tokens/verificationJwt.js';
import { passEligibility, type Actor, type PlotService } from './plotService.js';

export interface PassServiceDeps {
  db: Db;
  clock: Clock;
  config: AppConfig;
  razorpay: RazorpayClient;
  verificationKey: VerificationKey;
  notifier: Notifier;
  plots: PlotService;
  log?: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };
}

const LIVE_PASS_STATUSES = ['PENDING_PAYMENT', 'ACTIVE', 'DISPUTE_HOLD'];

export type WebhookOutcome =
  | 'DUPLICATE'
  | 'PASS_ACTIVATED'
  | 'ADDON_CREDITED'
  | 'ALREADY_PAID'
  | 'AMOUNT_MISMATCH'
  | 'UNKNOWN_ORDER'
  | 'NEEDS_REFUND'
  | 'PAYMENT_FAILED_RECORDED'
  | 'REFUND_REVOKED_PASS'
  | 'REFUND_DEBITED_ADDON'
  | 'PARTIAL_REFUND_NOTED'
  | 'IGNORED';

export class PassService {
  constructor(private readonly d: PassServiceDeps) {}

  /** POST /api/v1/passes/order - Payment Gate Guards, then a Razorpay order. */
  async createOrder(actor: Actor, input: { plot_id: string; tier_code: string }) {
    if (!['OWNER', 'BROKER'].includes(actor.role)) throw new ApiError(403, 'FORBIDDEN', 'Only sellers can buy a Verified Listing Pass');
    if (!isTierCode(input.tier_code)) throw new ApiError(400, 'UNKNOWN_TIER', `Unknown tier_code ${input.tier_code}`);
    const tier = TIERS[input.tier_code];
    if (!tier.orderable) {
      throw new ApiError(422, 'TIER_NOT_AVAILABLE', `${tier.code} is not sold through this endpoint yet`);
    }
    const plot = await this.d.plots.loadOwnedPlot(actor, input.plot_id);
    if (plot.owner_user_id !== actor.userId) throw new ApiError(403, 'FORBIDDEN', 'Only the plot owner can buy a pass');

    // Gate 1: State Geo-Fence via the provider adapter (422 STATE_NOT_SUPPORTED outside KA).
    providerFor(plot.state_code).assertPassPurchasable();

    return tier.kind === 'ADDON' ? this.createAddonOrder(actor, plot, tier) : this.createPassOrder(actor, plot, tier);
  }

  private async createPassOrder(actor: Actor, plot: any, tier: Tier) {
    // Gates 2-5: boundary lock, COMPLETE sync, DPDP consent, area variance <= 20%.
    const gate = passEligibility(plot);
    if (!gate.eligible) {
      throw new ApiError(422, 'PAYMENT_GATE_BLOCKED', 'This plot cannot be sold a Verified Listing Pass yet', {
        blocking_reasons: gate.blocking_reasons,
      });
    }
    const now = this.d.clock.now();

    const pass = await withTx(this.d.db, async (c) => {
      const live = await c.query(
        `SELECT p.pass_id, p.status, p.tier_code, p.created_at, o.razorpay_order_id
           FROM listing_passes p LEFT JOIN payment_orders o ON o.pass_id = p.pass_id AND o.tier_code = p.tier_code
          WHERE p.plot_id = $1 AND p.status = ANY($2) FOR UPDATE OF p`,
        [plot.plot_id, LIVE_PASS_STATUSES],
      );
      const existing = live.rows[0];
      if (existing && existing.status !== 'PENDING_PAYMENT') {
        throw new ApiError(409, 'PASS_ALREADY_ACTIVE', 'This plot already has an active Verified Listing Pass');
      }
      if (existing) {
        // Same tier pending: hand back the same order (double taps, app restarts).
        if (existing.tier_code === tier.code && existing.razorpay_order_id) return { reuse: true, pass_id: existing.pass_id as string, order_id: existing.razorpay_order_id as string };
        await c.query(
          `UPDATE listing_passes SET status = 'PAYMENT_FAILED', revoked_reason = 'SUPERSEDED' WHERE pass_id = $1`,
          [existing.pass_id],
        );
      }
      const ins = await c.query<{ pass_id: string }>(
        `INSERT INTO listing_passes (plot_id, purchased_by, tier_code, status, amount_paise, refresh_credits_remaining, created_at)
         VALUES ($1, $2, $3, 'PENDING_PAYMENT', $4, $5, $6) RETURNING pass_id`,
        [plot.plot_id, actor.userId, tier.code, tier.amountPaise, tier.refreshCredits, now],
      );
      return { reuse: false, pass_id: ins.rows[0]!.pass_id, order_id: null as string | null };
    });

    if (pass.reuse) return this.orderResponse(tier, pass.pass_id, pass.order_id!, plot.plot_id, true);

    let order;
    try {
      order = await this.d.razorpay.createOrder({
        amount: tier.amountPaise,
        currency: 'INR',
        receipt: pass.pass_id,
        notes: { plot_id: plot.plot_id, tier_code: tier.code, user_id: actor.userId, pass_id: pass.pass_id },
      });
    } catch (err) {
      await this.d.db.query(
        `UPDATE listing_passes SET status = 'PAYMENT_FAILED', revoked_reason = 'ORDER_CREATE_FAILED' WHERE pass_id = $1`,
        [pass.pass_id],
      );
      const status = err instanceof RazorpayApiError ? err.httpStatus : null;
      throw new ApiError(502, 'PAYMENT_PROVIDER_ERROR', 'Could not create the Razorpay order, please retry', { provider_status: status });
    }
    await withTx(this.d.db, async (c) => {
      await c.query(`UPDATE listing_passes SET razorpay_order_id = $2 WHERE pass_id = $1`, [pass.pass_id, order.id]);
      await c.query(
        `INSERT INTO payment_orders (razorpay_order_id, user_id, plot_id, pass_id, tier_code, amount_paise, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
        [order.id, actor.userId, plot.plot_id, pass.pass_id, tier.code, tier.amountPaise, now],
      );
    });
    return this.orderResponse(tier, pass.pass_id, order.id, plot.plot_id, false);
  }

  private async createAddonOrder(actor: Actor, plot: any, tier: Tier) {
    const now = this.d.clock.now();
    const active = await this.d.db.query<{ pass_id: string }>(
      `SELECT pass_id FROM listing_passes WHERE plot_id = $1 AND status = 'ACTIVE' AND expires_at > $2 LIMIT 1`,
      [plot.plot_id, now],
    );
    const passId = active.rows[0]?.pass_id;
    if (!passId) throw new ApiError(422, 'NO_ACTIVE_PASS', 'REFRESH_ADDON needs an active Verified Listing Pass on this plot');
    const rowId = (await this.d.db.query<{ id: string }>(`SELECT gen_random_uuid()::text AS id`)).rows[0]!.id;
    let order;
    try {
      order = await this.d.razorpay.createOrder({
        amount: tier.amountPaise,
        currency: 'INR',
        receipt: rowId,
        notes: { plot_id: plot.plot_id, tier_code: tier.code, user_id: actor.userId, pass_id: passId },
      });
    } catch (err) {
      const status = err instanceof RazorpayApiError ? err.httpStatus : null;
      throw new ApiError(502, 'PAYMENT_PROVIDER_ERROR', 'Could not create the Razorpay order, please retry', { provider_status: status });
    }
    await this.d.db.query(
      `INSERT INTO payment_orders (order_row_id, razorpay_order_id, user_id, plot_id, pass_id, tier_code, amount_paise, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
      [rowId, order.id, actor.userId, plot.plot_id, passId, tier.code, tier.amountPaise, now],
    );
    return this.orderResponse(tier, passId, order.id, plot.plot_id, false);
  }

  private orderResponse(tier: Tier, passId: string, orderId: string, plotId: string, reused: boolean) {
    return {
      razorpay_order_id: orderId,
      razorpay_key_id: this.d.config.razorpayKeyId,
      razorpay_mode: this.d.razorpay.mode,
      pass_id: passId,
      plot_id: plotId,
      tier_code: tier.code,
      currency: 'INR',
      amount_paise: tier.amountPaise,
      base_paise: tier.basePaise,
      gst_paise: tier.gstPaise,
      reused_pending_order: reused,
    };
  }

  /**
   * POST /api/v1/webhooks/razorpay. Signature is checked on the raw bytes before anything is
   * parsed; events are deduplicated by razorpay_event_id inside the same transaction that
   * applies them, so a retried delivery can never activate a pass twice.
   */
  async handleWebhook(rawBody: Buffer, signature: string | undefined, eventIdHeader: string | undefined) {
    if (!verifyRazorpaySignature(rawBody, signature, this.d.config.razorpayWebhookSecret)) {
      throw new ApiError(400, 'INVALID_SIGNATURE', 'X-Razorpay-Signature does not match');
    }
    let event: any;
    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new ApiError(400, 'INVALID_JSON', 'Webhook body is not JSON');
    }
    const type = String(event?.event ?? '');
    const entityId = event?.payload?.payment?.entity?.id ?? event?.payload?.refund?.entity?.id ?? '';
    const eventId = (eventIdHeader && eventIdHeader.slice(0, 64)) || `${type}:${entityId}`.slice(0, 64);
    if (!type || !eventId) throw new ApiError(400, 'INVALID_EVENT', 'Missing event type or id');

    let activatedPassId: string | null = null;
    const outcome = await withTx(this.d.db, async (c): Promise<WebhookOutcome> => {
      const dedupe = await c.query(
        `INSERT INTO razorpay_webhook_events (razorpay_event_id, event_type, outcome, received_at)
         VALUES ($1, $2, 'PROCESSING', $3) ON CONFLICT (razorpay_event_id) DO NOTHING RETURNING razorpay_event_id`,
        [eventId, type, this.d.clock.now()],
      );
      if (dedupe.rowCount === 0) return 'DUPLICATE';
      let result: WebhookOutcome;
      if (type === 'payment.captured') {
        const r = await this.onPaymentCaptured(c, event.payload?.payment?.entity ?? {});
        result = r.outcome;
        activatedPassId = r.activatedPassId;
      } else if (type === 'payment.failed') {
        result = await this.onPaymentFailed(c, event.payload?.payment?.entity ?? {});
      } else if (type === 'refund.processed') {
        result = await this.onRefundProcessed(c, event.payload?.refund?.entity ?? {});
      } else {
        result = 'IGNORED';
      }
      await c.query(`UPDATE razorpay_webhook_events SET outcome = $2 WHERE razorpay_event_id = $1`, [eventId, result]);
      return result;
    });

    if (outcome === 'AMOUNT_MISMATCH' || outcome === 'NEEDS_REFUND' || outcome === 'UNKNOWN_ORDER') {
      this.d.log?.warn({ eventId, type, outcome }, 'razorpay webhook needs admin attention');
    }
    if (activatedPassId) await this.notifyActivated(activatedPassId);
    return { event_id: eventId, event: type, outcome };
  }

  private async onPaymentCaptured(c: DbClient, payment: any): Promise<{ outcome: WebhookOutcome; activatedPassId: string | null }> {
    const orderId = String(payment.order_id ?? '');
    const order = (
      await c.query(`SELECT * FROM payment_orders WHERE razorpay_order_id = $1 FOR UPDATE`, [orderId])
    ).rows[0];
    if (!order) return { outcome: 'UNKNOWN_ORDER', activatedPassId: null };
    if (order.status === 'PAID') return { outcome: 'ALREADY_PAID', activatedPassId: null };
    if (Number(payment.amount) !== order.amount_paise || payment.currency !== order.currency) {
      return { outcome: 'AMOUNT_MISMATCH', activatedPassId: null };
    }
    const now = this.d.clock.now();
    await c.query(
      `UPDATE payment_orders SET status = 'PAID', razorpay_payment_id = $2, updated_at = $3 WHERE order_row_id = $1`,
      [order.order_row_id, String(payment.id ?? ''), now],
    );

    const tier = TIERS[order.tier_code as keyof typeof TIERS];
    if (tier.kind === 'ADDON') {
      await c.query(
        `UPDATE listing_passes SET refresh_credits_remaining = refresh_credits_remaining + $2 WHERE pass_id = $1`,
        [order.pass_id, tier.refreshCredits],
      );
      return { outcome: 'ADDON_CREDITED', activatedPassId: null };
    }

    const pass = (await c.query(`SELECT * FROM listing_passes WHERE pass_id = $1 FOR UPDATE`, [order.pass_id])).rows[0];
    if (!pass || !['PENDING_PAYMENT', 'PAYMENT_FAILED'].includes(pass.status)) return { outcome: 'NEEDS_REFUND', activatedPassId: null };
    const otherLive = await c.query(
      `SELECT 1 FROM listing_passes WHERE plot_id = $1 AND pass_id <> $2 AND status = ANY($3)`,
      [pass.plot_id, pass.pass_id, LIVE_PASS_STATUSES],
    );
    if (otherLive.rowCount) return { outcome: 'NEEDS_REFUND', activatedPassId: null };

    await this.activatePass(c, pass, tier, String(payment.id ?? ''), now);
    return { outcome: 'PASS_ACTIVATED', activatedPassId: pass.pass_id };
  }

  /** Activate: validity window, Base62 short_code, ES256 JWT bound to the snapshot hash, queue the ad kit. */
  private async activatePass(c: DbClient, pass: any, tier: Tier, paymentId: string, now: Date) {
    const plot = (
      await c.query(
        `SELECT plot_id, state_code, capture_mode, boundary_lock_status, snapshot_version, snapshot_sha256, verified_at
           FROM plot_verifications WHERE plot_id = $1`,
        [pass.plot_id],
      )
    ).rows[0];
    const expiresAt = new Date(now.getTime() + tier.validityDays! * 86400_000);

    for (let attempt = 0; attempt < 5; attempt++) {
      const shortCode = generateShortCode();
      const jwt = await signVerificationJwt(
        this.d.verificationKey,
        {
          short_code: shortCode,
          plot_id: plot.plot_id,
          tier_code: tier.code,
          state_code: plot.state_code,
          capture_mode: plot.capture_mode,
          boundary_lock_status: plot.boundary_lock_status,
          snapshot_version: plot.snapshot_version,
          snapshot_sha256: plot.snapshot_sha256,
          verified_at: new Date(plot.verified_at).toISOString(),
          token_version: 1,
        },
        { passId: pass.pass_id, validFrom: now, expiresAt, issuedAt: now },
      );
      await c.query('SAVEPOINT short_code');
      try {
        await c.query(
          `UPDATE listing_passes
              SET status = 'ACTIVE', short_code = $2, verification_jwt = $3, jwt_kid = $4, token_version = 1,
                  razorpay_payment_id = $5, valid_from = $6, expires_at = $7, activated_at = $6,
                  refresh_credits_remaining = $8, snapshot_version = $9, snapshot_sha256 = $10,
                  ad_kit_status = 'QUEUED', revoked_reason = NULL
            WHERE pass_id = $1`,
          [pass.pass_id, shortCode, jwt, this.d.verificationKey.kid, paymentId, now, expiresAt, tier.refreshCredits,
           plot.snapshot_version, plot.snapshot_sha256],
        );
        await c.query('RELEASE SAVEPOINT short_code');
        await this.enqueueRender(c, pass.pass_id, plot.snapshot_version, now);
        return;
      } catch (err) {
        await c.query('ROLLBACK TO SAVEPOINT short_code');
        if ((err as { code?: string }).code !== '23505') throw err; // only retry a short_code collision
      }
    }
    throw new Error('Could not allocate a unique short_code');
  }

  private async enqueueRender(c: DbClient, passId: string, snapshotVersion: number, now: Date) {
    await c.query(
      `UPDATE render_jobs SET status = 'FAILED_FINAL', last_error = 'SUPERSEDED', updated_at = $2
        WHERE pass_id = $1 AND status = 'PENDING'`,
      [passId, now],
    );
    await c.query(
      `INSERT INTO render_jobs (pass_id, snapshot_version, next_retry_at, created_at, updated_at)
       VALUES ($1, $2, $3, $3, $3)
       ON CONFLICT (pass_id) WHERE status IN ('PENDING', 'RUNNING') DO NOTHING`,
      [passId, snapshotVersion, now],
    );
  }

  private async onPaymentFailed(c: DbClient, payment: any): Promise<WebhookOutcome> {
    const order = (
      await c.query(`SELECT * FROM payment_orders WHERE razorpay_order_id = $1 FOR UPDATE`, [String(payment.order_id ?? '')])
    ).rows[0];
    if (!order) return 'UNKNOWN_ORDER';
    if (order.status === 'PAID') return 'ALREADY_PAID'; // a late failure for an attempt that was retried successfully
    await c.query(`UPDATE payment_orders SET status = 'FAILED', updated_at = $2 WHERE order_row_id = $1`, [order.order_row_id, this.d.clock.now()]);
    await c.query(
      `UPDATE listing_passes SET status = 'PAYMENT_FAILED', revoked_reason = 'PAYMENT_FAILED'
        WHERE pass_id = $1 AND status = 'PENDING_PAYMENT'`,
      [order.pass_id],
    );
    return 'PAYMENT_FAILED_RECORDED';
  }

  private async onRefundProcessed(c: DbClient, refund: any): Promise<WebhookOutcome> {
    const order = (
      await c.query(`SELECT * FROM payment_orders WHERE razorpay_payment_id = $1 FOR UPDATE`, [String(refund.payment_id ?? '')])
    ).rows[0];
    if (!order) return 'UNKNOWN_ORDER';
    if (Number(refund.amount) < order.amount_paise) return 'PARTIAL_REFUND_NOTED';
    const now = this.d.clock.now();
    await c.query(`UPDATE payment_orders SET status = 'REFUNDED', updated_at = $2 WHERE order_row_id = $1`, [order.order_row_id, now]);
    const tier = TIERS[order.tier_code as keyof typeof TIERS];
    if (tier.kind === 'ADDON') {
      await c.query(
        `UPDATE listing_passes SET refresh_credits_remaining = GREATEST(0, refresh_credits_remaining - $2) WHERE pass_id = $1`,
        [order.pass_id, tier.refreshCredits],
      );
      return 'REFUND_DEBITED_ADDON';
    }
    // A refunded pass is revoked at once: the short_code stops verifying publicly.
    await c.query(
      `UPDATE listing_passes SET status = 'REVOKED', revoked_reason = 'REFUNDED' WHERE pass_id = $1 AND status <> 'REVOKED'`,
      [order.pass_id],
    );
    return 'REFUND_REVOKED_PASS';
  }

  private async notifyActivated(passId: string) {
    const { rows } = await this.d.db.query(`SELECT purchased_by, plot_id FROM listing_passes WHERE pass_id = $1`, [passId]);
    const r = rows[0];
    if (!r) return;
    await this.d.notifier.send({
      userId: r.purchased_by,
      kind: 'PASS_ACTIVE',
      plotId: r.plot_id,
      title: 'BhoomiProof',
      body: 'Your Verified Listing Pass is live! Download your Instagram Ad Kit now.',
    });
  }

  /**
   * After a refresh (or KYC) seals a newer snapshot, re-sign the live pass's JWT against the new
   * snapshot hash (token_version + 1) and re-render the ad kit. The short_code - and so every
   * printed QR code and Instagram link - stays the same.
   */
  async reissueForPlot(plotId: string): Promise<boolean> {
    const now = this.d.clock.now();
    return withTx(this.d.db, async (c) => {
      const pass = (
        await c.query(
          `SELECT * FROM listing_passes WHERE plot_id = $1 AND status IN ('ACTIVE', 'DISPUTE_HOLD') FOR UPDATE`,
          [plotId],
        )
      ).rows[0];
      if (!pass) return false;
      const plot = (
        await c.query(
          `SELECT plot_id, state_code, capture_mode, boundary_lock_status, snapshot_version, snapshot_sha256, verified_at, overall_sync_status
             FROM plot_verifications WHERE plot_id = $1`,
          [plotId],
        )
      ).rows[0];
      if (plot.overall_sync_status !== 'COMPLETE' || plot.snapshot_sha256 === pass.snapshot_sha256) return false;
      const tokenVersion = pass.token_version + 1;
      const jwt = await signVerificationJwt(
        this.d.verificationKey,
        {
          short_code: pass.short_code,
          plot_id: plotId,
          tier_code: pass.tier_code,
          state_code: plot.state_code,
          capture_mode: plot.capture_mode,
          boundary_lock_status: plot.boundary_lock_status,
          snapshot_version: plot.snapshot_version,
          snapshot_sha256: plot.snapshot_sha256,
          verified_at: new Date(plot.verified_at).toISOString(),
          token_version: tokenVersion,
        },
        { passId: pass.pass_id, validFrom: new Date(pass.valid_from), expiresAt: new Date(pass.expires_at), issuedAt: now },
      );
      await c.query(
        `UPDATE listing_passes SET verification_jwt = $2, token_version = $3, jwt_kid = $4, snapshot_version = $5,
                snapshot_sha256 = $6, ad_kit_status = 'QUEUED' WHERE pass_id = $1`,
        [pass.pass_id, jwt, tokenVersion, this.d.verificationKey.kid, plot.snapshot_version, plot.snapshot_sha256],
      );
      await this.enqueueRender(c, pass.pass_id, plot.snapshot_version, now);
      return true;
    });
  }

  /** Mark passes past expires_at as EXPIRED. */
  async expireDuePasses(): Promise<number> {
    const { rowCount } = await this.d.db.query(
      `UPDATE listing_passes SET status = 'EXPIRED' WHERE status = 'ACTIVE' AND expires_at <= $1`,
      [this.d.clock.now()],
    );
    return rowCount ?? 0;
  }

  /** GET /api/v1/passes/{pass_id} - seller view of a pass, its token and ad kit. */
  async getPass(actor: Actor, passId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(passId)) throw new ApiError(404, 'PASS_NOT_FOUND', 'Pass not found');
    const { rows } = await this.d.db.query(`SELECT * FROM listing_passes WHERE pass_id = $1`, [passId]);
    const p = rows[0];
    if (!p || (p.purchased_by !== actor.userId && actor.role !== 'ADMIN')) throw new ApiError(404, 'PASS_NOT_FOUND', 'Pass not found');
    const base = this.d.config.publicBaseUrl;
    return {
      pass_id: p.pass_id,
      plot_id: p.plot_id,
      tier_code: p.tier_code,
      status: p.status,
      amount_paise: p.amount_paise,
      razorpay_order_id: p.razorpay_order_id,
      short_code: p.short_code,
      public_url: p.short_code ? publicVerificationUrl(base, p.short_code) : null,
      qr_urls: p.short_code
        ? { feed: publicVerificationUrl(base, p.short_code, 'ig_feed'), story: publicVerificationUrl(base, p.short_code, 'ig_story') }
        : null,
      verification_jwt: p.verification_jwt,
      jwt_kid: p.jwt_kid,
      token_version: p.token_version,
      snapshot_version: p.snapshot_version,
      proof_id: p.snapshot_sha256 ? proofId(p.snapshot_sha256) : null,
      refresh_credits_remaining: p.refresh_credits_remaining,
      valid_from: p.valid_from,
      expires_at: p.expires_at,
      ad_kit: {
        status: p.ad_kit_status,
        snapshot_version: p.ad_kit_snapshot_version,
        feed_en: p.ig_feed_png_en_url,
        story_en: p.ig_story_png_en_url,
        feed_kn: p.ig_feed_png_kn_url,
        story_kn: p.ig_story_png_kn_url,
      },
    };
  }
}
