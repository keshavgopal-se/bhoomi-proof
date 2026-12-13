import { describe, expect, it } from 'vitest';
import { GST_RATE, isTierCode, TIERS } from '../../src/domain/pricing.js';
import { BASE62, generateShortCode, isShortCode, publicVerificationUrl } from '../../src/domain/shortCode.js';
import { MockRazorpayClient, RazorpayApiError, razorpaySignature, verifyRazorpaySignature } from '../../src/payments/razorpay.js';

describe('pricing catalog (blueprint 4.1)', () => {
  it('adds 18% GST to the base price, in paise', () => {
    expect(TIERS.SINGLE_45D).toMatchObject({ basePaise: 79900, gstPaise: 14382, amountPaise: 94282 });
    for (const t of Object.values(TIERS)) {
      expect(t.gstPaise).toBe(Math.round(t.basePaise * GST_RATE));
      expect(t.amountPaise).toBe(t.basePaise + t.gstPaise);
      expect(Number.isInteger(t.amountPaise)).toBe(true);
    }
  });
  it('sells the 45/90 day passes and the refresh add-on; validity and credits match the blueprint', () => {
    expect(TIERS.SINGLE_45D).toMatchObject({ validityDays: 45, refreshCredits: 3, orderable: true, kind: 'PASS' });
    expect(TIERS.SINGLE_90D).toMatchObject({ validityDays: 90, refreshCredits: 6, orderable: true, kind: 'PASS' });
    expect(TIERS.REFRESH_ADDON).toMatchObject({ refreshCredits: 2, orderable: true, kind: 'ADDON' });
    expect(TIERS.BROKER_10_30D.orderable).toBe(false);
    expect(TIERS.BUYER_DEEPDIVE.orderable).toBe(false);
  });
  it('isTierCode rejects unknown and prototype keys', () => {
    expect(isTierCode('SINGLE_45D')).toBe(true);
    expect(isTierCode('GOLD')).toBe(false);
    expect(isTierCode('__proto__')).toBe(false);
    expect(isTierCode('toString')).toBe(false);
  });
});

describe('Base62 short_code', () => {
  it('is 8 Base62 characters', () => {
    for (let i = 0; i < 200; i++) {
      const c = generateShortCode();
      expect(c).toMatch(/^[0-9A-Za-z]{8}$/);
      expect(isShortCode(c)).toBe(true);
    }
  });
  it('is unique across 20k draws and uses the whole alphabet roughly uniformly', () => {
    const seen = new Set<string>();
    const counts = new Map<string, number>();
    for (let i = 0; i < 20000; i++) {
      const c = generateShortCode();
      seen.add(c);
      for (const ch of c) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    }
    expect(seen.size).toBe(20000);
    expect(counts.size).toBe(62);
    const expected = (20000 * 8) / 62; // ~2580 per character
    for (const ch of BASE62) {
      const n = counts.get(ch)!;
      expect(n).toBeGreaterThan(expected * 0.85);
      expect(n).toBeLessThan(expected * 1.15);
    }
  });
  it('rejects malformed codes', () => {
    for (const bad of ['', 'abc', 'abcdefghi', 'abcd-fgh', 'abcd/fgh', 'ಕabcdefg']) expect(isShortCode(bad)).toBe(false);
  });
  it('builds the public verification URL with the Instagram source tag', () => {
    expect(publicVerificationUrl('https://bhoomiproof.in/', 'K9xP4mQ2')).toBe('https://bhoomiproof.in/v/K9xP4mQ2');
    expect(publicVerificationUrl('https://bhoomiproof.in', 'K9xP4mQ2', 'ig_story')).toBe('https://bhoomiproof.in/v/K9xP4mQ2?src=ig_story');
  });
});

describe('Razorpay webhook HMAC-SHA256', () => {
  const secret = 'whsec-test-0123456789';
  const body = Buffer.from('{"event":"payment.captured","payload":{}}');

  it('accepts the exact signature Razorpay sends', () => {
    expect(verifyRazorpaySignature(body, razorpaySignature(body, secret), secret)).toBe(true);
  });
  it('rejects a wrong secret, a tampered body, a truncated or missing signature', () => {
    const sig = razorpaySignature(body, secret);
    expect(verifyRazorpaySignature(body, razorpaySignature(body, 'other-secret-0123456'), secret)).toBe(false);
    expect(verifyRazorpaySignature(Buffer.from(body.toString().replace('captured', 'failed')), sig, secret)).toBe(false);
    expect(verifyRazorpaySignature(Buffer.concat([body, Buffer.from(' ')]), sig, secret)).toBe(false);
    expect(verifyRazorpaySignature(body, sig.slice(0, 32), secret)).toBe(false);
    expect(verifyRazorpaySignature(body, undefined, secret)).toBe(false);
    expect(verifyRazorpaySignature(body, '', secret)).toBe(false);
    expect(verifyRazorpaySignature(body, 'z'.repeat(64), secret)).toBe(false);
  });
  it('is computed over raw bytes (re-serialised JSON does not verify)', () => {
    const raw = Buffer.from('{ "event": "payment.captured" }');
    const sig = razorpaySignature(raw, secret);
    const reserialised = Buffer.from(JSON.stringify(JSON.parse(raw.toString())));
    expect(verifyRazorpaySignature(reserialised, sig, secret)).toBe(false);
  });
});

describe('MockRazorpayClient', () => {
  it('returns order ids shaped like Razorpay and records requests', async () => {
    const rz = new MockRazorpayClient();
    const o = await rz.createOrder({ amount: 94282, currency: 'INR', receipt: 'r1', notes: {} });
    expect(o.id).toMatch(/^order_[0-9A-Za-z]{14}$/);
    expect(o).toMatchObject({ amount: 94282, currency: 'INR', status: 'created' });
    expect(rz.created).toHaveLength(1);
  });
  it('can simulate one provider failure', async () => {
    const rz = new MockRazorpayClient();
    rz.failNext = new RazorpayApiError(503, 'down');
    await expect(rz.createOrder({ amount: 1, currency: 'INR', receipt: 'x', notes: {} })).rejects.toBeInstanceOf(RazorpayApiError);
    await expect(rz.createOrder({ amount: 1, currency: 'INR', receipt: 'x', notes: {} })).resolves.toBeTruthy();
  });
});
