import { t, type Lang } from '../i18n/index.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** DD-MMM-YYYY HH:MM IST (blueprint 1.2). IST has no DST, so a fixed +05:30 offset is exact. */
export function formatIst(date: Date): string {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mmm = MONTHS[ist.getUTCMonth()];
  const yyyy = ist.getUTCFullYear();
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mi = String(ist.getUTCMinutes()).padStart(2, '0');
  return `${dd}-${mmm}-${yyyy} ${hh}:${mi} IST`;
}

export function snapshotDisclaimer(lang: Lang, verifiedAt: Date): string {
  return t(lang, 'disclaimer.snapshot', { ts: formatIst(verifiedAt) });
}
