import { jwtVerify, SignJWT } from 'jose';
import type { FastifyRequest } from 'fastify';
import { ApiError } from './errors.js';
import type { Actor } from './services/plotService.js';

const ROLES = ['OWNER', 'BROKER', 'BUYER', 'ADMIN'] as const;
const ISSUER = 'bhoomiproof.in';
const AUDIENCE = 'bhoomiproof-api';

/**
 * Session tokens (HS256). Milestone 1 mints them through the dev-only login; the phone-OTP
 * login that issues them in production is outside the four blueprint milestones.
 */
export async function signSessionToken(secret: string, actor: Actor, ttlSeconds = 12 * 3600): Promise<string> {
  return new SignJWT({ role: actor.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(actor.userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(new TextEncoder().encode(secret));
}

export async function authenticate(req: FastifyRequest, secret: string): Promise<Actor> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) throw new ApiError(401, 'UNAUTHENTICATED', 'Bearer token required');
  try {
    const { payload } = await jwtVerify(header.slice(7), new TextEncoder().encode(secret), {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ['HS256'],
    });
    const role = payload.role as Actor['role'];
    if (!payload.sub || !ROLES.includes(role)) throw new Error('bad claims');
    return { userId: payload.sub, role };
  } catch {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Invalid or expired token');
  }
}
