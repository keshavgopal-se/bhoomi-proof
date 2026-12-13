import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { exportJWK, jwtVerify, SignJWT, type JWK, type JWTPayload } from 'jose';
import type { AppConfig } from '../config.js';
import { sha256Hex, truncatedFingerprint } from '../domain/snapshot.js';

export const VERIFICATION_ISSUER = 'https://bhoomiproof.in';
export const VERIFICATION_AUDIENCE = 'bhoomiproof-verification';

/** Claims bound into the Layer-B verification token (blueprint 9.1). */
export interface VerificationClaims {
  short_code: string;
  plot_id: string;
  tier_code: string;
  state_code: string;
  capture_mode: string;
  boundary_lock_status: string;
  snapshot_version: number;
  snapshot_sha256: string;
  verified_at: string;
  token_version: number;
}

export interface VerificationKey {
  kid: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
  publicJwk: JWK;
}

/**
 * Load the ES256 (ECDSA P-256) signing key. Production must supply a PKCS#8 PEM.
 * Elsewhere a dev key is generated once and kept in DEV_KEY_DIR (gitignored) so tokens
 * survive restarts.
 */
export async function loadVerificationKey(config: AppConfig): Promise<VerificationKey> {
  let pem = config.verificationJwtPrivateKeyPem;
  if (!pem) {
    if (config.nodeEnv === 'production') throw new Error('VERIFICATION_JWT_PRIVATE_KEY_PEM is required in production');
    const file = path.resolve(config.devKeyDir, 'verification-es256.pem');
    if (!existsSync(file)) {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    }
    pem = readFileSync(file, 'utf8');
  }
  const privateKey = createPrivateKey(pem);
  if (privateKey.asymmetricKeyType !== 'ec' || privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('Verification key must be an ECDSA P-256 private key');
  }
  const publicKey = createPublicKey(privateKey);
  const publicJwk = { ...(await exportJWK(publicKey)), kid: config.verificationJwtKid, alg: 'ES256', use: 'sig' };
  return { kid: config.verificationJwtKid, privateKey, publicKey, publicJwk };
}

export async function signVerificationJwt(
  key: VerificationKey,
  claims: VerificationClaims,
  opts: { passId: string; validFrom: Date; expiresAt: Date; issuedAt: Date },
): Promise<string> {
  return new SignJWT({ ...claims })
    .setProtectedHeader({ alg: 'ES256', kid: key.kid, typ: 'JWT' })
    .setIssuer(VERIFICATION_ISSUER)
    .setAudience(VERIFICATION_AUDIENCE)
    .setSubject(opts.passId)
    .setJti(`${opts.passId}:${claims.token_version}`)
    .setIssuedAt(Math.floor(opts.issuedAt.getTime() / 1000))
    .setNotBefore(Math.floor(opts.validFrom.getTime() / 1000))
    .setExpirationTime(Math.floor(opts.expiresAt.getTime() / 1000))
    .sign(key.privateKey);
}

/** Verify signature, issuer, audience and time window. `now` lets tests and offline clients pin the clock. */
export async function verifyVerificationJwt(
  token: string,
  publicKey: KeyObject | JWK,
  opts: { now?: Date; expectedSnapshotSha256?: string } = {},
): Promise<VerificationClaims & JWTPayload> {
  const key = 'kty' in (publicKey as JWK) ? await import('jose').then((j) => j.importJWK(publicKey as JWK, 'ES256')) : publicKey;
  const { payload } = await jwtVerify(token, key as KeyObject, {
    issuer: VERIFICATION_ISSUER,
    audience: VERIFICATION_AUDIENCE,
    algorithms: ['ES256'],
    currentDate: opts.now,
  });
  const claims = payload as VerificationClaims & JWTPayload;
  if (opts.expectedSnapshotSha256 && claims.snapshot_sha256 !== opts.expectedSnapshotSha256) {
    throw new Error('Verification token is bound to a different snapshot');
  }
  return claims;
}

/** "SHA-256: 8f94...c21a" proof id shown on the public page and ad graphics. */
export function proofId(snapshotSha256: string): string {
  return `SHA-256: ${truncatedFingerprint(snapshotSha256)}`;
}

/** Fingerprint of the token itself (lets support staff match a screenshot to a token). */
export function tokenFingerprint(token: string): string {
  return truncatedFingerprint(sha256Hex(token));
}
