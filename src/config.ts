import 'dotenv/config';

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Env ${name} must be a number`);
  return n;
}

function list(name: string, fallback: number[]): number[] {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = raw.split(',').map((s) => Number(s.trim()));
  if (parsed.length === 0 || parsed.some((n) => !Number.isFinite(n) || n <= 0)) {
    throw new Error(`Env ${name} must be a comma-separated list of positive numbers`);
  }
  return parsed;
}

export interface AppConfig {
  nodeEnv: string;
  port: number;
  databaseUrl: string;
  redisUrl: string;
  authJwtSecret: string;
  publicBaseUrl: string;
  workerEnabled: boolean;
  workerPollMs: number;
  retryBackoffSeconds: number[];
  retryWindowHours: number;
  circuitFailureThreshold: number;
  circuitOpenSeconds: number;
  govtCallTimeoutMs: number;
  devEndpointsEnabled: boolean;
  submitRateLimitPerMinute: number;
  previewRefreshesPerDay: number;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const secret = process.env.AUTH_JWT_SECRET ?? '';
  const cfg: AppConfig = {
    nodeEnv,
    port: num('PORT', 8080),
    databaseUrl: process.env.DATABASE_URL ?? 'postgres://bhoomi:bhoomi@localhost:5432/bhoomiproof',
    redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379/0',
    authJwtSecret: secret,
    publicBaseUrl: process.env.PUBLIC_BASE_URL ?? 'https://bhoomiproof.in',
    workerEnabled: (process.env.WORKER_ENABLED ?? 'true') === 'true',
    workerPollMs: num('WORKER_POLL_MS', 2000),
    retryBackoffSeconds: list('RETRY_BACKOFF_SECONDS', [60, 300, 900, 1800, 3600]),
    retryWindowHours: num('RETRY_WINDOW_HOURS', 48),
    circuitFailureThreshold: num('CIRCUIT_FAILURE_THRESHOLD', 5),
    circuitOpenSeconds: num('CIRCUIT_OPEN_SECONDS', 600),
    govtCallTimeoutMs: num('GOVT_CALL_TIMEOUT_MS', 15000),
    // Dev endpoints (outage toggle, dev login) can never be switched on in production.
    devEndpointsEnabled: nodeEnv !== 'production' && process.env.ENABLE_DEV_ENDPOINTS === 'true',
    submitRateLimitPerMinute: num('SUBMIT_RATE_LIMIT_PER_MINUTE', 30),
    previewRefreshesPerDay: num('PREVIEW_REFRESHES_PER_DAY', 3),
    ...overrides,
  };
  if (cfg.authJwtSecret.length < 32) {
    throw new Error('AUTH_JWT_SECRET must be at least 32 characters');
  }
  if (cfg.nodeEnv === 'production' && cfg.authJwtSecret.startsWith('dev-only')) {
    throw new Error('Refusing to start in production with the dev AUTH_JWT_SECRET');
  }
  return cfg;
}
