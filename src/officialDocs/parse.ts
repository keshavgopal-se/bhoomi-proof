/**
 * Field extraction from the text layer of official PDFs.
 *
 * DEV TEMPLATE ONLY: this reads the "Label: value" layout of the BhoomiProof dev fixtures
 * (`npm run docs:fixtures`). Real Bhoomi i-RTC, i-MR and Kaveri 2.0 Form 15/16 PDFs each need their
 * own template parser (and Nudi / legacy-font Kannada handling); add them here as more
 * OfficialDocParser entries once sample signed PDFs are available.
 */
export type OfficialDocType = 'RTC' | 'MUTATION_REGISTER' | 'EC_FORM15' | 'EC_FORM16';

export interface ParsedLocation {
  district: string;
  taluk: string;
  hobli: string | null;
  village: string;
  survey_number: string;
  hissa_number: string | null;
}

export interface ParsedRtc extends ParsedLocation {
  doc_type: 'RTC';
  year: string; // "2026-27"
  extent_acre_gunta: string;
  survey_total_extent_acre_gunta: string;
  land_class: 'AGRICULTURAL' | 'NA_CONVERTED';
  khatedars: { name_en: string; name_kn: string; khata_no: string; share_extent: string }[];
  survey_hissa_entries: string[];
  col9_rights_liabilities: string;
  col11_other_details: string;
}

export interface ParsedMutationRegister extends ParsedLocation {
  doc_type: 'MUTATION_REGISTER';
  period_from: string;
  period_to: string;
  mutations: { mr_no: string; date: string; nature: string }[];
}

export interface ParsedEc extends ParsedLocation {
  doc_type: 'EC_FORM15' | 'EC_FORM16';
  period_from: string;
  period_to: string;
  transactions: { doc_no: string; registered_on: string; nature: string; nature_kn: string; status: 'ACTIVE' | 'RELEASED' | 'COMPLETED' }[];
}

export type ParsedDoc = ParsedRtc | ParsedMutationRegister | ParsedEc;

export class DocParseError extends Error {}

function kv(text: string): { map: Map<string, string>; multi: Map<string, string[]> } {
  const map = new Map<string, string>();
  const multi = new Map<string, string[]>();
  for (const raw of text.split(/\r?\n/)) {
    const i = raw.indexOf(':');
    if (i <= 0) continue;
    const key = raw.slice(0, i).trim().toLowerCase();
    const value = raw.slice(i + 1).trim();
    if (!map.has(key)) map.set(key, value);
    multi.set(key, [...(multi.get(key) ?? []), value]);
  }
  return { map, multi };
}

export function detectDocType(text: string): OfficialDocType | null {
  const doc = /Document:\s*(.+)/i.exec(text)?.[1] ?? '';
  if (/i-?RTC|Pahani/i.test(doc)) return 'RTC';
  if (/Mutation Register|i-?MR/i.test(doc)) return 'MUTATION_REGISTER';
  if (/Form\s*-?\s*15/i.test(doc)) return 'EC_FORM15';
  if (/Form\s*-?\s*16/i.test(doc)) return 'EC_FORM16';
  return null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function parseOfficialText(text: string): ParsedDoc {
  const type = detectDocType(text);
  if (!type) throw new DocParseError('Could not tell which document this is');
  const { map, multi } = kv(text);
  const need = (k: string) => {
    const v = map.get(k);
    if (!v) throw new DocParseError(`Missing "${k}"`);
    return v;
  };
  const opt = (k: string) => map.get(k) || null;
  const loc: ParsedLocation = {
    district: need('district'),
    taluk: need('taluk'),
    hobli: opt('hobli'),
    village: need('village'),
    survey_number: need('survey no'),
    hissa_number: opt('hissa no'),
  };
  const period = () => {
    const m = /^(\d{4}-\d{2}-\d{2})\s+to\s+(\d{4}-\d{2}-\d{2})$/i.exec(need('period'));
    if (!m) throw new DocParseError('Period must look like 2011-04-01 to 2026-12-01');
    return { period_from: m[1]!, period_to: m[2]! };
  };
  const rows = (k: string) => (multi.get(k) ?? []).map((v) => v.split('|').map((p) => p.trim()));

  if (type === 'RTC') {
    const year = need('year');
    if (!/^\d{4}-\d{2}$/.test(year)) throw new DocParseError('Year must look like 2026-27');
    const extent = need('extent (a-g)');
    return {
      doc_type: 'RTC',
      ...loc,
      year,
      extent_acre_gunta: extent,
      survey_total_extent_acre_gunta: opt('survey total extent (a-g)') ?? extent,
      land_class: /NA|non.?agri|converted/i.test(need('land class')) ? 'NA_CONVERTED' : 'AGRICULTURAL',
      khatedars: rows('khatedar').map(([name, khata, share]) => ({
        name_en: name ?? '',
        name_kn: name ?? '',
        khata_no: (khata ?? '').replace(/^khata\s*/i, ''),
        share_extent: share ?? extent,
      })),
      survey_hissa_entries: (opt('survey hissa entries') ?? loc.hissa_number ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      col9_rights_liabilities: need('col 9 rights & liabilities'),
      col11_other_details: opt('col 11 other details') ?? '',
    };
  }
  if (type === 'MUTATION_REGISTER') {
    return {
      doc_type: 'MUTATION_REGISTER',
      ...loc,
      ...period(),
      mutations: rows('mutation').map(([mr_no, date, nature]) => ({ mr_no: mr_no ?? '', date: date ?? '', nature: nature ?? '' })),
    };
  }
  const p = period();
  if (!DATE.test(p.period_from) || !DATE.test(p.period_to)) throw new DocParseError('Bad EC period');
  return {
    doc_type: type,
    ...loc,
    ...p,
    transactions: rows('transaction').map(([doc_no, registered_on, nature, status]) => ({
      doc_no: doc_no ?? '',
      registered_on: registered_on ?? '',
      nature: nature ?? '',
      nature_kn: nature ?? '',
      status: (['ACTIVE', 'RELEASED', 'COMPLETED'].includes((status ?? '').toUpperCase()) ? (status ?? '').toUpperCase() : 'COMPLETED') as
        'ACTIVE' | 'RELEASED' | 'COMPLETED',
    })),
  };
}

/** Lower-case, letters and digits only, drop a trailing "a" (Kollegal / Kollegala). */
export function sameName(a: string | null | undefined, b: string | null | undefined): boolean {
  const n = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9ಀ-೿]/g, '').replace(/a$/, '');
  return !!a && !!b && n(a) === n(b);
}

export function yearsBetween(from: string, to: string): number {
  return Math.round(((Date.parse(to) - Date.parse(from)) / (365.25 * 86400000)) * 10) / 10;
}

/** Karnataka RTC year for a date: April-March, written "2026-27". */
export function currentRtcYear(now: Date): string {
  const ist = new Date(now.getTime() + 5.5 * 3600000);
  const y = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
}
