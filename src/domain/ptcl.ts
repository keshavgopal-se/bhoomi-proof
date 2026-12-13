/**
 * PTCL / Grant & Litigation rule engine (blueprint 6.1.1).
 *
 * Scans RTC Column 9 (ಹಕ್ಕು ಮತ್ತು ಋಣಗಳು - rights & liabilities) and Column 11
 * (ಇತರೆ ವಿವರಗಳು - other details) for grant / restriction / lien / litigation keywords
 * in Kannada and English.
 *
 * Deliberately conservative: a keyword hit always raises a flag, even if the entry also says the
 * loan was cleared or the stay vacated. A false alarm costs the seller a lawyer's check; a missed
 * PTCL grant can void the buyer's sale. Negation handling is left to human review.
 */
export type PtclFlag = 'CLEAR' | 'HIGH_RISK_GRANT' | 'ACTIVE_LIEN_OR_STAY';
export type RtcColumn = 'COL_9' | 'COL_11';

interface Rule {
  id: string;
  flag: Exclude<PtclFlag, 'CLEAR'>;
  pattern: RegExp;
}

const RULES: Rule[] = [
  // --- Government grant / PTCL / non-alienation -> HIGH_RISK_GRANT
  { id: 'DARKHAST', flag: 'HIGH_RISK_GRANT', pattern: /ದರ್ಖಾಸ್ತು|ದರಖಾಸ್ತು|\bdark?hast?h?\b|\bdarkast\b/iu },
  { id: 'GRANTED', flag: 'HIGH_RISK_GRANT', pattern: /ಮಂಜೂರಾತಿ|(?<!ಸಾಲ\s{0,3})ಮಂಜೂರಾದ\s*ಜಮೀನು|\bgranted\s+land\b|\bland\s+grant(ed)?\b|\bgrant\s+land\b/iu },
  { id: 'SAGUVALI_CHIT', flag: 'HIGH_RISK_GRANT', pattern: /ಸಾಗುವಳಿ\s*ಚೀಟಿ|\bsaguvali\b|\bsagu?vali\s+chit\b/iu },
  { id: 'PTCL', flag: 'HIGH_RISK_GRANT', pattern: /\bp\.?\s?t\.?\s?c\.?\s?l\b|ಪಿ\.?\s?ಟಿ\.?\s?ಸಿ\.?\s?ಎಲ್/iu },
  { id: 'NON_ALIENATION', flag: 'HIGH_RISK_GRANT', pattern: /ಪರಭಾರೆ\s*ನಿಷೇಧ|\bnon[-\s]?alienat(ion|ed|able)\b|\bnot\s+to\s+be\s+alienated\b/iu },
  // --- Liens, stays, litigation, acquisition -> ACTIVE_LIEN_OR_STAY
  { id: 'STAY_ORDER', flag: 'ACTIVE_LIEN_OR_STAY', pattern: /ತಡೆಯಾಜ್ಞೆ|\bstay\s+order\b|\binjunction\b/iu },
  { id: 'ORIGINAL_SUIT', flag: 'ACTIVE_LIEN_OR_STAY', pattern: /\bO\.?\s?S\.?\s*No\b|ಓ\.?\s?ಎಸ್\.?\s*ನಂ/iu },
  { id: 'LAND_ACQUISITION', flag: 'ACTIVE_LIEN_OR_STAY', pattern: /ಭೂಸ್ವಾಧೀನ|ಭೂ\s+ಸ್ವಾಧೀನ|\bland\s+acquisition\b|\bacquired\s+(by|for)\b/iu },
  { id: 'BANK_LOAN', flag: 'ACTIVE_LIEN_OR_STAY', pattern: /ಬ್ಯಾಂಕ್\s*(ನ\s*)?ಸಾಲ|ಸಂಘ(ದ)?\s*ಸಾಲ|\bbank\s+loan\b|\bmortgage(d)?\b|\bhypothecat(ion|ed)\b/iu },
];

export interface PtclMatch {
  ruleId: string;
  flag: Exclude<PtclFlag, 'CLEAR'>;
  column: RtcColumn;
  matchedText: string;
}

export interface PtclResult {
  flag: PtclFlag;
  flags: Exclude<PtclFlag, 'CLEAR'>[];
  matches: PtclMatch[];
}

/** NFC-normalise, drop zero-width joiners (common in Kannada RTC text) and collapse whitespace. */
export function normalizeRtcText(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .normalize('NFC')
    .replace(/[​-‍﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parsePtclColumns(col9: string | null | undefined, col11: string | null | undefined): PtclResult {
  const matches: PtclMatch[] = [];
  const columns: [RtcColumn, string][] = [
    ['COL_9', normalizeRtcText(col9)],
    ['COL_11', normalizeRtcText(col11)],
  ];
  for (const [column, text] of columns) {
    if (!text) continue;
    for (const rule of RULES) {
      const m = rule.pattern.exec(text);
      if (m) matches.push({ ruleId: rule.id, flag: rule.flag, column, matchedText: m[0] });
    }
  }
  const flags = [...new Set(matches.map((m) => m.flag))];
  // A grant / PTCL restriction can void a sale outright, so it outranks a lien or stay
  // (both are always listed in `flags` and the gated payload).
  const flag: PtclFlag = flags.includes('HIGH_RISK_GRANT')
    ? 'HIGH_RISK_GRANT'
    : flags.includes('ACTIVE_LIEN_OR_STAY')
      ? 'ACTIVE_LIEN_OR_STAY'
      : 'CLEAR';
  return { flag, flags, matches };
}
