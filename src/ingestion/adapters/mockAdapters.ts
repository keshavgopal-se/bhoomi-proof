import type { Queryable } from '../../db.js';
import { devDynamicRtc } from '../../spatial/devDynamicParcel.js';
import { OfficialDocsBhoomiAdapter, OfficialDocsKaveriAdapter } from './officialDocsAdapters.js';
import type { OutageSwitch } from '../outage.js';
import { GovtSourceError, type GovtSourceAdapter, type PlotContext, type SourceName } from '../types.js';
import {
  findMockRtc,
  mockEcFor,
  MOCK_GUIDANCE_VALUE_INR_PER_ACRE,
  type MockEcTransaction,
  type MockRtc,
} from './mockGovtData.js';

/**
 * Mock govt-portal adapters for Milestone 1. Each one honours the Redis outage switch so a
 * Bhoomi 503 / timeout can be simulated across processes, and otherwise returns realistic
 * fixture data. Real API Setu / Dishaank / Kaveri / VEDAS clients will implement the same
 * GovtSourceAdapter interface.
 */
abstract class MockAdapter<T> implements GovtSourceAdapter<T> {
  abstract readonly source: SourceName;
  constructor(
    protected readonly outages: OutageSwitch,
    private readonly latencyMs = 0,
  ) {}

  async fetch(ctx: PlotContext, signal: AbortSignal): Promise<T> {
    const mode = await this.outages.get(this.source);
    if (mode === 'HTTP_503') {
      throw new GovtSourceError(this.source, 503, 'HTTP_503', `${this.source} portal returned 503 Service Unavailable`);
    }
    if (mode === 'HTTP_500') {
      throw new GovtSourceError(this.source, 500, 'HTTP_500', `${this.source} portal returned 500 Internal Server Error`);
    }
    if (mode === 'TIMEOUT') {
      // Hang until the worker's timeout aborts us.
      await new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(new GovtSourceError(this.source, null, 'TIMEOUT', 'timed out')), {
          once: true,
        });
      });
    }
    if (this.latencyMs > 0) await new Promise((r) => setTimeout(r, this.latencyMs));
    return this.respond(ctx);
  }

  protected abstract respond(ctx: PlotContext): Promise<T>;
}

export interface DishaankResult {
  source_version: string;
  survey_number: string;
  hissa_number: string | null;
  official_geom_geojson: string;
}

export class MockDishaankAdapter extends MockAdapter<DishaankResult> {
  readonly source = 'DISHAANK' as const;
  constructor(
    outages: OutageSwitch,
    private readonly db: Queryable,
    latencyMs = 0,
  ) {
    super(outages, latencyMs);
  }

  protected async respond(ctx: PlotContext): Promise<DishaankResult> {
    const { rows } = await this.db.query<{ geom: string; source_version: string; hissa_number: string | null }>(
      `SELECT ST_AsGeoJSON(geom) AS geom, source_version, hissa_number FROM cadastral_parcels
        WHERE village = $1 AND survey_number = $2 AND (hissa_number = $3 OR hissa_number IS NULL)
        ORDER BY (hissa_number IS NOT DISTINCT FROM $3) DESC LIMIT 1`,
      [ctx.village, ctx.survey_number, ctx.hissa_number],
    );
    const row = rows[0];
    if (!row) throw new GovtSourceError('DISHAANK', 404, 'HTTP_404', 'Survey not found on Dishaank');
    return {
      source_version: row.source_version,
      survey_number: ctx.survey_number,
      hissa_number: row.hissa_number,
      official_geom_geojson: row.geom,
    };
  }
}

export interface BhoomiResult extends MockRtc {
  source: 'MOCK_API_SETU_LANDRECORDSKAR' | 'MOCK_DEV_FIELD_TEST' | 'OFFICIAL_SIGNED_PDF';
  rtc_pdf_fallback_used: boolean;
}

export class MockBhoomiAdapter extends MockAdapter<BhoomiResult> {
  readonly source = 'BHOOMI' as const;
  constructor(
    outages: OutageSwitch,
    private readonly db: Queryable,
    latencyMs = 0,
  ) {
    super(outages, latencyMs);
  }
  protected async respond(ctx: PlotContext): Promise<BhoomiResult> {
    const dynamic = await devDynamicRtc(this.db, ctx.village, ctx.survey_number, ctx.hissa_number);
    if (dynamic) return { ...dynamic, source: 'MOCK_DEV_FIELD_TEST', rtc_pdf_fallback_used: false };
    const record = findMockRtc(ctx.village, ctx.survey_number, ctx.hissa_number);
    if (!record) throw new GovtSourceError('BHOOMI', 404, 'HTTP_404', 'RTC not found on Bhoomi');
    return { ...structuredClone(record), source: 'MOCK_API_SETU_LANDRECORDSKAR', rtc_pdf_fallback_used: false };
  }
}

export interface KaveriResult {
  source: 'MOCK_KAVERI_2' | 'OFFICIAL_SIGNED_PDF';
  period_years: number;
  transactions: MockEcTransaction[];
  guidance_value_inr_per_acre: number;
}

export class MockKaveriAdapter extends MockAdapter<KaveriResult> {
  readonly source = 'KAVERI' as const;
  protected async respond(ctx: PlotContext): Promise<KaveriResult> {
    return {
      source: 'MOCK_KAVERI_2',
      period_years: 15,
      transactions: mockEcFor(ctx.survey_number),
      guidance_value_inr_per_acre: MOCK_GUIDANCE_VALUE_INR_PER_ACRE,
    };
  }
}

export interface IsroResult {
  source: 'MOCK_ISRO_VEDAS';
  soil_moisture_index: number;
  groundwater_rating: 'HIGH' | 'MODERATE_HIGH' | 'MODERATE' | 'LOW';
  agro_climatic_zone: string;
  crop_suitability: string[];
  timeseries: { year: number; soil_moisture_index: number; depth_to_water_m: number }[];
}

/** Small deterministic hash so the same survey always gets the same mock analytics. */
function seeded(text: string): () => number {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

export class MockIsroVedasAdapter extends MockAdapter<IsroResult> {
  readonly source = 'ISRO_VEDAS' as const;
  protected async respond(ctx: PlotContext): Promise<IsroResult> {
    const rand = seeded(`${ctx.village}|${ctx.survey_number}|${ctx.hissa_number ?? ''}`);
    const soil = 40 + Math.floor(rand() * 46); // 40..85
    const depth = 8 + rand() * 30;
    const rating = depth < 15 ? 'HIGH' : depth < 22 ? 'MODERATE_HIGH' : depth < 30 ? 'MODERATE' : 'LOW';
    const timeseries = [];
    for (let year = 2019; year <= 2026; year++) {
      timeseries.push({
        year,
        soil_moisture_index: Math.max(0, Math.min(100, soil + Math.round((rand() - 0.5) * 16))),
        depth_to_water_m: Math.round((depth + (rand() - 0.5) * 4) * 10) / 10,
      });
    }
    return {
      source: 'MOCK_ISRO_VEDAS',
      soil_moisture_index: soil,
      groundwater_rating: rating,
      agro_climatic_zone: 'Southern Dry Zone (Zone 6)',
      crop_suitability: ['Ragi', 'Coconut', 'Sugarcane', 'Turmeric'],
      timeseries,
    };
  }
}

export function createMockAdapters(db: Queryable, outages: OutageSwitch, latencyMs = 0) {
  return {
    DISHAANK: new MockDishaankAdapter(outages, db, latencyMs),
    // Path A: a plot with accepted signed PDFs reads BHOOMI / KAVERI from them instead of the portal.
    BHOOMI: new OfficialDocsBhoomiAdapter(db, new MockBhoomiAdapter(outages, db, latencyMs)),
    KAVERI: new OfficialDocsKaveriAdapter(db, new MockKaveriAdapter(outages, latencyMs)),
    ISRO_VEDAS: new MockIsroVedasAdapter(outages, latencyMs),
  } satisfies Record<SourceName, GovtSourceAdapter>;
}

export type AdapterSet = Record<SourceName, GovtSourceAdapter>;
