import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { decodeProtectedHeader } from 'jose';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import {
  loadVerificationKey, proofId, signVerificationJwt, tokenFingerprint, verifyVerificationJwt, type VerificationClaims,
} from '../../src/tokens/verificationJwt.js';

const sha = 'a'.repeat(64);
const claims: VerificationClaims = {
  short_code: 'K9xP4mQ2', plot_id: '11111111-1111-4111-8111-111111111111', tier_code: 'SINGLE_45D', state_code: 'KA',
  capture_mode: 'PERIMETER_WALK', boundary_lock_status: 'LOCKED_ALIGNED', snapshot_version: 1, snapshot_sha256: sha,
  verified_at: '2026-12-13T10:00:00.000Z', token_version: 1,
};
const passId = '22222222-2222-4222-8222-222222222222';
const t0 = new Date('2026-12-13T10:00:00Z');
const t45 = new Date(t0.getTime() + 45 * 86400_000);

async function freshKey(extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'bp-key-'));
  return { dir, key: await loadVerificationKey(loadConfig({ devKeyDir: dir, ...extra } as never)) };
}

describe('ES256 verification JWT', () => {
  it('generates a P-256 dev key once (0600) and reuses it', async () => {
    const { dir, key } = await freshKey();
    const file = path.join(dir, 'verification-es256.pem');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const again = await loadVerificationKey(loadConfig({ devKeyDir: dir } as never));
    expect(again.publicJwk.x).toBe(key.publicJwk.x);
    expect(key.publicJwk).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig', kid: key.kid });
    expect(key.publicJwk).not.toHaveProperty('d'); // never publish the private part
  });

  it('rejects a non P-256 key', async () => {
    const pem = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    await expect(loadVerificationKey(loadConfig({ verificationJwtPrivateKeyPem: pem } as never))).rejects.toThrow(/P-256/);
  });

  it('signs ES256 with kid, iss, aud, sub=pass_id and a versioned jti; verifies with the JWK', async () => {
    const { key } = await freshKey();
    const jwt = await signVerificationJwt(key, claims, { passId, validFrom: t0, expiresAt: t45, issuedAt: t0 });
    expect(decodeProtectedHeader(jwt)).toMatchObject({ alg: 'ES256', kid: key.kid, typ: 'JWT' });
    const out = await verifyVerificationJwt(jwt, key.publicJwk, { now: new Date(t0.getTime() + 1000), expectedSnapshotSha256: sha });
    expect(out).toMatchObject({ ...claims, iss: 'https://bhoomiproof.in', aud: 'bhoomiproof-verification', sub: passId, jti: `${passId}:1` });
    expect(out.exp).toBe(Math.floor(t45.getTime() / 1000));
  });

  it('fails after expiry and before valid_from', async () => {
    const { key } = await freshKey();
    const jwt = await signVerificationJwt(key, claims, { passId, validFrom: t0, expiresAt: t45, issuedAt: t0 });
    await expect(verifyVerificationJwt(jwt, key.publicKey, { now: new Date(t45.getTime() + 1000) })).rejects.toThrow();
    await expect(verifyVerificationJwt(jwt, key.publicKey, { now: new Date(t0.getTime() - 3600_000) })).rejects.toThrow();
  });

  it('fails when the payload is tampered or a different key is used', async () => {
    const { key } = await freshKey();
    const { key: other } = await freshKey();
    const jwt = await signVerificationJwt(key, claims, { passId, validFrom: t0, expiresAt: t45, issuedAt: t0 });
    const [h, p, s] = jwt.split('.');
    const forged = JSON.parse(Buffer.from(p!, 'base64url').toString());
    forged.boundary_lock_status = 'LOCKED_ALIGNED';
    forged.ptcl = 'CLEAR';
    const tampered = `${h}.${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${s}`;
    await expect(verifyVerificationJwt(tampered, key.publicKey, { now: t0 })).rejects.toThrow();
    await expect(verifyVerificationJwt(jwt, other.publicKey, { now: t0 })).rejects.toThrow();
  });

  it('rejects alg=none and HS256 downgrade tokens', async () => {
    const { key } = await freshKey();
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const body = b64({ ...claims, iss: 'https://bhoomiproof.in', aud: 'bhoomiproof-verification', exp: 9999999999 });
    await expect(verifyVerificationJwt(`${b64({ alg: 'none' })}.${body}.`, key.publicKey, { now: t0 })).rejects.toThrow();
    await expect(verifyVerificationJwt(`${b64({ alg: 'HS256' })}.${body}.abc`, key.publicKey, { now: t0 })).rejects.toThrow();
  });

  it('is bound to the snapshot hash: a token for an older snapshot fails the binding check', async () => {
    const { key } = await freshKey();
    const jwt = await signVerificationJwt(key, claims, { passId, validFrom: t0, expiresAt: t45, issuedAt: t0 });
    await expect(verifyVerificationJwt(jwt, key.publicKey, { now: t0, expectedSnapshotSha256: 'b'.repeat(64) })).rejects.toThrow(/different snapshot/);
  });

  it('formats the public proof id and token fingerprint', () => {
    const h = '8f94' + '0'.repeat(56) + 'c21a';
    expect(proofId(h)).toBe('SHA-256: 8f94...c21a');
    expect(tokenFingerprint('x.y.z')).toMatch(/^[0-9a-f]{4}\.\.\.[0-9a-f]{4}$/);
  });
});
