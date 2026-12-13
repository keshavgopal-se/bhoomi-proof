import { createRequire } from 'node:module';
import path from 'node:path';
import { createCanvas, GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas';
import QRCode from 'qrcode';
import { formatIst, snapshotDisclaimer } from '../domain/disclaimer.js';
import { t, type Lang } from '../i18n/index.js';
import { proofId } from '../tokens/verificationJwt.js';

/**
 * Instagram ad-kit renderer (blueprint 10.1). Skia (via @napi-rs/canvas) shapes text with
 * HarfBuzz, and Noto Sans Kannada supplies the glyphs, so Kannada conjuncts (ಒತ್ತಕ್ಷರ) render
 * correctly. Output: 4:5 Feed 1080x1350 and 9:16 Story 1080x1920, English or Kannada.
 */
export type AdFormat = 'FEED' | 'STORY';
export const AD_SIZES: Record<AdFormat, { width: number; height: number }> = {
  FEED: { width: 1080, height: 1350 },
  STORY: { width: 1080, height: 1920 },
};
/** Instagram overlays its header and reply bar on Stories; keep content out of these bands. */
export const STORY_SAFE_TOP = 220;
export const STORY_SAFE_BOTTOM = 250;

export const FONT_SANS = 'BP Noto Sans';
export const FONT_KANNADA = 'BP Noto Sans Kannada';

let fontsRegistered = false;
export function registerAdKitFonts(): void {
  if (fontsRegistered) return;
  const require = createRequire(import.meta.url);
  const dir = (pkg: string) => path.dirname(require.resolve(`${pkg}/package.json`));
  const sans = dir('@expo-google-fonts/noto-sans');
  const kn = dir('@expo-google-fonts/noto-sans-kannada');
  // Skia does not reliably pick a weight among several faces registered under one alias, so each
  // weight is registered as its own family ("BP Noto Sans 700") and selected explicitly.
  for (const [w, file] of [[400, '400Regular'], [600, '600SemiBold'], [700, '700Bold']] as const) {
    GlobalFonts.registerFromPath(path.join(sans, file, `NotoSans_${file}.ttf`), `${FONT_SANS} ${w}`);
    GlobalFonts.registerFromPath(path.join(kn, file, `NotoSansKannada_${file}.ttf`), `${FONT_KANNADA} ${w}`);
  }
  fontsRegistered = true;
}

export interface AdKitData {
  shortCode: string;
  qrUrl: string;
  village: string;
  taluk: string;
  district: string;
  captureMode: 'SINGLE_POINT' | 'PERIMETER_WALK';
  boundaryLockStatus: string;
  rtcMatchFlag: string | null;
  areaVariancePct: number | null;
  ptclGrantFlag: string | null;
  ecStatus: string | null;
  roadAccessFlag: string | null;
  ecoBufferFlag: string | null;
  groundwaterRating: string | null;
  soilMoistureScore: number | null;
  ownerKycVerified: boolean;
  verifiedAt: Date;
  snapshotSha256: string;
  snapshotVersion: number;
}

type Tone = 'ok' | 'warn' | 'alert' | 'info';
interface Row {
  text: string;
  tone: Tone;
}

const COLORS = {
  bg: '#F6F4EE',
  header: '#0E4D36',
  ink: '#1B1F1D',
  muted: '#5B625E',
  ok: '#1B7F4B',
  warn: '#A35F00',
  alert: '#B3261E',
  info: '#2F5D7C',
  card: '#FFFFFF',
};

/** Public-safe status rows, honest about warnings (never hides a red flag). */
export function statusRows(d: AdKitData, lang: Lang): Row[] {
  const rows: Row[] = [];
  const lock: Record<string, [string, Tone]> = {
    LOCKED_ALIGNED: ['boundary.locked', 'ok'],
    LOCKED_SINGLE_POINT: ['boundary.single_point', 'ok'],
    PARTIAL_UNPHODIED_HISSA: ['boundary.unphodied', 'warn'],
  };
  const l = lock[d.boundaryLockStatus];
  if (l) rows.push({ text: t(lang, l[0]), tone: l[1] });
  if (d.rtcMatchFlag === 'MATCHED') rows.push({ text: t(lang, 'rtc.matched'), tone: 'ok' });
  else if (d.rtcMatchFlag === 'AREA_VARIANCE_NOTED') {
    rows.push({ text: t(lang, 'adkit.area_variance', { pct: String(d.areaVariancePct ?? '?') }), tone: 'warn' });
  }
  if (d.ptclGrantFlag === 'CLEAR') rows.push({ text: t(lang, 'ptcl.clear'), tone: 'ok' });
  else if (d.ptclGrantFlag === 'HIGH_RISK_GRANT') rows.push({ text: t(lang, 'ptcl.flagged'), tone: 'alert' });
  else if (d.ptclGrantFlag === 'ACTIVE_LIEN_OR_STAY') rows.push({ text: t(lang, 'ptcl.lien_or_stay'), tone: 'alert' });
  if (d.ecStatus === 'CLEAR_HISTORY') rows.push({ text: t(lang, 'adkit.ec_clear'), tone: 'ok' });
  else if (d.ecStatus === 'ENCUMBRANCE_NOTED') rows.push({ text: t(lang, 'adkit.ec_noted'), tone: 'warn' });
  if (d.roadAccessFlag === 'DIRECT_ROAD_ACCESS') rows.push({ text: t(lang, 'road.direct'), tone: 'ok' });
  else if (d.roadAccessFlag === 'LANDLOCKED_EASEMENT_CHECK') rows.push({ text: t(lang, 'road.landlocked'), tone: 'warn' });
  if (d.ecoBufferFlag === 'BUFFER_PROXIMITY_WARNING') rows.push({ text: t(lang, 'eco.buffer_warning'), tone: 'warn' });
  if (d.ownerKycVerified) rows.push({ text: t(lang, 'owner.verified'), tone: 'ok' });
  if (d.groundwaterRating) {
    rows.push({
      text: t(lang, 'adkit.water', { g: t(lang, `groundwater.${d.groundwaterRating}`), s: String(d.soilMoistureScore ?? '-') }),
      tone: 'info',
    });
  }
  return rows;
}

export function font(lang: Lang, weight: 400 | 600 | 700, size: number): string {
  const sans = `"${FONT_SANS} ${weight}"`;
  const kn = `"${FONT_KANNADA} ${weight}"`;
  return `${size}px ${lang === 'kn' ? `${kn}, ${sans}` : `${sans}, ${kn}`}`;
}

function wrap(ctx: SKRSContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (ctx.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** Shrink the font until the wrapped text fits the box. Returns the y after the block. */
function fitText(
  ctx: SKRSContext2D,
  text: string,
  opts: { x: number; y: number; maxWidth: number; maxHeight: number; lang: Lang; weight: 400 | 600 | 700; size: number; minSize: number; color: string },
): number {
  let size = opts.size;
  let lines: string[];
  for (;;) {
    ctx.font = font(opts.lang, opts.weight, size);
    lines = wrap(ctx, text, opts.maxWidth);
    if (lines.length * size * 1.35 <= opts.maxHeight || size <= opts.minSize) break;
    size -= 1;
  }
  ctx.fillStyle = opts.color;
  ctx.textBaseline = 'top';
  let y = opts.y;
  for (const l of lines) {
    ctx.fillText(l, opts.x, y);
    y += size * 1.35;
  }
  return y;
}

function roundRect(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawIcon(ctx: SKRSContext2D, tone: Tone, cx: number, cy: number, r: number) {
  ctx.fillStyle = COLORS[tone];
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#FFFFFF';
  ctx.fillStyle = '#FFFFFF';
  ctx.lineWidth = r * 0.28;
  ctx.lineCap = 'round';
  ctx.beginPath();
  if (tone === 'ok') {
    ctx.moveTo(cx - r * 0.45, cy + r * 0.02);
    ctx.lineTo(cx - r * 0.1, cy + r * 0.38);
    ctx.lineTo(cx + r * 0.5, cy - r * 0.35);
    ctx.stroke();
  } else if (tone === 'info') {
    ctx.arc(cx, cy - r * 0.42, r * 0.13, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.1);
    ctx.lineTo(cx, cy + r * 0.48);
    ctx.stroke();
  } else {
    ctx.moveTo(cx, cy - r * 0.5);
    ctx.lineTo(cx, cy + r * 0.12);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy + r * 0.45, r * 0.13, 0, Math.PI * 2);
    ctx.fill();
  }
}

async function drawQr(ctx: SKRSContext2D, url: string, x: number, y: number, size: number) {
  const qr = QRCode.create(url, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const quiet = 4;
  const cell = Math.floor(size / (n + quiet * 2));
  const drawn = cell * (n + quiet * 2);
  const ox = x + Math.floor((size - drawn) / 2);
  const oy = y + Math.floor((size - drawn) / 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(x, y, size, size);
  ctx.fillStyle = '#000000';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.modules.get(r, c)) ctx.fillRect(ox + (c + quiet) * cell, oy + (r + quiet) * cell, cell, cell);
    }
  }
}

export interface RenderedAd {
  png: Buffer;
  width: number;
  height: number;
  /** Layout boxes, exposed so tests can check the Story safe zones. */
  layout: { qr: Box; contentBottom: number; cta?: Box };
}
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export async function renderAd(d: AdKitData, lang: Lang, format: AdFormat): Promise<RenderedAd> {
  registerAdKitFonts();
  const { width, height } = AD_SIZES[format];
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const story = format === 'STORY';
  const pad = 64;
  const inner = width - pad * 2;

  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);

  // --- Brand bar
  const barTop = story ? STORY_SAFE_TOP : 0;
  const barH = 112;
  ctx.fillStyle = COLORS.header;
  // On Stories the brand colour bleeds into the unsafe top band; the text stays in the safe zone.
  ctx.fillRect(0, 0, width, barTop + barH);
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = font('en', 700, 46);
  ctx.fillText('BhoomiProof', pad, barTop + barH / 2);
  ctx.font = font('en', 400, 28);
  const domain = 'bhoomiproof.in';
  ctx.fillText(domain, width - pad - ctx.measureText(domain).width, barTop + barH / 2);

  let y = barTop + barH + 36;

  // --- Verified badge
  ctx.font = font(lang, 700, 32);
  const badge = t(lang, 'badge.verified');
  const badgeW = ctx.measureText(badge).width + 96;
  roundRect(ctx, pad, y, badgeW, 64, 32);
  ctx.fillStyle = COLORS.ok;
  ctx.fill();
  drawIcon(ctx, 'ok', pad + 36, y + 32, 18);
  ctx.strokeStyle = COLORS.ok;
  ctx.fillStyle = '#FFFFFF';
  ctx.textBaseline = 'middle';
  ctx.fillText(badge, pad + 66, y + 33);
  y += 64 + 30;

  // --- Location (public-safe: no survey number, no owner names)
  y = fitText(ctx, d.village, { x: pad, y, maxWidth: inner, maxHeight: 90, lang, weight: 700, size: 64, minSize: 40, color: COLORS.ink });
  y = fitText(ctx, `${d.taluk}, ${d.district}`, { x: pad, y: y + 2, maxWidth: inner, maxHeight: 50, lang, weight: 400, size: 34, minSize: 24, color: COLORS.muted });
  y += 22;

  // --- Capture-mode pill
  ctx.font = font(lang, 600, 28);
  const pill = t(lang, d.captureMode === 'SINGLE_POINT' ? 'adkit.pill.single_point' : 'adkit.pill.perimeter_walk');
  const pillW = ctx.measureText(pill).width + 44;
  roundRect(ctx, pad, y, pillW, 50, 25);
  ctx.fillStyle = '#E2ECE6';
  ctx.fill();
  ctx.fillStyle = COLORS.header;
  ctx.textBaseline = 'middle';
  ctx.fillText(pill, pad + 22, y + 26);
  if (d.captureMode === 'SINGLE_POINT') {
    ctx.font = font(lang, 400, 26);
    ctx.fillStyle = COLORS.muted;
    ctx.fillText(t(lang, 'adkit.single_point_note'), pad + pillW + 20, y + 26);
  }
  y += 50 + 28;

  // --- Status rows. Stories are laid out bottom-up from the CTA so nothing ever enters the
  // bottom safe zone: legal text height is measured first, then the QR, and rows get what is left.
  const rows = statusRows(d, lang);
  const ctaH = 96;
  const ctaTop = height - STORY_SAFE_BOTTOM - ctaH - 10;
  const legal = `${snapshotDisclaimer(lang, d.verifiedAt)} ${t(lang, 'brand.non_govt_notice')}`;
  let rowH = 54;
  let rowSize = 29;
  let qrSize = 300;
  let storyLegalSize = 20;
  if (story) {
    const legalHeight = (size: number) => {
      ctx.font = font(lang, 400, size);
      return wrap(ctx, legal, inner).length * size * 1.35;
    };
    const fixedBelowRows = (q: number) => 24 + q + 32 + 80 + 12 + legalHeight(storyLegalSize) + 20;
    const avail = () => ctaTop - y - fixedBelowRows(qrSize);
    while (rows.length * 46 > avail() && qrSize > 240) qrSize -= 10;
    while (rows.length * 42 > avail() && storyLegalSize > 15) storyLegalSize -= 1;
    rowH = Math.max(40, Math.min(62, Math.floor(avail() / Math.max(rows.length, 1))));
    rowSize = Math.min(31, Math.round(rowH * 0.52));
  }
  for (const row of rows) {
    drawIcon(ctx, row.tone, pad + 18, y + rowH / 2, 16);
    ctx.font = font(lang, 600, rowSize);
    let size = rowSize;
    while (ctx.measureText(row.text).width > inner - 54 && size > 20) {
      size -= 1;
      ctx.font = font(lang, 600, size);
    }
    ctx.fillStyle = row.tone === 'alert' ? COLORS.alert : row.tone === 'warn' ? COLORS.warn : COLORS.ink;
    ctx.textBaseline = 'middle';
    ctx.fillText(row.text, pad + 50, y + rowH / 2 + 1);
    y += rowH;
  }
  y += story ? 24 : 18;

  // --- QR + proof block
  let qrBox: Box;
  const proof = `${t(lang, 'adkit.proof_id')} · ${proofId(d.snapshotSha256)}`;
  const verified = `${t(lang, 'adkit.verified_at')}: ${formatIst(d.verifiedAt)} · v${d.snapshotVersion}`;
  if (story) {
    qrBox = { x: (width - qrSize) / 2, y, w: qrSize, h: qrSize };
    roundRect(ctx, qrBox.x - 16, y - 16, qrSize + 32, qrSize + 32, 24);
    ctx.fillStyle = COLORS.card;
    ctx.fill();
    await drawQr(ctx, d.qrUrl, qrBox.x, y, qrSize);
    y += qrSize + 32;
    for (const [txt, w] of [[verified, 600], [proof, 400]] as const) {
      ctx.font = font(lang, w, 27);
      ctx.fillStyle = COLORS.ink;
      ctx.textBaseline = 'top';
      ctx.fillText(txt, (width - ctx.measureText(txt).width) / 2, y);
      y += 40;
    }
  } else {
    qrBox = { x: width - pad - qrSize, y, w: qrSize, h: qrSize };
    roundRect(ctx, qrBox.x - 14, y - 14, qrSize + 28, qrSize + 28, 22);
    ctx.fillStyle = COLORS.card;
    ctx.fill();
    await drawQr(ctx, d.qrUrl, qrBox.x, y, qrSize);
    const colW = qrBox.x - pad - 40;
    let ly = fitText(ctx, t(lang, 'adkit.scan'), { x: pad, y: y + 10, maxWidth: colW, maxHeight: 130, lang, weight: 700, size: 38, minSize: 26, color: COLORS.header });
    ly = fitText(ctx, verified, { x: pad, y: ly + 18, maxWidth: colW, maxHeight: 80, lang, weight: 600, size: 26, minSize: 20, color: COLORS.ink });
    fitText(ctx, proof, { x: pad, y: ly + 8, maxWidth: colW, maxHeight: 70, lang, weight: 400, size: 26, minSize: 20, color: COLORS.muted });
    y += qrSize + 30;
  }

  // --- Disclaimer + non-government notice (mandatory on every ad graphic)
  const bottomLimit = story ? ctaTop - 20 : height - 28;
  y = fitText(ctx, legal, {
    x: pad, y: y + (story ? 12 : 0), maxWidth: inner, maxHeight: bottomLimit - y - (story ? 12 : 0), lang, weight: 400,
    size: story ? storyLegalSize : 21, minSize: 13, color: COLORS.muted,
  });

  let cta: Box | undefined;
  if (story) {
    cta = { x: pad, y: ctaTop, w: inner, h: ctaH };
    roundRect(ctx, cta.x, cta.y, cta.w, cta.h, 26);
    ctx.fillStyle = COLORS.header;
    ctx.fill();
    ctx.font = font(lang, 700, 34);
    let size = 34;
    const text = `${t(lang, 'adkit.story_cta')}  ↓`;
    while (ctx.measureText(text).width > cta.w - 60 && size > 22) {
      size -= 1;
      ctx.font = font(lang, 700, size);
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cta.x + (cta.w - ctx.measureText(text).width) / 2, cta.y + cta.h / 2);
  }

  return { png: canvas.toBuffer('image/png'), width, height, layout: { qr: qrBox, contentBottom: y, cta } };
}
