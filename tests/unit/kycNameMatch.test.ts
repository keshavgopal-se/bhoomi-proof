import { describe, expect, it } from 'vitest';
import { jaro, jaroWinkler } from '../../src/kyc/jaroWinkler.js';
import { matchOwner, normalizeLatinName, parseCareOf, parsePersonName } from '../../src/kyc/nameMatch.js';
import { containsKannada, transliterateKannada } from '../../src/kyc/transliterate.js';
import { DigiLockerError, MockDigiLockerAdapter } from '../../src/kyc/digilocker.js';

describe('Kannada -> Latin transliteration', () => {
  // Long vowels keep their length (aa); normalizeLatinName folds them before matching.
  it.each([
    ['ಮಂಜುನಾಥ', 'manjunaatha'],
    ['ಸಿದ್ದಪ್ಪ', 'siddappa'],
    ['ರಾಮಯ್ಯ', 'raamayya'],
    ['ಲಕ್ಷ್ಮಮ್ಮ', 'lakshmamma'],
    ['ಗೌರಮ್ಮ', 'gauramma'],
    ['ಶಿವಣ್ಣ', 'shivanna'],
  ])('%s -> %s', (kn, en) => {
    expect(transliterateKannada(kn)).toBe(en);
  });
  it('maps anusvara by the following consonant (ಸಂಪತ್ -> sampath style)', () => {
    expect(transliterateKannada('ಸಂಪತ್')).toMatch(/^samp/);
    expect(transliterateKannada('ಮಂಜು')).toMatch(/^manj/);
  });
  it('normalises to the same key as the common English spelling', () => {
    expect(normalizeLatinName(transliterateKannada('ಮಂಜುನಾಥ'))).toBe(normalizeLatinName('Manjunatha'));
    expect(normalizeLatinName(transliterateKannada('ರಾಮಯ್ಯ'))).toBe(normalizeLatinName('Ramaiah'));
  });
  it('detects Kannada script', () => {
    expect(containsKannada('ಮಂಜು S')).toBe(true);
    expect(containsKannada('Manju S')).toBe(false);
  });
});

describe('Jaro-Winkler', () => {
  it('known values', () => {
    expect(jaro('martha', 'marhta')).toBeCloseTo(0.9444, 3);
    expect(jaroWinkler('martha', 'marhta')).toBeCloseTo(0.9611, 3);
    expect(jaroWinkler('dixon', 'dicksonx')).toBeCloseTo(0.8133, 3);
    expect(jaroWinkler('abc', 'abc')).toBe(1);
    expect(jaroWinkler('', 'abc')).toBe(0);
    expect(jaroWinkler('abc', 'xyz')).toBe(0);
  });
  it('is symmetric', () => {
    expect(jaroWinkler('manjunath', 'manjunatha')).toBeCloseTo(jaroWinkler('manjunatha', 'manjunath'), 10);
  });
});

describe('name normalisation and parsing', () => {
  it('folds common Kannada-English spelling variants', () => {
    expect(normalizeLatinName('Gowramma')).toBe(normalizeLatinName('Gauramma'));
    expect(normalizeLatinName('Manjunatha')).toBe(normalizeLatinName('Manjunath'));
    expect(normalizeLatinName('Siddappa')).toBe(normalizeLatinName('Sidappa'));
    expect(normalizeLatinName('Shivanna')).toBe(normalizeLatinName('Sivanna'));
  });
  it('splits the relation (bin / S/O / W/O / ಬಿನ್ / ಕೋಂ) and drops initials and honorifics', () => {
    expect(parsePersonName('Manjunatha bin Siddappa').relation).toBeTruthy();
    expect(parsePersonName('ಮಂಜುನಾಥ ಬಿನ್ ಸಿದ್ದಪ್ಪ').relation).toBeTruthy();
    expect(parsePersonName('ಲಕ್ಷ್ಮಮ್ಮ ಕೋಂ ನಂಜಪ್ಪ').relation).toBeTruthy();
    expect(parsePersonName('Sri Manjunath S').given).toBe(parsePersonName('Manjunatha').given);
    expect(parsePersonName('Lakshmamma W/O Nanjappa').given).toBe(parsePersonName('Lakshmamma').given);
  });
  it('parses Aadhaar care_of', () => {
    expect(parseCareOf('S/O: Siddappa')).toBe(parsePersonName('Siddappa').given);
    expect(parseCareOf(null)).toBeNull();
  });
});

describe('matchOwner (threshold 0.85)', () => {
  const rtc = [{ name_kn: 'ಮಂಜುನಾಥ ಬಿನ್ ಸಿದ್ದಪ್ಪ', name_en: 'Manjunatha bin Siddappa' }];

  it('matches the English e-KYC name to the Kannada RTC entry, with a care_of score', () => {
    const r = matchOwner({ full_name: 'Manjunath S', care_of: 'S/O: Siddappa' }, rtc);
    expect(r.matched).toBe(true);
    expect(r.best_score).toBeGreaterThanOrEqual(0.85);
    expect(r.matched_index).toBe(0);
    expect(r.care_of_score).toBe(1);
  });
  it('matches against the Kannada form alone (no English on the RTC)', () => {
    const r = matchOwner({ full_name: 'Manjunatha' }, [{ name_kn: 'ಮಂಜುನಾಥ ಬಿನ್ ಸಿದ್ದಪ್ಪ' }]);
    expect(r.matched).toBe(true);
    expect(r.scores[0]!.via).toBe('name_kn');
  });
  it('tolerates spelling variants (Gowramma vs ಗೌರಮ್ಮ)', () => {
    expect(matchOwner({ full_name: 'Gowramma' }, [{ name_kn: 'ಗೌರಮ್ಮ ಕೋಂ ಶಿವಣ್ಣ' }]).matched).toBe(true);
  });
  it('rejects a different person, and does not match on the father name', () => {
    expect(matchOwner({ full_name: 'Ravi Kumar' }, rtc).matched).toBe(false);
    expect(matchOwner({ full_name: 'Manohar' }, rtc).matched).toBe(false);
    const father = matchOwner({ full_name: 'Siddappa' }, rtc);
    expect(father.matched).toBe(false);
    expect(father.best_score).toBeLessThan(0.85);
  });
  it('picks the right joint Khatedar', () => {
    const r = matchOwner({ full_name: 'Lakshmamma' }, [
      { name_en: 'Ramaiah bin Kempaiah' },
      { name_en: 'Lakshmamma w/o Nanjappa' },
    ]);
    expect(r).toMatchObject({ matched: true, matched_index: 1 });
  });
  it('honours a stricter threshold', () => {
    const r = matchOwner({ full_name: 'Manjunatha' }, [{ name_en: 'Manjappa' }], 0.95);
    expect(r.matched).toBe(false);
  });
});

describe('MockDigiLockerAdapter', () => {
  const dl = new MockDigiLockerAdapter();
  it('returns the identity and an e-Aadhaar style XML', async () => {
    const r = await dl.exchangeCode('mock:Manjunath S|S/O: Siddappa');
    expect(r.identity).toEqual({ full_name: 'Manjunath S', care_of: 'S/O: Siddappa' });
    expect(r.rawXml).toContain('<Poi name="Manjunath S"');
  });
  it('escapes XML special characters', async () => {
    expect((await dl.exchangeCode('mock:A<b>"c|x')).rawXml).not.toContain('<b>');
  });
  it('maps invalid and down codes to typed errors', async () => {
    await expect(dl.exchangeCode('mock-invalid')).rejects.toMatchObject({ code: 'INVALID_GRANT' });
    await expect(dl.exchangeCode('mock-down')).rejects.toBeInstanceOf(DigiLockerError);
    await expect(dl.exchangeCode('mock-down')).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
  });
});
