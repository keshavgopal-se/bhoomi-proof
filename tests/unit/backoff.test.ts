import { describe, expect, it } from 'vitest';
import { backoffSeconds, decideRetry, maxAttemptsForWindow } from '../../src/ingestion/backoff.js';

const SPEC = [60, 300, 900, 1800, 3600];

describe('govt retry backoff (1m -> 5m -> 15m -> 30m -> 60m, 48h)', () => {
  it('follows the blueprint schedule and repeats 60m', () => {
    expect([1, 2, 3, 4, 5, 6, 30].map((a) => backoffSeconds(a, SPEC))).toEqual([60, 300, 900, 1800, 3600, 3600, 3600]);
  });

  it('rejects invalid input', () => {
    expect(() => backoffSeconds(0, SPEC)).toThrow();
    expect(() => backoffSeconds(1, [])).toThrow();
  });

  it('fits 52 attempts in a 48 hour window', () => {
    // initial + 4 escalating retries (51 min) + 47 hourly retries = 52, last one at 47h51m
    expect(maxAttemptsForWindow(SPEC, 48)).toBe(52);
    expect(maxAttemptsForWindow(SPEC, 1)).toBe(5); // 0, +1m, +5m, +15m, +30m = 51m; next +60m would pass 1h
  });

  it('schedules the next retry from now', () => {
    const now = new Date('2026-12-13T10:00:00Z');
    const d = decideRetry({ attemptCount: 2, maxAttempts: 52, jobCreatedAt: now, now, schedule: SPEC, windowHours: 48 });
    expect(d).toEqual({ kind: 'RETRY', delaySeconds: 300, nextRetryAt: new Date('2026-12-13T10:05:00Z') });
  });

  it('gives up at max attempts', () => {
    const now = new Date('2026-12-13T10:00:00Z');
    expect(decideRetry({ attemptCount: 12, maxAttempts: 12, jobCreatedAt: now, now, schedule: SPEC, windowHours: 48 })).toEqual({
      kind: 'GIVE_UP',
      reason: 'MAX_ATTEMPTS',
    });
  });

  it('gives up when the next retry would land after the 48h window', () => {
    const created = new Date('2026-12-13T10:00:00Z');
    const now = new Date('2026-12-15T09:30:00Z'); // 47.5h in; +60m would be 48.5h
    expect(decideRetry({ attemptCount: 9, maxAttempts: 52, jobCreatedAt: created, now, schedule: SPEC, windowHours: 48 })).toEqual({
      kind: 'GIVE_UP',
      reason: 'RETRY_WINDOW_EXPIRED',
    });
  });
});
