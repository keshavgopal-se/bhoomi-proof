import { jaroWinkler } from './jaroWinkler.js';
import { containsKannada, transliterateKannada } from './transliterate.js';

/** Relationship markers in RTC / Aadhaar names ("X bin Y", "X w/o Y", "S/O: Y", "ಕೋಂ"). */
const RELATION_RE =
  /\s+(?:bin|binti|s\/o|d\/o|w\/o|c\/o|h\/o|son\s+of|daughter\s+of|wife\s+of|husband\s+of|kom|ಬಿನ್|ಬಿನ್ತ್|ಕೋಂ|ಕೊಂ)\s+/i;
const HONORIFICS = new Set(['sri', 'shri', 'sree', 'shree', 'smt', 'srimati', 'kum', 'kumari', 'mr', 'mrs', 'ms', 'dr', 'late']);

/**
 * Phonetic normalisation applied to both sides so common English spellings of the same
 * Kannada name converge: aa/a, ee/i, oo/u, au/ow/w/v, sh/s, th/t, dh/d, doubled consonants.
 */
export function normalizeLatinName(s: string): string {
  let n = s.toLowerCase().replace(/[^a-z]/g, '');
  n = n
    .replace(/aa/g, 'a').replace(/ee|ii/g, 'i').replace(/oo|uu/g, 'u')
    .replace(/au|ou/g, 'ow').replace(/w/g, 'v')
    .replace(/chh/g, 'c').replace(/ch/g, 'c')
    .replace(/([kgtdpbjs])h/g, '$1')
    .replace(/z/g, 'j').replace(/q/g, 'k').replace(/f/g, 'p').replace(/x/g, 'ks')
    .replace(/(.)\1+/g, '$1')
    // Kannada -ayya names are anglicised as -aiah / -aih (Ramayya = Ramaiah, Kempayya = Kempaiah).
    .replace(/(?:aiah|aih|aya)$/, 'ay');
  if (n.length > 3 && n.endsWith('a')) n = n.slice(0, -1);
  return n;
}

export interface ParsedName {
  given: string; // normalised given name (relation removed, initials dropped)
  relation: string | null; // normalised father / husband name if present
}

export function parsePersonName(raw: string): ParsedName {
  const latin = containsKannada(raw) ? transliterateKannada(raw) : raw;
  const cleaned = latin.replace(/[.,:;()]/g, ' ').replace(/\s+/g, ' ').trim();
  const [givenPart = '', relationPart] = cleaned.split(RELATION_RE);
  const tokens = (s: string) =>
    s.split(' ').map((t) => t.toLowerCase()).filter((t) => t.length > 1 && !HONORIFICS.has(t));
  const given = tokens(givenPart).map(normalizeLatinName).join('');
  const relation = relationPart ? tokens(relationPart).map(normalizeLatinName).join('') : null;
  return { given, relation: relation || null };
}

/** Parse an Aadhaar care_of such as "S/O: Siddappa" or "W/O Nanjappa". */
export function parseCareOf(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const latin = containsKannada(raw) ? transliterateKannada(raw) : raw;
  const stripped = latin.replace(/^\s*(?:s|d|w|c|h)\s*\/\s*o\s*:?\s*/i, '');
  const name = stripped
    .replace(/[.,:;()]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !HONORIFICS.has(t.toLowerCase()))
    .map(normalizeLatinName)
    .join('');
  return name || null;
}

export interface KhatedarName {
  name_en?: string | null;
  name_kn?: string | null;
}

export interface OwnerMatchResult {
  matched: boolean;
  best_score: number;
  matched_index: number | null;
  care_of_score: number | null;
  scores: { index: number; score: number; via: 'name_en' | 'name_kn' }[];
}

/**
 * Compare the consented e-KYC name against every Bhoomi Khatedar (English and transliterated
 * Kannada forms). OWNER_VERIFIED when the best Jaro-Winkler score >= threshold (default 0.85).
 * care_of vs the RTC relation name is reported for audit but does not change the decision.
 */
export function matchOwner(
  kyc: { full_name: string; care_of?: string | null },
  khatedars: KhatedarName[],
  threshold = 0.85,
): OwnerMatchResult {
  const kycName = parsePersonName(kyc.full_name);
  const careOf = parseCareOf(kyc.care_of);
  const scores: OwnerMatchResult['scores'] = [];
  let best = { index: -1, score: 0, relation: null as string | null };
  khatedars.forEach((k, index) => {
    for (const via of ['name_en', 'name_kn'] as const) {
      const raw = k[via];
      if (!raw) continue;
      const parsed = parsePersonName(raw);
      if (!parsed.given || !kycName.given) continue;
      const score = jaroWinkler(kycName.given, parsed.given);
      scores.push({ index, score: Math.round(score * 10000) / 10000, via });
      if (score > best.score) best = { index, score, relation: parsed.relation };
    }
  });
  const bestScore = Math.round(best.score * 10000) / 10000;
  return {
    matched: best.index >= 0 && bestScore >= threshold,
    best_score: bestScore,
    matched_index: best.index >= 0 && bestScore >= threshold ? best.index : null,
    care_of_score: careOf && best.relation ? Math.round(jaroWinkler(careOf, best.relation) * 10000) / 10000 : null,
    scores,
  };
}
