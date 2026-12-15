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
  // --- Milestone 2
  razorpayMode: 'mock' | 'live';
  razorpayKeyId: string;
  razorpayKeySecret: string;
  razorpayWebhookSecret: string;
  /** PKCS#8 PEM of the ECDSA P-256 key that signs verification JWTs (ES256). */
  verificationJwtPrivateKeyPem: string | null;
  verificationJwtKid: string;
  /** Where the dev key is persisted when no PEM is configured (never in production). */
  devKeyDir: string;
  cdnBaseUrl: string;
  adKitStorageDir: string;
  kycMatchThreshold: number;
  // --- Milestone 3
  /** Play Store / App Store page for the deferred deep link; empty until the app ships (Milestone 4). */
  appStoreUrl: string;
  publicViewRateLimitPerMinute: number;
  disputeRateLimitPerHour: number;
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
    razorpayMode: process.env.RAZORPAY_MODE === 'live' ? 'live' : 'mock',
    razorpayKeyId: process.env.RAZORPAY_KEY_ID ?? 'rzp_test_mock',
    razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET ?? '',
    razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET ?? '',
    verificationJwtPrivateKeyPem: process.env.VERIFICATION_JWT_PRIVATE_KEY_PEM?.replace(/\\n/g, '\n') || null,
    verificationJwtKid: process.env.VERIFICATION_JWT_KID ?? 'bp-es256-dev',
    devKeyDir: process.env.DEV_KEY_DIR ?? '.keys',
    cdnBaseUrl: (process.env.CDN_BASE_URL ?? `http://localhost:${num('PORT', 8080)}/cdn`).replace(/\/$/, ''),
    adKitStorageDir: process.env.ADKIT_STORAGE_DIR ?? 'storage/cdn',
    kycMatchThreshold: num('KYC_MATCH_THRESHOLD', 0.85),
    appStoreUrl: process.env.APP_STORE_URL ?? '',
    publicViewRateLimitPerMinute: num('PUBLIC_VIEW_RATE_LIMIT_PER_MINUTE', 120),
    disputeRateLimitPerHour: num('DISPUTE_RATE_LIMIT_PER_HOUR', 5),
    ...overrides,
  };
  if (cfg.authJwtSecret.length < 32) {
    throw new Error('AUTH_JWT_SECRET must be at least 32 characters');
  }
  if (cfg.nodeEnv === 'production' && cfg.authJwtSecret.startsWith('dev-only')) {
    throw new Error('Refusing to start in production with the dev AUTH_JWT_SECRET');
  }
  if (cfg.razorpayWebhookSecret.length < 16) {
    throw new Error('RAZORPAY_WEBHOOK_SECRET must be at least 16 characters');
  }
  if (cfg.razorpayMode === 'live' && (!cfg.razorpayKeyId || !cfg.razorpayKeySecret)) {
    throw new Error('RAZORPAY_MODE=live needs RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET');
  }
  if (cfg.nodeEnv === 'production') {
    if (cfg.razorpayMode !== 'live') throw new Error('Production must use RAZORPAY_MODE=live');
    if (!cfg.verificationJwtPrivateKeyPem) throw new Error('Production needs VERIFICATION_JWT_PRIVATE_KEY_PEM');
  }
  return cfg;
}
