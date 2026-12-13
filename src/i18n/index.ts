import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const en = require('./en.json') as Record<string, string>;
const kn = require('./kn.json') as Record<string, string>;

export type Lang = 'en' | 'kn';
export const dictionaries: Record<Lang, Record<string, string>> = { en, kn };

/** Resolve language: explicit ?lang= wins, then a kn / kn-IN Accept-Language, else English. */
export function resolveLang(queryLang?: string | null, acceptLanguage?: string | null): Lang {
  if (queryLang === 'kn' || queryLang === 'en') return queryLang;
  if (acceptLanguage && /(^|,)\s*kn(-IN)?\b/i.test(acceptLanguage)) return 'kn';
  return 'en';
}

export function t(lang: Lang, key: string, vars: Record<string, string> = {}): string {
  const template = dictionaries[lang][key] ?? dictionaries.en[key];
  if (template === undefined) throw new Error(`Missing i18n key: ${key}`);
  return template.replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? `{${name}}`);
}
