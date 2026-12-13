import { randomBytes } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import type { Clock } from '../clock.js';
import type { AppConfig } from '../config.js';
import { withTx, type Db } from '../db.js';
import { sha256Hex } from '../domain/snapshot.js';
import { ApiError } from '../errors.js';
import { finalizeSnapshot } from '../ingestion/apply.js';
import { DigiLockerError, type DigiLockerAdapter } from '../kyc/digilocker.js';
import { matchOwner } from '../kyc/nameMatch.js';
import type { Actor, PlotService } from './plotService.js';

const STATE_AUDIENCE = 'bhoomiproof-digilocker-state';
const STATE_TTL_SECONDS = 600;

export class KycService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: AppConfig,
    private readonly plots: PlotService,
    private readonly digilocker: DigiLockerAdapter,
    private readonly onSnapshotSealed?: (plotId: string) => Promise<unknown>,
  ) {}

  private get stateKey() {
    // Separate key from session tokens (derived), so a session token can never pass as OAuth state.
    return new TextEncoder().encode(sha256Hex(`digilocker-state:${this.config.authJwtSecret}`));
  }

  /** POST /api/v1/kyc/digilocker/start - a short-lived signed OAuth `state` bound to user + plot. */
  async start(actor: Actor, plotId: string) {
    const plot = await this.plots.loadOwnedPlot(actor, plotId);
    if (plot.owner_user_id !== actor.userId) throw new ApiError(403, 'FORBIDDEN', 'Only the plot owner can verify ownership');
    const now = Math.floor(this.clock.now().getTime() / 1000);
    const state = await new SignJWT({ plot_id: plotId, nonce: randomBytes(12).toString('hex') })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(actor.userId)
      .setAudience(STATE_AUDIENCE)
      .setIssuedAt(now)
      .setExpirationTime(now + STATE_TTL_SECONDS)
      .sign(this.stateKey);
    return {
      state,
      provider_mode: this.digilocker.mode,
      expires_in_s: STATE_TTL_SECONDS,
      // Mock mode: the app sends one of these as `code` instead of redirecting to DigiLocker.
      mock_code_format: this.digilocker.mode === 'mock' ? 'mock:<Full Name>|<care_of>' : undefined,
    };
  }

  /**
   * POST /api/v1/kyc/digilocker/callback - exchange the code, drop the raw XML, transliterate and
   * Jaro-Winkler match the consented name against the Bhoomi Khatedars (>= 0.85 -> OWNER_VERIFIED).
   */
  async callback(actor: Actor, input: { state: string; code: string }) {
    let claims;
    try {
      ({ payload: claims } = await jwtVerify(input.state, this.stateKey, {
        audience: STATE_AUDIENCE,
        algorithms: ['HS256'],
        currentDate: this.clock.now(),
      }));
    } catch {
      throw new ApiError(400, 'INVALID_STATE', 'DigiLocker state is invalid or expired; start again');
    }
    if (claims.sub !== actor.userId) throw new ApiError(400, 'INVALID_STATE', 'DigiLocker state belongs to another session');
    const plotId = String(claims.plot_id);
    const plot = await this.plots.loadOwnedPlot(actor, plotId);
    const khatedars = plot.raw_bhoomi_snapshot?.rtc?.khatedars as { name_en?: string; name_kn?: string }[] | undefined;
    if (plot.bhoomi_status !== 'VERIFIED' || !khatedars?.length) {
      throw new ApiError(409, 'RTC_NOT_READY', 'Bhoomi RTC owners are not available for this plot yet');
    }

    let identity;
    try {
      const result = await this.digilocker.exchangeCode(input.code);
      identity = result.identity;
      // DPDP: the raw e-Aadhaar XML is never persisted or logged; drop our only reference now.
      result.rawXml = '';
    } catch (err) {
      if (err instanceof DigiLockerError && err.code === 'INVALID_GRANT') throw new ApiError(400, 'INVALID_GRANT', err.message);
      throw new ApiError(502, 'DIGILOCKER_UNAVAILABLE', 'DigiLocker could not be reached, please retry');
    }

    const match = matchOwner(identity, khatedars, this.config.kycMatchThreshold);
    const now = this.clock.now();
    let resealed = false;
    await withTx(this.db, async (c) => {
      await c.query(`SELECT 1 FROM plot_verifications WHERE plot_id = $1 FOR UPDATE`, [plotId]);
      await c.query(
        `INSERT INTO kyc_verifications (plot_id, user_id, kyc_name_sha256, best_score, matched_khatedar_index, matched, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [plotId, actor.userId, sha256Hex(`${plotId}:${identity.full_name.normalize('NFC').toLowerCase()}`),
         match.best_score, match.matched_index, match.matched, now],
      );
      const before = (
        await c.query(`SELECT owner_kyc_verified, overall_sync_status FROM plot_verifications WHERE plot_id = $1`, [plotId])
      ).rows[0];
      if (match.matched && !before.owner_kyc_verified) {
        await c.query(`UPDATE plot_verifications SET owner_kyc_verified = TRUE, updated_at = $2 WHERE plot_id = $1`, [plotId, now]);
        // The Owner-Verified badge is part of the sealed public summary, so a sealed plot gets a new
        // snapshot version carrying it (govt data unchanged).
        if (before.overall_sync_status === 'COMPLETE') {
          await c.query(`UPDATE plot_verifications SET snapshot_version = snapshot_version + 1 WHERE plot_id = $1`, [plotId]);
          await finalizeSnapshot(c, plotId, now);
          resealed = true;
        }
      }
    });
    if (resealed && this.onSnapshotSealed) await this.onSnapshotSealed(plotId);

    return {
      plot_id: plotId,
      owner_kyc_verified: match.matched || plot.owner_kyc_verified,
      matched: match.matched,
      best_score: match.best_score,
      threshold: this.config.kycMatchThreshold,
      matched_khatedar_index: match.matched_index,
      care_of_score: match.care_of_score,
      snapshot_resealed: resealed,
    };
  }
}
