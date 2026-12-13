import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { authenticate, signSessionToken } from './auth.js';
import type { Clock } from './clock.js';
import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import { capabilitiesFor } from './domain/stateRegistry.js';
import { ApiError } from './errors.js';
import { resolveLang } from './i18n/index.js';
import { CircuitBreaker } from './ingestion/circuitBreaker.js';
import { OUTAGE_MODES, OutageSwitch, type OutageMode } from './ingestion/outage.js';
import { SOURCES, type SourceName } from './ingestion/types.js';
import type { IngestionWorker } from './ingestion/worker.js';
import { enforceRateLimit } from './rateLimit.js';
import { PlotService, type Actor } from './services/plotService.js';
import { resolveStateCode } from './spatial/capture.js';

export interface AppDeps {
  config: AppConfig;
  db: Db;
  redis: Redis;
  clock: Clock;
  worker?: IngestionWorker;
  logger?: boolean;
}

const lat = z.number().finite().min(-90).max(90);
const lng = z.number().finite().min(-180).max(180);
const position = z.tuple([lng, lat]).or(z.tuple([lng, lat, z.number()]).transform(([x, y]) => [x, y] as [number, number]));

const SubmitSchema = z
  .object({
    client_capture_uuid: z.uuid(),
    capture_mode: z.enum(['SINGLE_POINT', 'PERIMETER_WALK']),
    pin_point: z.object({ lat, lng, accuracy_m: z.number().nonnegative().max(1000).optional() }).strict().optional(),
    walked_geojson: z
      .object({
        type: z.literal('Polygon'),
        // A perimeter walk is one outer ring: 3+ distinct vertices, capped to keep PostGIS work bounded.
        coordinates: z.array(z.array(position).min(3).max(5000)).length(1),
      })
      .strict()
      .optional(),
    survey_no: z.string().trim().regex(/^[0-9]{1,5}[A-Za-z]?(\/[0-9A-Za-z*]{1,6}){0,2}$/, 'survey_no like 483 or 483/2').optional(),
    hissa_no: z.string().trim().regex(/^[0-9A-Za-z*]{1,6}(\/[0-9A-Za-z*]{1,6})?$/).optional(),
    dpdp_consent: z.boolean().optional(),
    captured_at: z.iso.datetime({ offset: true }).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.capture_mode === 'SINGLE_POINT' && !v.pin_point) ctx.addIssue({ code: 'custom', message: 'pin_point required for SINGLE_POINT' });
    if (v.capture_mode === 'PERIMETER_WALK' && !v.walked_geojson) {
      ctx.addIssue({ code: 'custom', message: 'walked_geojson required for PERIMETER_WALK' });
    }
  });

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Request body is invalid', {
      issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return r.data;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, db, redis, clock } = deps;
  const app = Fastify({
    logger: deps.logger ?? false,
    bodyLimit: 1024 * 1024, // walked polygons are capped at 5000 vertices
    trustProxy: true,
  });
  const plots = new PlotService(db, redis, clock, config);
  const outages = new OutageSwitch(redis);

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof ApiError) {
      return reply.status(err.statusCode).send({ error: err.code, message: err.message, ...(err.details ?? {}) });
    }
    const e = err as { statusCode?: number; code?: string; message?: string };
    if (e.statusCode && e.statusCode < 500) {
      return reply.status(e.statusCode).send({ error: e.code ?? 'BAD_REQUEST', message: e.message });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.status(500).send({ error: 'INTERNAL_ERROR', message: 'Something went wrong' });
  });

  const actorOf = (req: FastifyRequest): Promise<Actor> => authenticate(req, config.authJwtSecret);
  const requireAdmin = async (req: FastifyRequest): Promise<Actor> => {
    const actor = await actorOf(req);
    if (actor.role !== 'ADMIN') throw new ApiError(403, 'FORBIDDEN', 'Admin role required');
    return actor;
  };
  const langOf = (req: FastifyRequest) =>
    resolveLang((req.query as Record<string, string> | undefined)?.lang, req.headers['accept-language']);

  app.get('/healthz', async () => {
    await db.query('SELECT 1');
    await redis.ping();
    return { ok: true, service: 'bhoomiproof-api' };
  });

  // --- Plots -------------------------------------------------------------------------------
  app.post('/api/v1/plots/submit', async (req, reply: FastifyReply) => {
    const actor = await actorOf(req);
    if (actor.role === 'BUYER') throw new ApiError(403, 'FORBIDDEN', 'Buyers cannot submit seller captures');
    await enforceRateLimit(redis, `submit:${actor.userId}`, config.submitRateLimitPerMinute, 60, clock.now());
    const body = parseBody(SubmitSchema, req.body);
    const { created, plotId } = await plots.submit(actor, body);
    const status = await plots.status(actor, plotId, langOf(req));
    return reply
      .status(created ? 202 : 200)
      .header('Location', `/api/v1/plots/${plotId}/status`)
      .send({ ...status, idempotent_replay: !created, status_url: `/api/v1/plots/${plotId}/status` });
  });

  app.get('/api/v1/plots/:plotId/status', async (req) => {
    const actor = await actorOf(req);
    return plots.status(actor, (req.params as { plotId: string }).plotId, langOf(req));
  });

  app.get('/api/v1/plots/:plotId/snapshots', async (req) => {
    const actor = await actorOf(req);
    return { snapshots: await plots.snapshots(actor, (req.params as { plotId: string }).plotId) };
  });

  app.post('/api/v1/plots/:plotId/refresh', async (req, reply) => {
    const actor = await actorOf(req);
    const result = await plots.refresh(actor, (req.params as { plotId: string }).plotId);
    return reply.status(202).send(result);
  });

  // --- State capability lookup (Geo-Fence) -------------------------------------------------
  app.get('/api/v1/geo/capabilities', async (req) => {
    const q = parseBody(
      z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180), lang: z.string().optional() }),
      req.query,
    );
    const stateCode = await resolveStateCode(db, JSON.stringify({ type: 'Point', coordinates: [q.lng, q.lat] }));
    return { state_code: stateCode ?? 'OUTSIDE_KA', capabilities: capabilitiesFor(stateCode) };
  });

  // --- Dev-only endpoints (never registered in production) ---------------------------------
  if (config.devEndpointsEnabled) {
    app.post('/api/v1/dev/login', async (req) => {
      const body = parseBody(
        z
          .object({
            phone_e164: z.string().regex(/^\+91[6-9][0-9]{9}$/, 'Indian mobile number in E.164, e.g. +919900000001'),
            role: z.enum(['OWNER', 'BROKER', 'BUYER', 'ADMIN']).default('OWNER'),
            full_name: z.string().max(120).optional(),
          })
          .strict(),
        req.body,
      );
      const { rows } = await db.query<{ user_id: string; role: Actor['role'] }>(
        `INSERT INTO users (phone_e164, full_name, role) VALUES ($1, $2, $3)
         ON CONFLICT (phone_e164) DO UPDATE SET role = EXCLUDED.role, full_name = COALESCE(EXCLUDED.full_name, users.full_name)
         RETURNING user_id, role`,
        [body.phone_e164, body.full_name ?? null, body.role],
      );
      const user = rows[0]!;
      const token = await signSessionToken(config.authJwtSecret, { userId: user.user_id, role: user.role });
      return { user_id: user.user_id, role: user.role, token };
    });

    app.get('/api/v1/dev/outages', async (req) => {
      await requireAdmin(req);
      const breaker = new CircuitBreaker(redis, config.circuitFailureThreshold, config.circuitOpenSeconds);
      const modes: Record<string, OutageMode> = {};
      for (const s of SOURCES) modes[s] = await outages.get(s);
      return { outages: modes, circuits: await breaker.snapshot(SOURCES) };
    });

    app.put('/api/v1/dev/outages/:source', async (req) => {
      await requireAdmin(req);
      const source = (req.params as { source: string }).source.toUpperCase();
      if (!(SOURCES as readonly string[]).includes(source)) throw new ApiError(404, 'UNKNOWN_SOURCE', `Unknown source ${source}`);
      const body = parseBody(z.object({ mode: z.enum(OUTAGE_MODES as [OutageMode, ...OutageMode[]]) }).strict(), req.body);
      await outages.set(source as SourceName, body.mode);
      return { source, mode: body.mode };
    });

    app.post('/api/v1/dev/circuits/reset', async (req) => {
      await requireAdmin(req);
      for (const s of SOURCES) await redis.del(CircuitBreaker.openKey(s), CircuitBreaker.failuresKey(s));
      return { reset: SOURCES };
    });

    /** Make every PENDING job due now and run one worker pass (skips the 1m/5m/... wait during UAT). */
    app.post('/api/v1/dev/jobs/run-now', async (req) => {
      await requireAdmin(req);
      const { rowCount } = await db.query(`UPDATE ingestion_jobs SET next_retry_at = $1 WHERE status = 'PENDING'`, [clock.now()]);
      const processed = deps.worker ? await deps.worker.runOnce(50) : [];
      return { made_due: rowCount, processed };
    });
  }

  return app;
}
