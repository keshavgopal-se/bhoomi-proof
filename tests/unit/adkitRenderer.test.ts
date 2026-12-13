import { createCanvas, loadImage } from '@napi-rs/canvas';
import jsQRModule from 'jsqr';
import { describe, expect, it } from 'vitest';
import { AD_SIZES, font, registerAdKitFonts, renderAd, statusRows, STORY_SAFE_BOTTOM, STORY_SAFE_TOP, type AdKitData } from '../../src/adkit/renderer.js';
import { safeStorageKey } from '../../src/adkit/storage.js';

const base: AdKitData = {
  shortCode: 'K9xP4mQ2', qrUrl: 'https://bhoomiproof.in/v/K9xP4mQ2?src=ig_feed',
  village: 'Kollegal', taluk: 'Kollegal', district: 'Chamarajanagar',
  captureMode: 'PERIMETER_WALK', boundaryLockStatus: 'LOCKED_ALIGNED', rtcMatchFlag: 'MATCHED', areaVariancePct: 0.1,
  ptclGrantFlag: 'CLEAR', ecStatus: 'CLEAR_HISTORY', roadAccessFlag: 'DIRECT_ROAD_ACCESS', ecoBufferFlag: 'CLEAR',
  groundwaterRating: 'MODERATE_HIGH', soilMoistureScore: 68, ownerKycVerified: true,
  verifiedAt: new Date('2026-12-13T10:00:00Z'), snapshotSha256: '8f94' + '0'.repeat(56) + 'c21a', snapshotVersion: 1,
};
const kn: AdKitData = { ...base, village: 'ಕೊಳ್ಳೇಗಾಲ', taluk: 'ಕೊಳ್ಳೇಗಾಲ', district: 'ಚಾಮರಾಜನಗರ' };

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function pngSize(png: Buffer) {
  expect(png.subarray(0, 8).equals(PNG_SIG)).toBe(true);
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}
async function decodeQr(png: Buffer) {
  const img = await loadImage(png);
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, img.width, img.height);
  const jsQR = ((jsQRModule as unknown as { default?: typeof jsQRModule }).default ?? jsQRModule) as unknown as (d: Uint8ClampedArray, w: number, h: number) => { data: string } | null;
  return jsQR(new Uint8ClampedArray(data.data.buffer), img.width, img.height)?.data ?? null;
}

describe('ad kit renderer', () => {
  it.each([
    ['FEED', 'en', base],
    ['FEED', 'kn', kn],
    ['STORY', 'en', { ...base, qrUrl: base.qrUrl.replace('ig_feed', 'ig_story') }],
    ['STORY', 'kn', { ...kn, qrUrl: base.qrUrl.replace('ig_feed', 'ig_story') }],
  ] as const)('%s %s: exact Instagram size, and the QR decodes to the tagged verification URL', async (format, lang, data) => {
    const ad = await renderAd(data, lang, format);
    expect(pngSize(ad.png)).toEqual(AD_SIZES[format]);
    expect(AD_SIZES[format].width / AD_SIZES[format].height).toBeCloseTo(format === 'FEED' ? 4 / 5 : 9 / 16, 5);
    expect(await decodeQr(ad.png)).toBe(data.qrUrl);
  }, 30000);

  it('Story keeps all content and the CTA out of the top and bottom Instagram UI bands', async () => {
    for (const [lang, data] of [['en', base], ['kn', kn]] as const) {
      // Worst case: every row present (warnings included).
      const busy = { ...data, rtcMatchFlag: 'AREA_VARIANCE_NOTED', areaVariancePct: 14.97, ecStatus: 'ENCUMBRANCE_NOTED',
        roadAccessFlag: 'LANDLOCKED_EASEMENT_CHECK', ecoBufferFlag: 'BUFFER_PROXIMITY_WARNING', captureMode: 'SINGLE_POINT' as const,
        boundaryLockStatus: 'LOCKED_SINGLE_POINT' };
      const ad = await renderAd(busy, lang, 'STORY');
      const bottom = AD_SIZES.STORY.height - STORY_SAFE_BOTTOM;
      expect(ad.layout.cta!.y + ad.layout.cta!.h).toBeLessThanOrEqual(bottom);
      expect(ad.layout.contentBottom).toBeLessThanOrEqual(ad.layout.cta!.y);
      expect(ad.layout.qr.y).toBeGreaterThan(STORY_SAFE_TOP);
      expect(ad.layout.qr.w).toBeGreaterThanOrEqual(240); // still scannable from a phone screen
    }
  }, 30000);

  it('Feed keeps the disclaimer inside the canvas', async () => {
    const ad = await renderAd(kn, 'kn', 'FEED');
    expect(ad.layout.contentBottom).toBeLessThanOrEqual(AD_SIZES.FEED.height);
  });

  it('shapes Kannada conjuncts with HarfBuzz (ಕ್ಷ is one glyph cluster, not ಕ + ್ + ಷ)', () => {
    registerAdKitFonts();
    const ctx = createCanvas(400, 100).getContext('2d');
    ctx.font = font('kn', 700, 48);
    const cluster = ctx.measureText('ಕ್ಷ').width;
    const parts = ctx.measureText('ಕ').width + ctx.measureText('್').width + ctx.measureText('ಷ').width;
    expect(cluster).toBeLessThan(parts * 0.6);
    // The Kannada face supplies the glyphs (a missing-glyph fallback would measure as tofu boxes).
    expect(ctx.measureText('ಒತ್ತಕ್ಷರ').width).toBeGreaterThan(0);
  });

  it('registers distinct weights (bold is wider than regular)', () => {
    registerAdKitFonts();
    const ctx = createCanvas(400, 100).getContext('2d');
    ctx.font = font('kn', 400, 48);
    const r = ctx.measureText('ಕನ್ನಡ ಪರಿಶೀಲನೆ').width;
    ctx.font = font('kn', 700, 48);
    expect(ctx.measureText('ಕನ್ನಡ ಪರಿಶೀಲನೆ').width).toBeGreaterThan(r);
  });

  it('status rows are truthful: warnings and red flags are shown, never hidden', () => {
    const rows = statusRows({ ...base, rtcMatchFlag: 'AREA_VARIANCE_NOTED', areaVariancePct: 14.97, ptclGrantFlag: 'HIGH_RISK_GRANT',
      roadAccessFlag: 'LANDLOCKED_EASEMENT_CHECK', ownerKycVerified: false }, 'en');
    const text = rows.map((r) => r.text).join(' | ');
    expect(text).toContain('14.97');
    expect(rows.find((r) => r.text.includes('14.97'))!.tone).toBe('warn');
    expect(rows.some((r) => r.tone === 'alert')).toBe(true);
    expect(rows.some((r) => r.tone === 'warn' && /No Direct Public Road/.test(r.text))).toBe(true);
    expect(text).not.toMatch(/Owner-Verified/);
  });

  it('never prints the survey number or owner names', async () => {
    const rows = statusRows(base, 'en').map((r) => r.text).join(' ');
    expect(rows).not.toMatch(/483|Survey No|Manjunath/i);
  });
});

describe('ad kit storage keys', () => {
  it('accepts plain relative keys and rejects traversal', () => {
    expect(safeStorageKey('adkit/K9xP4mQ2/v1-feed-en.png')).toBe('adkit/K9xP4mQ2/v1-feed-en.png');
    for (const bad of ['../etc/passwd', 'adkit/../../x.png', '/abs.png', 'a\\b.png', 'adkit//x.png', '.env', 'adkit/%2e%2e/x.png', '']) {
      expect(safeStorageKey(bad)).toBeNull();
    }
  });
});
