import { existsSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { parseBody } from '../app.js';
import type { Clock } from '../clock.js';
import type { AppConfig } from '../config.js';
import type { Db } from '../db.js';
import { ApiError } from '../errors.js';
import type { Lang } from '../i18n/index.js';
import { razorpaySignature } from '../payments/razorpay.js';
import { enforceRateLimit } from '../rateLimit.js';
import { SELF_SERVICE_ROLES } from '../services/authService.js';
import type { Services } from '../services/index.js';
import { MAX_PHOTO_BYTES } from '../services/mediaService.js';
import { MAX_DOC_BYTES, UPLOAD_FIELDS, type UploadedFile } from '../services/officialDocsService.js';
import type { Actor } from '../services/plotService.js';

interface Deps {
  config: AppConfig;
  db: Db;
  redis: Redis;
  clock: Clock;
  services: Services;
  actorOf: (req: FastifyRequest) => Promise<Actor>;
  langOf: (req: FastifyRequest) => Lang;
}

const id = (req: FastifyRequest, name: string) => (req.params as Record<string, string>)[name]!;

/**
 * Milestone 4 API for the mobile app: phone OTP sign-in, Path A signed PDFs, geo-locked photos,
 * gated listings, leads + chat, analytics and offline field packs.
 */
export async function registerMobileRoutes(app: FastifyInstance, d: Deps): Promise<void> {
  const { config, db, redis, clock, services, actorOf, langOf } = d;
  const { auth, officialDocs, media, listings, fieldpacks } = services;

  await app.register(multipart, { limits: { fileSize: MAX_DOC_BYTES, files: 4, fields: 10, fieldSize: 2048 } });
  // Expo web dev server (localhost:8081) calls the API from another origin; never in production.
  if (config.corsOrigins.length) {
    await app.register(cors, { origin: config.corsOrigins, methods: ['GET', 'POST', 'PATCH', 'PUT'], maxAge: 600 });
  }
  // Web build of the mobile app (dev + E2E only): same origin as the API.
  if (config.mobileWebDir && existsSync(config.mobileWebDir)) {
    const root = path.resolve(config.mobileWebDir);
    await app.register(fastifyStatic, { root, prefix: '/app/', decorateReply: true, wildcard: false, index: ['index.html'] });
    app.get('/app/*', async (req, reply) => {
      const rel = (req.params as { '*': string })['*'];
      const file = path.resolve(root, rel);
      if (rel && file.startsWith(root + path.sep) && existsSync(file)) return reply.sendFile(rel, root);
      return reply.type('text/html').sendFile('index.html', root); // client-side routes
    });
  }

  // --- App config (public) -------------------------------------------------------------------
  app.get('/api/v1/app/config', async () => ({
    razorpay_mode: config.razorpayMode,
    otp_test_mode: auth.otp.name === 'mock',
    dev_dynamic_plot_fallback: config.devDynamicPlotFallback,
    public_base_url: config.publicBaseUrl,
    jwk: services.verificationKey.publicJwk,
    map_layers: services.fieldpacks.onlineLayers(),
    non_govt_notice: {
      en: 'BhoomiProof is an independent private platform, not affiliated with the Government of Karnataka.',
      kn: 'ಭೂಮಿಪ್ರೂಫ್ ಸ್ವತಂತ್ರ ಖಾಸಗಿ ವೇದಿಕೆ; ಕರ್ನಾಟಕ ಸರ್ಕಾರದೊಂದಿಗೆ ಸಂಬಂಧ ಹೊಂದಿಲ್ಲ.',
    },
  }));

  // --- Phone OTP sign-in ---------------------------------------------------------------------
  app.post('/api/v1/auth/otp/request', async (req) => {
    const body = parseBody(z.object({ phone: z.string().min(10).max(20) }).strict(), req.body);
    return auth.requestOtp(body.phone, req.ip);
  });

  app.post('/api/v1/auth/otp/verify', async (req) => {
    await enforceRateLimit(redis, `otp-verify:${req.ip}`, config.otpVerifyIpRateLimit, 600, clock.now());
    const body = parseBody(
      z
        .object({
          phone: z.string().min(10).max(20),
          code: z.string().regex(/^[0-9]{6}$/, 'Enter the 6-digit code'),
          role: z.enum(SELF_SERVICE_ROLES).optional(),
          full_name: z.string().trim().min(2).max(120).optional(),
          preferred_lang: z.enum(['en', 'kn']).optional(),
        })
        .strict(),
      req.body,
    );
    return auth.verifyOtp(body);
  });

  app.get('/api/v1/me', async (req) => auth.me(await actorOf(req)));
  app.patch('/api/v1/me', async (req) => {
    const body = parseBody(
      z.object({ full_name: z.string().trim().min(2).max(120).optional(), preferred_lang: z.enum(['en', 'kn']).optional() }).strict(),
      req.body,
    );
    return auth.updateProfile(await actorOf(req), body);
  });

  // --- Seller plots --------------------------------------------------------------------------
  app.get('/api/v1/plots', async (req) => ({ plots: await listings.myPlots(await actorOf(req)) }));
  app.get('/api/v1/plots/:plotId/report', async (req) => listings.plotReport(await actorOf(req), id(req, 'plotId'), langOf(req)));
  app.get('/api/v1/plots/:plotId/analytics', async (req) => listings.analytics(await actorOf(req), id(req, 'plotId')));

  // --- Path A: official signed PDFs ----------------------------------------------------------
  app.post('/api/v1/plots/:plotId/upload-official-docs', async (req, reply) => {
    const actor = await actorOf(req);
    await enforceRateLimit(redis, `docs:${actor.userId}`, 20, 3600, clock.now());
    if (!req.isMultipart()) throw new ApiError(415, 'MULTIPART_REQUIRED', 'Send the PDFs as multipart/form-data');
    const files: UploadedFile[] = [];
    for await (const part of req.parts()) {
      if (part.type !== 'file') continue;
      if (!UPLOAD_FIELDS[part.fieldname]) {
        part.file.resume();
        throw new ApiError(400, 'UNKNOWN_FIELD', `Unknown file field "${part.fieldname}"`, { fields: Object.keys(UPLOAD_FIELDS) });
      }
      const data = await part.toBuffer().catch(() => {
        throw new ApiError(413, 'FILE_TOO_LARGE', 'Each PDF must be 10 MB or smaller');
      });
      files.push({ field: part.fieldname, filename: (part.filename ?? 'document.pdf').slice(0, 120), data });
    }
    const result = await officialDocs.upload(actor, id(req, 'plotId'), files);
    return reply.status(result.documents.every((r) => r.status === 'REJECTED') ? 422 : 200).send(result);
  });
  app.get('/api/v1/plots/:plotId/official-docs', async (req) => officialDocs.list(await actorOf(req), id(req, 'plotId')));

  // --- Geo-locked photos ---------------------------------------------------------------------
  app.post('/api/v1/plots/:plotId/media', async (req, reply) => {
    const actor = await actorOf(req);
    if (!req.isMultipart()) throw new ApiError(415, 'MULTIPART_REQUIRED', 'Send the photo as multipart/form-data');
    const fields: Record<string, string> = {};
    let image: Buffer | null = null;
    for await (const part of req.parts({ limits: { fileSize: MAX_PHOTO_BYTES, files: 1 } })) {
      if (part.type === 'file') {
        image = await part.toBuffer().catch(() => {
          throw new ApiError(413, 'PHOTO_TOO_LARGE', 'Photo is larger than 8 MB');
        });
      } else fields[part.fieldname] = String(part.value);
    }
    if (!image) throw new ApiError(400, 'PHOTO_REQUIRED', 'Attach the photo in the "photo" field');
    const meta = parseBody(
      z
        .object({
          client_media_uuid: z.uuid(),
          lat: z.coerce.number().min(-90).max(90),
          lng: z.coerce.number().min(-180).max(180),
          accuracy_m: z.coerce.number().nonnegative().max(1000).optional(),
          captured_at: z.iso.datetime({ offset: true }),
          heading_deg: z.coerce.number().min(0).max(360).optional(),
          heading_true_north: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
          heading_accuracy: z.coerce.number().int().min(0).max(3).optional(),
          altitude_m: z.coerce.number().min(-500).max(9000).optional(),
        })
        .strict(),
      fields,
    );
    const result = await media.upload(actor, id(req, 'plotId'), { ...meta, image });
    return reply.status(result.idempotent_replay ? 200 : 201).send(result);
  });
  app.get('/api/v1/plots/:plotId/media', async (req) => {
    const actor = await actorOf(req);
    await services.plots.loadOwnedPlot(actor, id(req, 'plotId'));
    return { media: await media.list(id(req, 'plotId')) };
  });
  app.get('/api/v1/media/:mediaId', async (req, reply) => {
    const bytes = await media.read(await actorOf(req), id(req, 'mediaId'));
    return reply.type('image/jpeg').header('Cache-Control', 'private, max-age=86400').send(bytes);
  });

  // --- Gated listing, leads, chat, site visits ------------------------------------------------
  app.get('/api/v1/listings/:shortCode', async (req) =>
    listings.gatedListing(await actorOf(req), id(req, 'shortCode'), langOf(req), (req.query as Record<string, string>).src),
  );
  app.post('/api/v1/listings/:shortCode/leads', async (req, reply) => {
    const actor = await actorOf(req);
    await enforceRateLimit(redis, `lead:${actor.userId}`, 20, 3600, clock.now());
    const body = parseBody(
      z.object({ message: z.string().max(1000).optional(), source: z.string().max(30).optional(), client_message_uuid: z.uuid().optional() }).strict(),
      req.body ?? {},
    );
    const r = await listings.createLead(actor, id(req, 'shortCode'), body);
    return reply.status(r.created ? 201 : 200).send(r);
  });
  app.get('/api/v1/leads', async (req) => ({ leads: await listings.myLeads(await actorOf(req)) }));
  app.get('/api/v1/leads/:leadId/messages', async (req) => {
    const after = Number((req.query as Record<string, string>).after ?? 0);
    return listings.messages(await actorOf(req), id(req, 'leadId'), Number.isFinite(after) ? after : 0);
  });
  app.post('/api/v1/leads/:leadId/messages', async (req, reply) => {
    const actor = await actorOf(req);
    await enforceRateLimit(redis, `chat:${actor.userId}`, 60, 60, clock.now());
    const body = parseBody(z.object({ body: z.string().min(1).max(1000), client_message_uuid: z.uuid().optional() }).strict(), req.body);
    const r = await listings.postMessage(actor, id(req, 'leadId'), body);
    return reply.status(r.idempotent_replay ? 200 : 201).send(r);
  });
  app.post('/api/v1/leads/:leadId/site-visit', async (req) => {
    const body = parseBody(
      z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slot: z.enum(['MORNING', 'AFTERNOON', 'EVENING']) }).strict(),
      req.body,
    );
    return listings.requestSiteVisit(await actorOf(req), id(req, 'leadId'), body);
  });

  // --- Offline field packs -------------------------------------------------------------------
  app.get('/api/v1/fieldpacks/districts', async (req) => ({ districts: await fieldpacks.districts(await actorOf(req)) }));
  app.post('/api/v1/fieldpacks/district', async (req, reply) => {
    const actor = await actorOf(req);
    await enforceRateLimit(redis, `fieldpack:${actor.userId}`, 10, 3600, clock.now());
    const body = parseBody(z.object({ district: z.string().min(2).max(60) }).strict(), req.body);
    return reply.status(201).send(await fieldpacks.buildForDistrict(actor, body.district));
  });
  app.post('/api/v1/plots/:plotId/fieldpack', async (req, reply) => {
    const actor = await actorOf(req);
    await enforceRateLimit(redis, `fieldpack:${actor.userId}`, 10, 3600, clock.now());
    return reply.status(201).send(await fieldpacks.buildForPlot(actor, id(req, 'plotId')));
  });
  app.get('/api/v1/fieldpacks/:fieldpackId/download', async (req, reply) => {
    const f = await fieldpacks.download(await actorOf(req), id(req, 'fieldpackId'));
    return reply
      .type('application/zip')
      .header('Content-Disposition', `attachment; filename="${f.name}"`)
      .header('X-Fieldpack-Sha256', f.sha256)
      .send(f.bytes);
  });

  // --- Dev: mock Razorpay checkout for the app (mock payments only) ---------------------------
  if (config.devEndpointsEnabled && config.razorpayMode === 'mock') {
    app.post('/api/v1/dev/razorpay/mock-checkout', async (req) => {
      const actor = await actorOf(req);
      const body = parseBody(z.object({ razorpay_order_id: z.string().min(1).max(64), outcome: z.enum(['success', 'failure']) }).strict(), req.body);
      const order = (await db.query(`SELECT * FROM payment_orders WHERE razorpay_order_id = $1`, [body.razorpay_order_id])).rows[0];
      const pass = order ? (await db.query(`SELECT purchased_by FROM listing_passes WHERE pass_id = $1`, [order.pass_id])).rows[0] : null;
      if (!order || !pass || pass.purchased_by !== actor.userId) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order not found');
      const event = body.outcome === 'success' ? 'payment.captured' : 'payment.failed';
      const paymentId = `pay_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
      const raw = JSON.stringify({
        entity: 'event',
        event,
        payload: { payment: { entity: { id: paymentId, order_id: order.razorpay_order_id, amount: order.amount_paise, currency: 'INR', status: body.outcome === 'success' ? 'captured' : 'failed' } } },
        created_at: Math.floor(clock.now().getTime() / 1000),
      });
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/razorpay',
        headers: {
          'content-type': 'application/json',
          'x-razorpay-signature': razorpaySignature(raw, config.razorpayWebhookSecret),
          'x-razorpay-event-id': `evt_${randomUUID().replace(/-/g, '').slice(0, 14)}`,
        },
        payload: raw,
      });
      return { webhook_status: res.statusCode, webhook_response: res.json() };
    });
  }
}
