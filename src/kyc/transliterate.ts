/**
 * Kannada -> Latin transliteration tuned for matching names as Indians spell them in English
 * (ಮಂಜುನಾಥ -> "manjunaatha", ಶಿವಣ್ಣ -> "shivanna"), not a scholarly ISO-15919 scheme.
 * Raw Bhoomi Kannada strings are stored untouched; this is only used for matching.
 */
const VOWELS: Record<string, string> = {
  'ಅ': 'a', 'ಆ': 'aa', 'ಇ': 'i', 'ಈ': 'ee', 'ಉ': 'u', 'ಊ': 'oo', 'ಋ': 'ru', 'ೠ': 'ru',
  'ಎ': 'e', 'ಏ': 'e', 'ಐ': 'ai', 'ಒ': 'o', 'ಓ': 'o', 'ಔ': 'au',
};
const CONSONANTS: Record<string, string> = {
  'ಕ': 'k', 'ಖ': 'kh', 'ಗ': 'g', 'ಘ': 'gh', 'ಙ': 'ng',
  'ಚ': 'ch', 'ಛ': 'chh', 'ಜ': 'j', 'ಝ': 'jh', 'ಞ': 'nj',
  'ಟ': 't', 'ಠ': 'th', 'ಡ': 'd', 'ಢ': 'dh', 'ಣ': 'n',
  'ತ': 't', 'ಥ': 'th', 'ದ': 'd', 'ಧ': 'dh', 'ನ': 'n',
  'ಪ': 'p', 'ಫ': 'ph', 'ಬ': 'b', 'ಭ': 'bh', 'ಮ': 'm',
  'ಯ': 'y', 'ರ': 'r', 'ಱ': 'r', 'ಲ': 'l', 'ವ': 'v', 'ಶ': 'sh', 'ಷ': 'sh', 'ಸ': 's', 'ಹ': 'h', 'ಳ': 'l', 'ೞ': 'l',
};
const VOWEL_SIGNS: Record<string, string> = {
  'ಾ': 'aa', 'ಿ': 'i', 'ೀ': 'ee', 'ು': 'u', 'ೂ': 'oo', 'ೃ': 'ru', 'ೄ': 'ru',
  'ೆ': 'e', 'ೇ': 'e', 'ೈ': 'ai', 'ೊ': 'o', 'ೋ': 'o', 'ೌ': 'au',
};
const VIRAMA = '್';
const ANUSVARA = 'ಂ';
const VISARGA = 'ಃ';
const LABIALS = new Set(['ಪ', 'ಫ', 'ಬ', 'ಭ', 'ಮ']);
const DIGITS = '೦೧೨೩೪೫೬೭೮೯';

export function transliterateKannada(input: string): string {
  const chars = [...input.normalize('NFC').replace(/[​-‍﻿]/g, '')];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    const next = chars[i + 1];
    if (CONSONANTS[ch] !== undefined) {
      out += CONSONANTS[ch];
      if (next === VIRAMA) {
        i++; // conjunct / dead consonant: no inherent vowel
      } else if (next !== undefined && VOWEL_SIGNS[next] !== undefined) {
        out += VOWEL_SIGNS[next];
        i++;
      } else {
        out += 'a';
      }
    } else if (VOWELS[ch] !== undefined) {
      out += VOWELS[ch];
    } else if (ch === ANUSVARA) {
      out += next !== undefined && LABIALS.has(next) ? 'm' : next !== undefined && CONSONANTS[next] !== undefined ? 'n' : 'm';
    } else if (ch === VISARGA) {
      out += 'h';
    } else if (DIGITS.includes(ch)) {
      out += String(DIGITS.indexOf(ch));
    } else {
      out += ch;
    }
  }
  return out;
}

export function containsKannada(s: string): boolean {
  return /[ಀ-೿]/.test(s);
}
