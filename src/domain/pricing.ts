/** Pricing catalog (blueprint 4.1): GST-exclusive base + 18% GST, amounts in paise. */
export type TierCode = 'FREE_PREVIEW' | 'SINGLE_45D' | 'SINGLE_90D' | 'BROKER_10_30D' | 'REFRESH_ADDON' | 'BUYER_DEEPDIVE';

export interface Tier {
  code: TierCode;
  basePaise: number;
  gstPaise: number;
  amountPaise: number;
  validityDays: number | null;
  refreshCredits: number;
  /** Which tiers POST /passes/order sells in Milestone 2. */
  orderable: boolean;
  kind: 'PASS' | 'ADDON' | 'OTHER';
}

export const GST_RATE = 0.18;

function tier(code: TierCode, baseRupees: number, validityDays: number | null, refreshCredits: number, kind: Tier['kind'], orderable: boolean): Tier {
  const basePaise = baseRupees * 100;
  const gstPaise = Math.round(basePaise * GST_RATE);
  return { code, basePaise, gstPaise, amountPaise: basePaise + gstPaise, validityDays, refreshCredits, kind, orderable };
}

export const TIERS: Record<TierCode, Tier> = {
  FREE_PREVIEW: tier('FREE_PREVIEW', 0, null, 0, 'OTHER', false),
  SINGLE_45D: tier('SINGLE_45D', 799, 45, 3, 'PASS', true),
  SINGLE_90D: tier('SINGLE_90D', 1299, 90, 6, 'PASS', true),
  // Broker 10-slot bundle and buyer deep-dive need their own flows (bundle slots / buyer captures).
  BROKER_10_30D: tier('BROKER_10_30D', 2999, 30, 3, 'PASS', false),
  REFRESH_ADDON: tier('REFRESH_ADDON', 99, null, 2, 'ADDON', true),
  BUYER_DEEPDIVE: tier('BUYER_DEEPDIVE', 199, null, 0, 'OTHER', false),
};

export function isTierCode(v: string): v is TierCode {
  return Object.hasOwn(TIERS, v);
}
