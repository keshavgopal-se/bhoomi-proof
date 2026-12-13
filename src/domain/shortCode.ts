import { randomBytes } from 'node:crypto';

export const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * 8-char Base62 short_code from a CSPRNG (62^8 ≈ 2.2e14). Rejection sampling keeps every
 * character uniform (bytes >= 248 are discarded instead of taking byte % 62).
 */
export function generateShortCode(length = 8): string {
  let out = '';
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b < 248) out += BASE62[b % 62];
      if (out.length === length) break;
    }
  }
  return out;
}

export function isShortCode(v: string): boolean {
  return /^[0-9A-Za-z]{8}$/.test(v);
}

export function publicVerificationUrl(baseUrl: string, shortCode: string, src?: string): string {
  const url = `${baseUrl.replace(/\/$/, '')}/v/${shortCode}`;
  return src ? `${url}?src=${encodeURIComponent(src)}` : url;
}
