/**
 * Govt-portal retry schedule (blueprint 6.2.2): 1m -> 5m -> 15m -> 30m -> 60m, the last step
 * repeating, for up to 48 hours.
 */
export function backoffSeconds(attemptCount: number, schedule: number[]): number {
  if (attemptCount < 1) throw new Error('attemptCount starts at 1 (the failed attempt just made)');
  if (schedule.length === 0) throw new Error('empty backoff schedule');
  return schedule[Math.min(attemptCount, schedule.length) - 1]!;
}

/** Attempts that fit in the retry window: the first call plus every scheduled retry inside it. */
export function maxAttemptsForWindow(schedule: number[], windowHours: number): number {
  const windowSec = windowHours * 3600;
  let elapsed = 0;
  let attempts = 1; // the initial call
  while (true) {
    const next = backoffSeconds(attempts, schedule);
    if (elapsed + next > windowSec) break;
    elapsed += next;
    attempts += 1;
  }
  return attempts;
}

export type RetryDecision =
  | { kind: 'RETRY'; nextRetryAt: Date; delaySeconds: number }
  | { kind: 'GIVE_UP'; reason: 'MAX_ATTEMPTS' | 'RETRY_WINDOW_EXPIRED' };

export function decideRetry(opts: {
  attemptCount: number; // including the attempt that just failed
  maxAttempts: number;
  jobCreatedAt: Date;
  now: Date;
  schedule: number[];
  windowHours: number;
}): RetryDecision {
  if (opts.attemptCount >= opts.maxAttempts) return { kind: 'GIVE_UP', reason: 'MAX_ATTEMPTS' };
  const delaySeconds = backoffSeconds(opts.attemptCount, opts.schedule);
  const nextRetryAt = new Date(opts.now.getTime() + delaySeconds * 1000);
  const deadline = opts.jobCreatedAt.getTime() + opts.windowHours * 3600 * 1000;
  if (nextRetryAt.getTime() > deadline) return { kind: 'GIVE_UP', reason: 'RETRY_WINDOW_EXPIRED' };
  return { kind: 'RETRY', nextRetryAt, delaySeconds };
}
