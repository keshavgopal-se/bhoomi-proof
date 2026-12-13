import type { Clock } from '../clock.js';
import { withTx, type Db } from '../db.js';
import { publicVerificationUrl } from '../domain/shortCode.js';
import type { Lang } from '../i18n/index.js';
import type { PassService } from '../services/passService.js';
import { renderAd, type AdFormat, type AdKitData } from './renderer.js';
import type { AdKitStorage } from './storage.js';

export interface AdKitWorkerDeps {
  db: Db;
  clock: Clock;
  storage: AdKitStorage;
  passes: PassService;
  publicBaseUrl: string;
  pollMs?: number;
  log?: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void; error: (o: object, m: string) => void };
}

const RENDER_LEASE_SECONDS = 120;
const RETRY_SECONDS = [30, 120, 600, 1800];

export type RenderOutcome = 'RENDERED' | 'RETRY_SCHEDULED' | 'FAILED_FINAL' | 'SKIPPED_INACTIVE';

const VARIANTS: { format: AdFormat; lang: Lang; column: string; src: 'ig_feed' | 'ig_story' }[] = [
  { format: 'FEED', lang: 'en', column: 'ig_feed_png_en_url', src: 'ig_feed' },
  { format: 'STORY', lang: 'en', column: 'ig_story_png_en_url', src: 'ig_story' },
  { format: 'FEED', lang: 'kn', column: 'ig_feed_png_kn_url', src: 'ig_feed' },
  { format: 'STORY', lang: 'kn', column: 'ig_story_png_kn_url', src: 'ig_story' },
];

/** Renders the 4 ad-kit PNGs (Feed/Story x EN/KN) for each queued pass, and expires due passes. */
export class AdKitWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly d: AdKitWorkerDeps) {}

  async runOnce(limit = 5): Promise<{ job_id: string; pass_id: string; outcome: RenderOutcome }[]> {
    await this.d.passes.expireDuePasses();
    const now = this.d.clock.now();
    const jobs = await withTx(this.d.db, async (c) => {
      const { rows } = await c.query(
        `UPDATE render_jobs j SET status = 'RUNNING', locked_at = $1, updated_at = $1, attempt_count = attempt_count + 1
          WHERE j.job_id IN (
                SELECT job_id FROM render_jobs
                 WHERE (status = 'PENDING' AND next_retry_at <= $1)
                    OR (status = 'RUNNING' AND locked_at < $3)
                 ORDER BY next_retry_at LIMIT $2
                 FOR UPDATE SKIP LOCKED)
        RETURNING j.job_id, j.pass_id, j.snapshot_version, j.attempt_count, j.max_attempts`,
        [now, limit, new Date(now.getTime() - RENDER_LEASE_SECONDS * 1000)],
      );
      return rows;
    });
    const out = [];
    for (const job of jobs) out.push({ job_id: job.job_id, pass_id: job.pass_id, outcome: await this.process(job) });
    return out;
  }

  private async process(job: { job_id: string; pass_id: string; snapshot_version: number; attempt_count: number; max_attempts: number }): Promise<RenderOutcome> {
    try {
      const { rows } = await this.d.db.query(
        `SELECT lp.pass_id, lp.short_code, lp.status, lp.snapshot_sha256, lp.snapshot_version AS pass_snapshot_version,
                p.village, p.village_kn, p.taluk, p.taluk_kn, p.district, p.district_kn, p.capture_mode,
                p.boundary_lock_status, p.rtc_match_flag, p.area_variance_pct, p.ptcl_grant_flag, p.ec_status,
                p.road_access_flag, p.eco_buffer_flag, p.groundwater_rating, p.soil_moisture_score,
                p.owner_kyc_verified, p.verified_at
           FROM listing_passes lp JOIN plot_verifications p ON p.plot_id = lp.plot_id
          WHERE lp.pass_id = $1`,
        [job.pass_id],
      );
      const r = rows[0];
      if (!r || !['ACTIVE', 'DISPUTE_HOLD'].includes(r.status) || !r.short_code) {
        await this.finish(job.job_id, 'FAILED_FINAL', 'PASS_NOT_ACTIVE');
        return 'SKIPPED_INACTIVE';
      }
      const base: Omit<AdKitData, 'qrUrl' | 'village' | 'taluk' | 'district'> = {
        shortCode: r.short_code,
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
        verifiedAt: new Date(r.verified_at),
        snapshotSha256: r.snapshot_sha256,
        snapshotVersion: r.pass_snapshot_version,
      };
      const urls: Record<string, string> = {};
      for (const v of VARIANTS) {
        const kn = v.lang === 'kn';
        const ad = await renderAd(
          {
            ...base,
            qrUrl: publicVerificationUrl(this.d.publicBaseUrl, r.short_code, v.src),
            village: (kn && r.village_kn) || r.village,
            taluk: (kn && r.taluk_kn) || r.taluk,
            district: (kn && r.district_kn) || r.district,
          },
          v.lang,
          v.format,
        );
        const key = `adkit/${r.short_code}/v${r.pass_snapshot_version}-${v.format.toLowerCase()}-${v.lang}.png`;
        urls[v.column] = await this.d.storage.put(key, ad.png, 'image/png');
      }
      await withTx(this.d.db, async (c) => {
        // Only publish if the pass still points at the snapshot we rendered (a refresh may have raced us).
        await c.query(
          `UPDATE listing_passes
              SET ig_feed_png_en_url = $2, ig_story_png_en_url = $3, ig_feed_png_kn_url = $4, ig_story_png_kn_url = $5,
                  ad_kit_status = CASE WHEN snapshot_version = $6 THEN 'RENDERED' ELSE ad_kit_status END,
                  ad_kit_snapshot_version = $6
            WHERE pass_id = $1`,
          [job.pass_id, urls.ig_feed_png_en_url, urls.ig_story_png_en_url, urls.ig_feed_png_kn_url, urls.ig_story_png_kn_url,
           r.pass_snapshot_version],
        );
        await c.query(
          `UPDATE render_jobs SET status = 'SUCCEEDED', last_error = NULL, updated_at = $2 WHERE job_id = $1`,
          [job.job_id, this.d.clock.now()],
        );
      });
      this.d.log?.info({ pass_id: job.pass_id, version: r.pass_snapshot_version }, 'ad kit rendered');
      return 'RENDERED';
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.d.log?.error({ pass_id: job.pass_id, err: msg }, 'ad kit render failed');
      if (job.attempt_count >= job.max_attempts) {
        await this.finish(job.job_id, 'FAILED_FINAL', msg);
        await this.d.db.query(`UPDATE listing_passes SET ad_kit_status = 'FAILED' WHERE pass_id = $1`, [job.pass_id]);
        return 'FAILED_FINAL';
      }
      const delay = RETRY_SECONDS[Math.min(job.attempt_count - 1, RETRY_SECONDS.length - 1)]!;
      await this.d.db.query(
        `UPDATE render_jobs SET status = 'PENDING', last_error = $2, next_retry_at = $3, updated_at = $4 WHERE job_id = $1`,
        [job.job_id, msg.slice(0, 500), new Date(this.d.clock.now().getTime() + delay * 1000), this.d.clock.now()],
      );
      return 'RETRY_SCHEDULED';
    }
  }

  private async finish(jobId: string, status: 'FAILED_FINAL' | 'SUCCEEDED', error: string | null) {
    await this.d.db.query(`UPDATE render_jobs SET status = $2, last_error = $3, updated_at = $4 WHERE job_id = $1`, [
      jobId, status, error, this.d.clock.now(),
    ]);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(async () => {
      if (this.running) return;
      this.running = true;
      try {
        await this.runOnce();
      } catch (err) {
        this.d.log?.error({ err: String(err) }, 'ad kit worker tick failed');
      } finally {
        this.running = false;
      }
    }, this.d.pollMs ?? 2000);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    while (this.running) await new Promise((r) => setTimeout(r, 20));
  }
}
