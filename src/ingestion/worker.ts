import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { Clock } from '../clock.js';
import type { AppConfig } from '../config.js';
import { withTx, type Db, type DbClient } from '../db.js';
import type { Notifier } from '../notify.js';
import type { AdapterSet } from './adapters/mockAdapters.js';
import { applySourceResult, finalizeSnapshot, recomputeOverall } from './apply.js';
import { decideRetry } from './backoff.js';
import { CircuitBreaker } from './circuitBreaker.js';
import { GovtSourceError, SOURCE_STATUS_COLUMN, type PlotContext, type SourceName, type SourceStatus } from './types.js';

/** RUNNING jobs whose worker died are re-claimed after this lease. */
export const JOB_LEASE_SECONDS = 300;

interface JobRow {
  job_id: string;
  plot_id: string;
  source_name: SourceName;
  attempt_count: number;
  max_attempts: number;
  created_at: Date;
  snapshot_version: number;
}

export interface WorkerDeps {
  db: Db;
  redis: Redis;
  clock: Clock;
  config: AppConfig;
  adapters: AdapterSet;
  notifier: Notifier;
  /** After a COMPLETE snapshot is sealed (e.g. re-sign the live pass JWT and re-render the ad kit). */
  onSnapshotSealed?: (plotId: string) => Promise<void>;
  log?: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void; error: (o: object, m: string) => void };
}

export type JobOutcome = 'SUCCEEDED' | 'RETRY_SCHEDULED' | 'FAILED_FINAL' | 'CIRCUIT_OPEN_DEFERRED' | 'STALE_SKIPPED';

export class IngestionWorker {
  readonly workerId = `worker-${randomUUID().slice(0, 8)}`;
  private readonly breaker: CircuitBreaker;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly deps: WorkerDeps) {
    this.breaker = new CircuitBreaker(deps.redis, deps.config.circuitFailureThreshold, deps.config.circuitOpenSeconds);
  }

  get circuitBreaker(): CircuitBreaker {
    return this.breaker;
  }

  /** Claim due jobs with FOR UPDATE SKIP LOCKED (safe with many workers) and mark them RUNNING. */
  async claim(limit: number): Promise<JobRow[]> {
    const now = this.deps.clock.now();
    const leaseCutoff = new Date(now.getTime() - JOB_LEASE_SECONDS * 1000);
    return withTx(this.deps.db, async (c) => {
      const { rows } = await c.query<JobRow>(
        `UPDATE ingestion_jobs j
            SET status = 'RUNNING', locked_by = $3, locked_at = $1, updated_at = $1
          WHERE j.job_id IN (
                SELECT job_id FROM ingestion_jobs
                 WHERE (status = 'PENDING' AND next_retry_at <= $1)
                    OR (status = 'RUNNING' AND locked_at < $4)
                 ORDER BY next_retry_at
                 LIMIT $2
                 FOR UPDATE SKIP LOCKED)
        RETURNING j.job_id, j.plot_id, j.source_name, j.attempt_count, j.max_attempts, j.created_at, j.snapshot_version`,
        [now, limit, this.workerId, leaseCutoff],
      );
      return rows;
    });
  }

  /** Process every job that is due right now. Returns the outcomes (handy for tests and the dev endpoint). */
  async runOnce(limit = 20): Promise<{ job_id: string; source: SourceName; outcome: JobOutcome }[]> {
    const jobs = await this.claim(limit);
    const results = [];
    for (const job of jobs) {
      const outcome = await this.process(job);
      results.push({ job_id: job.job_id, source: job.source_name, outcome });
    }
    return results;
  }

  start(): void {
    if (this.timer) return;
    const tick = async () => {
      if (this.running) return;
      this.running = true;
      try {
        await this.runOnce();
      } catch (err) {
        this.deps.log?.error({ err }, 'ingestion worker tick failed');
      } finally {
        this.running = false;
      }
    };
    this.timer = setInterval(tick, this.deps.config.workerPollMs);
    void tick();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    while (this.running) await new Promise((r) => setTimeout(r, 20));
  }

  private async loadContext(plotId: string): Promise<(PlotContext & { snapshot_version: number }) | null> {
    const { rows } = await this.deps.db.query<PlotContext & { snapshot_version: number }>(
      `SELECT plot_id, state_code, district, taluk, hobli, village, survey_number, hissa_number, snapshot_version,
              ST_AsGeoJSON(official_cadastral_geom) AS official_geom_geojson
         FROM plot_verifications WHERE plot_id = $1`,
      [plotId],
    );
    return rows[0] ?? null;
  }

  private async callWithTimeout<T>(fn: (signal: AbortSignal) => Promise<T>, source: SourceName): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.deps.config.govtCallTimeoutMs);
    try {
      return await Promise.race([
        fn(controller.signal),
        new Promise<never>((_, reject) =>
          controller.signal.addEventListener(
            'abort',
            () => reject(new GovtSourceError(source, null, 'TIMEOUT', `${source} call timed out`)),
            { once: true },
          ),
        ),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  async process(job: JobRow): Promise<JobOutcome> {
    const { clock, config } = this.deps;
    const source = job.source_name;
    const ctx = await this.loadContext(job.plot_id);
    if (!ctx || ctx.snapshot_version !== job.snapshot_version) {
      await this.deps.db.query(
        `UPDATE ingestion_jobs SET status = 'FAILED_FINAL', last_error_code = 'STALE_SNAPSHOT_VERSION', updated_at = $2 WHERE job_id = $1`,
        [job.job_id, clock.now()],
      );
      return 'STALE_SKIPPED';
    }

    // Circuit open: do not hit the portal; push the job past the open window without burning an attempt.
    const openFor = await this.breaker.openRemainingSeconds(source);
    if (openFor > 0) {
      const now = clock.now();
      await withTx(this.deps.db, async (c) => {
        await c.query(
          `UPDATE ingestion_jobs SET status = 'PENDING', next_retry_at = $2, last_error_code = 'CIRCUIT_OPEN',
                  locked_by = NULL, locked_at = NULL, updated_at = $3 WHERE job_id = $1`,
          [job.job_id, new Date(now.getTime() + openFor * 1000), now],
        );
        await this.setSourceStatus(c, job.plot_id, source, 'QUEUED_SERVER_BUSY');
      });
      return 'CIRCUIT_OPEN_DEFERRED';
    }

    let result: unknown;
    try {
      result = await this.callWithTimeout((signal) => this.deps.adapters[source].fetch(ctx, signal), source);
    } catch (err) {
      return this.handleFailure(job, err);
    }

    await this.breaker.recordSuccess(source);
    const now = clock.now();
    let completed = false;
    await withTx(this.deps.db, async (c) => {
      // Row lock serialises the four source jobs of one plot, so the snapshot is sealed exactly once.
      await c.query(`SELECT 1 FROM plot_verifications WHERE plot_id = $1 FOR UPDATE`, [job.plot_id]);
      await applySourceResult(c, job.plot_id, source, result);
      await c.query(
        `UPDATE ingestion_jobs SET status = 'SUCCEEDED', attempt_count = attempt_count + 1, last_error_code = NULL,
                last_http_status = 200, locked_by = NULL, locked_at = NULL, updated_at = $2 WHERE job_id = $1`,
        [job.job_id, now],
      );
      await this.setSourceStatus(c, job.plot_id, source, 'VERIFIED');
      const overall = await recomputeOverall(c, job.plot_id);
      if (overall === 'COMPLETE') {
        await finalizeSnapshot(c, job.plot_id, now);
        completed = true;
      }
    });
    if (completed) {
      await this.notifyComplete(job.plot_id);
      await this.deps.onSnapshotSealed?.(job.plot_id);
    }
    this.deps.log?.info({ job_id: job.job_id, source, plot_id: job.plot_id }, 'ingestion job succeeded');
    return 'SUCCEEDED';
  }

  private async handleFailure(job: JobRow, err: unknown): Promise<JobOutcome> {
    const { clock, config } = this.deps;
    const source = job.source_name;
    const now = clock.now();
    const govtErr =
      err instanceof GovtSourceError ? err : new GovtSourceError(source, null, 'INTERNAL_ERROR', String((err as Error)?.message ?? err));
    const attempts = job.attempt_count + 1;

    if (govtErr.retryable && govtErr.code !== 'INTERNAL_ERROR') {
      const tripped = await this.breaker.recordFailure(source);
      if (tripped) this.deps.log?.warn({ source }, `circuit:${source}:open tripped`);
    }

    const decision = govtErr.retryable
      ? decideRetry({
          attemptCount: attempts,
          maxAttempts: job.max_attempts,
          jobCreatedAt: job.created_at,
          now,
          schedule: config.retryBackoffSeconds,
          windowHours: config.retryWindowHours,
        })
      : ({ kind: 'GIVE_UP', reason: 'NON_RETRYABLE' } as const);

    let failedFinal = false;
    await withTx(this.deps.db, async (c: DbClient) => {
      await c.query(`SELECT 1 FROM plot_verifications WHERE plot_id = $1 FOR UPDATE`, [job.plot_id]);
      if (decision.kind === 'RETRY') {
        await c.query(
          `UPDATE ingestion_jobs SET status = 'PENDING', attempt_count = $2, next_retry_at = $3, last_error_code = $4,
                  last_http_status = $5, locked_by = NULL, locked_at = NULL, updated_at = $6 WHERE job_id = $1`,
          [job.job_id, attempts, decision.nextRetryAt, govtErr.code, govtErr.httpStatus, now],
        );
        await this.setSourceStatus(c, job.plot_id, source, 'QUEUED_SERVER_BUSY');
      } else {
        const lastError = decision.reason === 'NON_RETRYABLE' ? govtErr.code : `${govtErr.code}:${decision.reason}`;
        await c.query(
          `UPDATE ingestion_jobs SET status = 'FAILED_FINAL', attempt_count = $2, last_error_code = $3,
                  last_http_status = $4, locked_by = NULL, locked_at = NULL, updated_at = $5 WHERE job_id = $1`,
          [job.job_id, attempts, lastError, govtErr.httpStatus, now],
        );
        await this.setSourceStatus(c, job.plot_id, source, govtErr.httpStatus === 404 ? 'NOT_FOUND' : 'FAILED');
        failedFinal = true;
      }
      await recomputeOverall(c, job.plot_id);
    });
    this.deps.log?.warn(
      { job_id: job.job_id, source, plot_id: job.plot_id, code: govtErr.code, attempts, decision: decision.kind },
      'ingestion job failed',
    );
    return failedFinal ? 'FAILED_FINAL' : 'RETRY_SCHEDULED';
  }

  private async setSourceStatus(c: DbClient, plotId: string, source: SourceName, status: SourceStatus): Promise<void> {
    const column = SOURCE_STATUS_COLUMN[source]; // fixed whitelist, never user input
    await c.query(`UPDATE plot_verifications SET ${column} = $2, updated_at = NOW() WHERE plot_id = $1`, [plotId, status]);
  }

  private async notifyComplete(plotId: string): Promise<void> {
    const { rows } = await this.deps.db.query<{ owner_user_id: string; snapshot_version: number }>(
      `SELECT owner_user_id, snapshot_version FROM plot_verifications WHERE plot_id = $1`,
      [plotId],
    );
    const row = rows[0];
    if (!row) return;
    await this.deps.notifier.send({
      userId: row.owner_user_id,
      kind: 'SYNC_COMPLETE',
      plotId,
      title: 'BhoomiProof: records verified',
      body: `All govt record checks are complete for your plot (snapshot v${row.snapshot_version}).`,
    });
  }
}
