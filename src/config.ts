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
  // --- Milestone 4
  /** SMS OTP provider. 'mock' sends nothing and accepts otpTestCode; never allowed in production. */
  otpProvider: 'mock' | 'msg91';
  msg91AuthKey: string;
  msg91TemplateId: string;
  msg91OtpVar: string;
  otpTestCode: string;
  otpTtlSeconds: number;
  /** OTP requests allowed per client IP per hour (SMS pumping protection). */
  otpIpRateLimitPerHour: number;
  /** OTP verify attempts allowed per client IP per 10 minutes. */
  otpVerifyIpRateLimit: number;
  /** Wrap a mock Dishaank parcel around live GPS captures that hit no seeded parcel (dev field testing only). */
  devDynamicPlotFallback: boolean;
  /** Private storage for uploaded PDFs, site photos and field packs (S3/GCS private bucket in production). */
  privateStorageDir: string;
  /** PEM bundle of CA certificates trusted to sign official i-RTC / i-MR / Kaveri EC PDFs. */
  officialDocTrustedCaPem: string | null;
  /** Dev/test only: also trust the local BhoomiProof DEV document-signing CA (generated in devKeyDir). */
  officialDocTrustDevCa: boolean;
  /** Imagery cached into offline field packs: an offline-licensed provider id (see fieldpack/imagery.ts), 'custom', or 'dev-basemap'. */
  fieldpackImageryProvider: string;
  /** XYZ template ({z}/{x}/{y}) for the 'custom' provider, with its attribution. */
  fieldpackImageryUrl: string;
  fieldpackImageryAttribution: string;
  /** Imagery layers the app may stream while online, in menu order. */
  onlineMapLayers: string[];
  /** Optional ArcGIS Location Platform key appended to Esri World Imagery requests. */
  esriApiKey: string;
  /** Set once an EOX commercial licence is signed; unlocks the 2018+ Sentinel-2 cloudless mosaics. */
  eoxCommercialLicense: boolean;
  /** Disk cache for downloaded imagery tiles (one download per tile across all packs). */
  tileCacheDir: string;
  /** Exported web build of the mobile app, served at /app in dev and E2E only. */
  mobileWebDir: string;
  /** Extra browser origins allowed to call the API (Expo web dev server). Dev only. */
  corsOrigins: string[];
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
    otpProvider: process.env.OTP_PROVIDER === 'msg91' ? 'msg91' : 'mock',
    msg91AuthKey: process.env.MSG91_AUTH_KEY ?? '',
    msg91TemplateId: process.env.MSG91_TEMPLATE_ID ?? '',
    msg91OtpVar: process.env.MSG91_OTP_VAR ?? 'otp',
    otpTestCode: process.env.OTP_TEST_CODE ?? '123456',
    otpTtlSeconds: num('OTP_TTL_SECONDS', 300),
    otpIpRateLimitPerHour: num('OTP_IP_RATE_LIMIT_PER_HOUR', 20),
    otpVerifyIpRateLimit: num('OTP_VERIFY_IP_RATE_LIMIT', 30),
    devDynamicPlotFallback: nodeEnv !== 'production' && process.env.DEV_DYNAMIC_PLOT_FALLBACK === 'true',
    privateStorageDir: process.env.PRIVATE_STORAGE_DIR ?? 'storage/private',
    officialDocTrustedCaPem: process.env.OFFICIAL_DOC_TRUSTED_CA_PEM?.replace(/\\n/g, '\n') || null,
    officialDocTrustDevCa: nodeEnv !== 'production' && (process.env.OFFICIAL_DOC_TRUST_DEV_CA ?? 'true') === 'true',
    fieldpackImageryProvider: process.env.FIELDPACK_IMAGERY_PROVIDER ?? (process.env.FIELDPACK_IMAGERY_URL ? 'custom' : 's2cloudless-2016'),
    fieldpackImageryUrl: process.env.FIELDPACK_IMAGERY_URL ?? '',
    fieldpackImageryAttribution: process.env.FIELDPACK_IMAGERY_ATTRIBUTION ?? '',
    onlineMapLayers: (process.env.ONLINE_MAP_LAYERS ?? 'esri-world-imagery,s2cloudless-2016').split(',').map((s) => s.trim()).filter(Boolean),
    esriApiKey: process.env.ESRI_API_KEY ?? '',
    eoxCommercialLicense: process.env.EOX_COMMERCIAL_LICENSE === 'true',
    tileCacheDir: process.env.TILE_CACHE_DIR ?? 'storage/tilecache',
    mobileWebDir: nodeEnv === 'production' ? '' : (process.env.MOBILE_WEB_DIR ?? ''),
    corsOrigins: nodeEnv === 'production' ? [] : (process.env.CORS_ORIGINS ?? 'http://localhost:8081').split(',').map((o) => o.trim()).filter(Boolean),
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
  if (!/^[0-9]{6}$/.test(cfg.otpTestCode)) throw new Error('OTP_TEST_CODE must be 6 digits');
  if (process.env.OTP_PROVIDER && !['mock', 'msg91'].includes(process.env.OTP_PROVIDER)) throw new Error('OTP_PROVIDER must be mock or msg91');
  if (cfg.otpProvider === 'msg91' && (!cfg.msg91AuthKey || !cfg.msg91TemplateId)) throw new Error('OTP_PROVIDER=msg91 needs MSG91_AUTH_KEY and MSG91_TEMPLATE_ID');
  if (cfg.nodeEnv === 'production') {
    if (cfg.otpProvider === 'mock') throw new Error('Production needs a real SMS OTP provider (OTP_PROVIDER)');
    if (cfg.razorpayMode !== 'live') throw new Error('Production must use RAZORPAY_MODE=live');
    if (!cfg.verificationJwtPrivateKeyPem) throw new Error('Production needs VERIFICATION_JWT_PRIVATE_KEY_PEM');
  }
  return cfg;
}
