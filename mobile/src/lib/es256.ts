import { p256 } from '@noble/curves/nist.js';

/**
 * Offline check of a BhoomiProof verification JWT (ES256) against the public JWK cached in the
 * field pack / report. Pure JS, so it works in airplane mode on Android, iOS and web.
 */
export interface Es256Result {
  ok: boolean;
  reason?: 'MALFORMED' | 'WRONG_ALG' | 'BAD_SIGNATURE' | 'EXPIRED' | 'SNAPSHOT_MISMATCH';
  claims?: Record<string, any>;
}

function b64urlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function verifyEs256Jwt(
  jwt: string,
  jwk: { kty: string; crv: string; x: string; y: string },
  opts: { now?: Date; snapshotSha256?: string } = {},
): Es256Result {
  const parts = jwt.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'MALFORMED' };
  let header: any;
  let claims: any;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0]!)));
    claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1]!)));
  } catch {
    return { ok: false, reason: 'MALFORMED' };
  }
  if (header.alg !== 'ES256' || jwk.crv !== 'P-256') return { ok: false, reason: 'WRONG_ALG' };
  const pub = new Uint8Array(65);
  pub[0] = 4;
  pub.set(b64urlToBytes(jwk.x), 1);
  pub.set(b64urlToBytes(jwk.y), 33);
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  let valid = false;
  try {
    valid = p256.verify(b64urlToBytes(parts[2]!), signed, pub, { lowS: false });
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'BAD_SIGNATURE', claims };
  const now = (opts.now ?? new Date()).getTime() / 1000;
  if (typeof claims.exp === 'number' && claims.exp < now) return { ok: false, reason: 'EXPIRED', claims };
  if (opts.snapshotSha256 && claims.snapshot_sha256 !== opts.snapshotSha256) return { ok: false, reason: 'SNAPSHOT_MISMATCH', claims };
  return { ok: true, claims };
}
