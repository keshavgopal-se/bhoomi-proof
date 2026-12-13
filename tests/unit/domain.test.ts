import { describe, expect, it } from 'vitest';
import { areaVarianceBlocksPass, classifyAreaVariance } from '../../src/domain/areaVariance.js';
import { guntasToSqm, parseAcreGuntas, sqmToGuntas } from '../../src/domain/area.js';
import { formatIst, snapshotDisclaimer } from '../../src/domain/disclaimer.js';
import { KarnatakaBhoomiProvider, providerFor, UnsupportedStateProvider } from '../../src/domain/landRecordProvider.js';
import { canonicalJson, sha256Hex, snapshotHash, truncatedFingerprint } from '../../src/domain/snapshot.js';
import { capabilitiesFor } from '../../src/domain/stateRegistry.js';
import { ApiError } from '../../src/errors.js';
import { dictionaries, resolveLang, t } from '../../src/i18n/index.js';
import { splitSurvey } from '../../src/services/plotService.js';

describe('acre-gunta conversions', () => {
  it('parses RTC extents', () => {
    expect(parseAcreGuntas('1-39')).toBe(79);
    expect(parseAcreGuntas('0-20')).toBe(20);
    expect(parseAcreGuntas('2-09-08')).toBe(89.5);
    expect(() => parseAcreGuntas('1-45')).toThrow();
    expect(() => parseAcreGuntas('abc')).toThrow();
  });
  it('converts guntas and square metres', () => {
    expect(guntasToSqm(40)).toBeCloseTo(4046.856, 2);
    expect(sqmToGuntas(4046.8564224)).toBeCloseTo(40, 6);
  });
});

describe('IST timestamp + bilingual disclaimer', () => {
  it('formats DD-MMM-YYYY HH:MM IST', () => {
    expect(formatIst(new Date('2026-12-13T10:00:00Z'))).toBe('13-Dec-2026 15:30 IST');
    expect(formatIst(new Date('2026-12-31T19:45:00Z'))).toBe('01-Jan-2027 01:15 IST');
  });
  it('fills the disclaimer in both languages', () => {
    const at = new Date('2026-12-13T10:00:00Z');
    expect(snapshotDisclaimer('en', at)).toMatch(/^Data-Verified Record Snapshot as of 13-Dec-2026 15:30 IST\. /);
    expect(snapshotDisclaimer('en', at)).toContain('not a legal title guarantee');
    expect(snapshotDisclaimer('kn', at)).toMatch(/^13-Dec-2026 15:30 IST ರಂದು ಪರಿಶೀಲಿಸಲಾದ/);
  });
});

describe('i18n', () => {
  it('has the same keys in en and kn', () => {
    expect(Object.keys(dictionaries.kn).sort()).toEqual(Object.keys(dictionaries.en).sort());
  });
  it('uses the blueprint canonical strings', () => {
    expect(t('kn', 'badge.verified')).toBe('ದಾಖಲೆ ಪರಿಶೀಲಿತ ವರದಿ');
    expect(t('en', 'boundary.edge_ambiguous')).toBe('Pin Too Close to Boundary Edge — Move 10m Inward');
    expect(t('kn', 'sync.queued')).toBe('ಸರ್ಕಾರಿ ಸರ್ವರ್ ಕಾರ್ಯನಿರತವಾಗಿದೆ — ಸ್ವಯಂಚಾಲಿತವಾಗಿ ಮರುಪ್ರಯತ್ನಿಸಲಾಗುತ್ತಿದೆ');
  });
  it('defaults to Kannada for ?lang=kn or a kn-IN device locale', () => {
    expect(resolveLang('kn', null)).toBe('kn');
    expect(resolveLang(undefined, 'kn-IN,en;q=0.8')).toBe('kn');
    expect(resolveLang('en', 'kn-IN')).toBe('en');
    expect(resolveLang(undefined, 'en-IN')).toBe('en');
  });
  it('carries the BhoomiProof non-government notice', () => {
    expect(t('en', 'brand.non_govt_notice')).toMatch(/not affiliated with.*Government of Karnataka/);
    expect(t('kn', 'brand.non_govt_notice')).toContain('ಸಂಯೋಜಿತವಾಗಿಲ್ಲ');
  });
});

describe('snapshot hashing', () => {
  it('is independent of key order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: 0 }] } })).toBe('{"a":{"c":[3,{"e":0,"f":1}],"d":2},"b":1}');
  });
  it('changes when the version or content changes', () => {
    const base = { plotId: 'p', version: 1, verifiedAt: new Date('2026-12-13T10:00:00Z'), publicSummary: { a: 1 }, gatedPayload: { b: 2 } };
    const h1 = snapshotHash(base);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(snapshotHash({ ...base, publicSummary: { a: 1 } })).toBe(h1);
    expect(snapshotHash({ ...base, version: 2 })).not.toBe(h1);
    expect(snapshotHash({ ...base, gatedPayload: { b: 3 } })).not.toBe(h1);
  });
  it('truncates fingerprints like 8f94...c21a', () => {
    expect(truncatedFingerprint(sha256Hex('x'))).toMatch(/^[0-9a-f]{4}\.\.\.[0-9a-f]{4}$/);
  });
});

describe('State Geo-Fence capability matrix + provider adapters', () => {
  it('enables everything in Karnataka', () => {
    expect(capabilitiesFor('KA')).toMatchObject({ revenue_records_enabled: true, cadastral_lock_enabled: true, paid_listing_pass_enabled: true });
    expect(providerFor('KA')).toBeInstanceOf(KarnatakaBhoomiProvider);
    expect(() => providerFor('KA').assertPassPurchasable()).not.toThrow();
  });
  it('allows only ISRO analytics outside Karnataka and blocks pass purchase with 422', () => {
    const caps = capabilitiesFor(null);
    expect(caps).toMatchObject({ revenue_records_enabled: false, cadastral_lock_enabled: false, isro_vedas_enabled: true, paid_listing_pass_enabled: false });
    const provider = providerFor('TN');
    expect(provider).toBeInstanceOf(UnsupportedStateProvider);
    try {
      provider.assertPassPurchasable();
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).statusCode).toBe(422);
      expect((e as ApiError).code).toBe('STATE_NOT_SUPPORTED');
      expect((e as ApiError).details).toMatchObject({ state_code: 'TN', paid_listing_pass_enabled: false });
    }
  });
});

describe('survey number input', () => {
  it('splits 483/2 into survey + hissa', () => {
    expect(splitSurvey('483/2')).toEqual({ survey: '483', hissa: '2' });
    expect(splitSurvey('483', '2')).toEqual({ survey: '483', hissa: '2' });
    expect(splitSurvey('484')).toEqual({ survey: '484', hissa: undefined });
    expect(splitSurvey(undefined)).toEqual({ survey: undefined, hissa: undefined });
  });
});

describe('RTC vs Dishaank area variance rule', () => {
  it('matches within 5%, warns up to 20%, blocks the pass above 20%', () => {
    expect(classifyAreaVariance(null)).toBe('PENDING');
    expect(classifyAreaVariance(0)).toBe('MATCHED');
    expect(classifyAreaVariance(5)).toBe('MATCHED');
    expect(classifyAreaVariance(5.01)).toBe('AREA_VARIANCE_NOTED');
    expect(classifyAreaVariance(20)).toBe('AREA_VARIANCE_NOTED');
    expect(classifyAreaVariance(20.01)).toBe('MISMATCH');
    expect(areaVarianceBlocksPass('AREA_VARIANCE_NOTED')).toBe(false);
    expect(areaVarianceBlocksPass('MISMATCH')).toBe(true);
  });
});
