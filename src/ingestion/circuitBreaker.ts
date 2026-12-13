import type { Redis } from 'ioredis';
import type { SourceName } from './types.js';

/**
 * Redis circuit breaker (blueprint 6.2.2): after N consecutive failures against one govt source,
 * set circuit:{source}:open for 10 minutes. While open, workers do not call the source.
 * When the key expires the next call is a half-open trial: one more failure re-opens it at once
 * (the failure counter is only reset by a success).
 */
export class CircuitBreaker {
  constructor(
    private readonly redis: Redis,
    private readonly failureThreshold: number,
    private readonly openSeconds: number,
  ) {}

  static openKey(source: SourceName): string {
    return `circuit:${source}:open`;
  }
  static failuresKey(source: SourceName): string {
    return `circuit:${source}:failures`;
  }

  /** Seconds until the circuit closes, or 0 if it is closed. */
  async openRemainingSeconds(source: SourceName): Promise<number> {
    const ttl = await this.redis.ttl(CircuitBreaker.openKey(source));
    return ttl > 0 ? ttl : 0;
  }

  async isOpen(source: SourceName): Promise<boolean> {
    return (await this.redis.exists(CircuitBreaker.openKey(source))) === 1;
  }

  async recordSuccess(source: SourceName): Promise<void> {
    await this.redis.del(CircuitBreaker.failuresKey(source), CircuitBreaker.openKey(source));
  }

  /** Returns true if this failure tripped (or re-tripped) the circuit. */
  async recordFailure(source: SourceName): Promise<boolean> {
    const failures = await this.redis.incr(CircuitBreaker.failuresKey(source));
    if (failures >= this.failureThreshold) {
      await this.redis.set(CircuitBreaker.openKey(source), String(Date.now()), 'EX', this.openSeconds);
      return true;
    }
    return false;
  }

  async snapshot(sources: readonly SourceName[]): Promise<Record<string, { open: boolean; open_remaining_s: number; consecutive_failures: number }>> {
    const out: Record<string, { open: boolean; open_remaining_s: number; consecutive_failures: number }> = {};
    for (const s of sources) {
      const remaining = await this.openRemainingSeconds(s);
      const failures = Number((await this.redis.get(CircuitBreaker.failuresKey(s))) ?? 0);
      out[s] = { open: remaining > 0, open_remaining_s: remaining, consecutive_failures: failures };
    }
    return out;
  }
}
