import { describe, expect, it } from 'vitest';
import { normalizeRtcText, parsePtclColumns } from '../../src/domain/ptcl.js';

describe('PTCL / Grant & Litigation keyword engine', () => {
  it('returns CLEAR for a clean RTC', () => {
    const r = parsePtclColumns('ಯಾವುದೇ ಋಣ ದಾಖಲಾಗಿಲ್ಲ (No liabilities recorded)', 'ಖುಷ್ಕಿ ಜಮೀನು, ಬೆಳೆ: ರಾಗಿ');
    expect(r.flag).toBe('CLEAR');
    expect(r.matches).toEqual([]);
  });

  it.each([
    ['ದರ್ಖಾಸ್ತು ಮೂಲಕ ಮಂಜೂರು', 'DARKHAST'],
    ['ದರಖಾಸ್ತು ಜಮೀನು', 'DARKHAST'],
    ['Darkhast grant No. 12/1980', 'DARKHAST'],
    ['ಮಂಜೂರಾತಿ ಆದೇಶ ಸಂಖ್ಯೆ 44', 'GRANTED'],
    ['Granted land under LGR 1969', 'GRANTED'],
    ['ಸಾಗುವಳಿ ಚೀಟಿ ನೀಡಲಾಗಿದೆ', 'SAGUVALI_CHIT'],
    ['Saguvali chit issued 1991', 'SAGUVALI_CHIT'],
    ['PTCL Act applies', 'PTCL'],
    ['P.T.C.L. restriction', 'PTCL'],
    ['ಪಿಟಿಸಿಎಲ್ ಕಾಯ್ದೆ', 'PTCL'],
    ['ಪರಭಾರೆ ನಿಷೇಧ', 'NON_ALIENATION'],
    ['Non-alienation clause 15 years', 'NON_ALIENATION'],
  ])('flags HIGH_RISK_GRANT for %s', (text, rule) => {
    const r = parsePtclColumns(text, '');
    expect(r.flag).toBe('HIGH_RISK_GRANT');
    expect(r.matches.map((m) => m.ruleId)).toContain(rule);
    expect(r.matches[0]!.column).toBe('COL_9');
  });

  it.each([
    ['ತಡೆಯಾಜ್ಞೆ ಜಾರಿಯಲ್ಲಿದೆ', 'STAY_ORDER'],
    ['Stay order by Hon. High Court', 'STAY_ORDER'],
    ['O.S. No. 145/2023 pending', 'ORIGINAL_SUIT'],
    ['OS No 12/2020', 'ORIGINAL_SUIT'],
    ['O.S.No.77/2019', 'ORIGINAL_SUIT'],
    ['ಭೂಸ್ವಾಧೀನ ಅಧಿಸೂಚನೆ', 'LAND_ACQUISITION'],
    ['Land acquisition notified for NH-948', 'LAND_ACQUISITION'],
    ['ಕೆನರಾ ಬ್ಯಾಂಕ್ ಸಾಲ ₹4,50,000', 'BANK_LOAN'],
    ['ಪ್ರಾಥಮಿಕ ಕೃಷಿ ಸಹಕಾರ ಸಂಘದ ಸಾಲ', 'BANK_LOAN'],
    ['Bank loan from SBI', 'BANK_LOAN'],
  ])('flags ACTIVE_LIEN_OR_STAY for %s (Column 11)', (text, rule) => {
    const r = parsePtclColumns(null, text);
    expect(r.flag).toBe('ACTIVE_LIEN_OR_STAY');
    expect(r.matches.map((m) => m.ruleId)).toContain(rule);
    expect(r.matches[0]!.column).toBe('COL_11');
  });

  it('ranks a grant above a lien when both appear, and reports both', () => {
    const r = parsePtclColumns('ಕೆನರಾ ಬ್ಯಾಂಕ್ ಸಾಲ', 'ದರ್ಖಾಸ್ತು ಮಂಜೂರಾತಿ');
    expect(r.flag).toBe('HIGH_RISK_GRANT');
    expect(r.flags.sort()).toEqual(['ACTIVE_LIEN_OR_STAY', 'HIGH_RISK_GRANT']);
  });

  it('matches Kannada keywords split by zero-width joiners and odd spacing', () => {
    const zwnj = '‌';
    expect(parsePtclColumns(`ತಡೆ${zwnj}ಯಾಜ್ಞೆ`, '').flag).toBe('ACTIVE_LIEN_OR_STAY');
    expect(parsePtclColumns('ಸಾಗುವಳಿ    ಚೀಟಿ', '').flag).toBe('HIGH_RISK_GRANT');
    expect(normalizeRtcText(`  a${zwnj}b \n c `)).toBe('ab c');
  });

  it('does not treat a sanctioned loan ("ಸಾಲ ಮಂಜೂರಾದ") as a land grant', () => {
    const r = parsePtclColumns('ಬ್ಯಾಂಕ್ ಸಾಲ ಮಂಜೂರಾದ ಜಮೀನು', '');
    expect(r.flags).toEqual(['ACTIVE_LIEN_OR_STAY']);
  });

  it('does not fire on look-alike words', () => {
    expect(parsePtclColumns('Purpose: POS No. 4 shop; Grant road widening survey', 'ptclx').flag).toBe('CLEAR');
  });

  it('is conservative: a cleared loan is still flagged for human review', () => {
    expect(parsePtclColumns('Bank loan closed in 2020', '').flag).toBe('ACTIVE_LIEN_OR_STAY');
  });
});
