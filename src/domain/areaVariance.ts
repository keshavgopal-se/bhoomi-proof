/**
 * RTC extent vs Dishaank map area (product decision, 13-Dec-2026):
 *   <= 5%      MATCHED
 *   5% - 20%   AREA_VARIANCE_NOTED  - warning badge showing both areas; pass still allowed
 *                                     (Kharab deductions and historical digitisation skew)
 *   > 20%      MISMATCH             - blocks the Verified Listing Pass
 */
export const AREA_MATCH_TOLERANCE_PCT = 5.0;
export const AREA_PASS_BLOCK_PCT = 20.0;

export type RtcMatchFlag = 'MATCHED' | 'AREA_VARIANCE_NOTED' | 'MISMATCH' | 'PENDING';

export function classifyAreaVariance(variancePct: number | null | undefined): RtcMatchFlag {
  if (variancePct === null || variancePct === undefined || !Number.isFinite(variancePct)) return 'PENDING';
  if (variancePct <= AREA_MATCH_TOLERANCE_PCT) return 'MATCHED';
  if (variancePct <= AREA_PASS_BLOCK_PCT) return 'AREA_VARIANCE_NOTED';
  return 'MISMATCH';
}

export function areaVarianceBlocksPass(flag: string | null | undefined): boolean {
  return flag === 'MISMATCH';
}
