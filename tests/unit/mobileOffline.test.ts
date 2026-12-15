import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { verifyEs256Jwt } from '../../mobile/src/lib/es256.js';
import { averageFix, closeRing, distanceToEdgeM, guntas, pointInPolygon, ringAreaM2, signedDistanceM, simplify, type LngLat } from '../../mobile/src/lib/geo.js';

/** The app's on-device checks (same code runs on Android, iOS and the web build). */
describe('offline ES256 badge check (@noble/curves, no network)', async () => {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = (await exportJWK(publicKey)) as { kty: string; crv: string; x: string; y: string };
  const now = new Date('2026-12-15T10:00:00Z');
  const token = (exp: number, sha = 'abc123') =>
    new SignJWT({ snapshot_sha256: sha, short_code: 'AB12CD34' }).setProtectedHeader({ alg: 'ES256', kid: 'k1' }).setExpirationTime(exp).sign(privateKey);
  const future = Math.floor(now.getTime() / 1000) + 86400;

  it('accepts a token signed by the BhoomiProof key', async () => {
    const r = verifyEs256Jwt(await token(future), jwk, { now, snapshotSha256: 'abc123' });
    expect(r).toMatchObject({ ok: true, claims: { short_code: 'AB12CD34' } });
  });
  it('rejects edits, other keys, expiry and a different snapshot', async () => {
    const good = await token(future);
    const [h, p, s] = good.split('.');
    const forged = Buffer.from(JSON.stringify({ snapshot_sha256: 'abc123', short_code: 'ZZ99ZZ99', exp: future })).toString('base64url');
    expect(verifyEs256Jwt(`${h}.${forged}.${s}`, jwk, { now }).reason).toBe('BAD_SIGNATURE');
    const other = await generateKeyPair('ES256', { extractable: true });
    expect(verifyEs256Jwt(good, (await exportJWK(other.publicKey)) as typeof jwk, { now }).reason).toBe('BAD_SIGNATURE');
    expect(verifyEs256Jwt(await token(Math.floor(now.getTime() / 1000) - 5), jwk, { now }).reason).toBe('EXPIRED');
    expect(verifyEs256Jwt(good, jwk, { now, snapshotSha256: 'other' }).reason).toBe('SNAPSHOT_MISMATCH');
    expect(verifyEs256Jwt('not.a.jwt.at.all', jwk).reason).toBe('MALFORMED');
    expect(p).toBeTruthy();
  });
});

describe('field geometry', () => {
  // A 100 m x 80 m rectangle near Kollegal.
  const lat0 = 12.15;
  const dLng = (m: number) => m / (111320 * Math.cos((lat0 * Math.PI) / 180));
  const dLat = (m: number) => m / 111320;
  const at = (x: number, y: number): LngLat => [77.1 + dLng(x), lat0 + dLat(y)];
  const ring = closeRing([at(0, 0), at(100, 0), at(100, 80), at(0, 80)]);

  it('measures area in guntas and signed distance to the boundary', () => {
    expect(Math.abs(ringAreaM2(ring) - 8000)).toBeLessThan(80); // within 1%
    expect(guntas(8000)).toBeCloseTo(79.07, 1);
    expect(pointInPolygon(at(50, 40), [ring])).toBe(true);
    expect(signedDistanceM(at(50, 40), [ring])).toBeCloseTo(-40, 0);
    expect(signedDistanceM(at(50, 95), [ring])).toBeCloseTo(15, 0);
    expect(distanceToEdgeM(at(50, 83), [ring])).toBeCloseTo(3, 0);
  });
  it('simplifies a dense walk and weights a pin by GPS accuracy', () => {
    const dense: LngLat[] = Array.from({ length: 101 }, (_, i) => at(i, 0.1 * Math.sin(i)));
    expect(simplify(dense, 0.5).length).toBeLessThan(5);
    const pin = averageFix([
      { lat: lat0, lng: 77.1, accuracy: 3, at: 1 },
      { lat: lat0 + dLat(30), lng: 77.1, accuracy: 30, at: 2 },
    ])!;
    expect((pin.lat - lat0) * 111320).toBeLessThan(1);
  });
});
