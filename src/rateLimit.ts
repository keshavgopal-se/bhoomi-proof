import type { Redis } from 'ioredis';
import { ApiError } from './errors.js';

/** Fixed-window Redis rate limiter. */
export async function enforceRateLimit(redis: Redis, bucket: string, limit: number, windowSeconds: number, now: Date): Promise<void> {
  const window = Math.floor(now.getTime() / 1000 / windowSeconds);
  const key = `ratelimit:${bucket}:${window}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, windowSeconds + 1);
  if (count > limit) {
    throw new ApiError(429, 'RATE_LIMITED', 'Too many requests, slow down', { retry_after_s: windowSeconds });
  }
}
