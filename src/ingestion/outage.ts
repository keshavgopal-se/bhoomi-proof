import type { Redis } from 'ioredis';
import type { SourceName } from './types.js';

/** Simulated govt-server outage modes for the mock adapters (dev / test only). */
export type OutageMode = 'NONE' | 'HTTP_503' | 'HTTP_500' | 'TIMEOUT';
export const OUTAGE_MODES: OutageMode[] = ['NONE', 'HTTP_503', 'HTTP_500', 'TIMEOUT'];

/** Stored in Redis so the toggle reaches every API and worker process. */
export class OutageSwitch {
  constructor(private readonly redis: Redis) {}

  static key(source: SourceName): string {
    return `mock:outage:${source}`;
  }

  async get(source: SourceName): Promise<OutageMode> {
    const v = await this.redis.get(OutageSwitch.key(source));
    return v && (OUTAGE_MODES as string[]).includes(v) ? (v as OutageMode) : 'NONE';
  }

  async set(source: SourceName, mode: OutageMode): Promise<void> {
    if (mode === 'NONE') await this.redis.del(OutageSwitch.key(source));
    else await this.redis.set(OutageSwitch.key(source), mode);
  }
}
