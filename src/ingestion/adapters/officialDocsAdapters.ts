import type { Queryable } from '../../db.js';
import { latestAcceptedDocs } from '../../services/officialDocsService.js';
import type { GovtSourceAdapter, PlotContext } from '../types.js';
import { MOCK_GUIDANCE_VALUE_INR_PER_ACRE } from './mockGovtData.js';
import type { BhoomiResult, KaveriResult } from './mockAdapters.js';

/**
 * Path A: when a plot's records_source is OFFICIAL_SIGNED_PDF, BHOOMI and KAVERI results come from the
 * seller's signed PDFs instead of the portal adapter. The result has the same shape, so the same
 * PTCL rule engine, area-variance check and EC classification run on it.
 */
async function usesOfficialDocs(db: Queryable, plotId: string): Promise<boolean> {
  const { rows } = await db.query<{ records_source: string }>(`SELECT records_source FROM plot_verifications WHERE plot_id = $1`, [plotId]);
  return rows[0]?.records_source === 'OFFICIAL_SIGNED_PDF';
}

export class OfficialDocsBhoomiAdapter implements GovtSourceAdapter<BhoomiResult> {
  readonly source = 'BHOOMI' as const;
  constructor(private readonly db: Queryable, private readonly portal: GovtSourceAdapter) {}
  async fetch(ctx: PlotContext, signal: AbortSignal): Promise<BhoomiResult> {
    if (!(await usesOfficialDocs(this.db, ctx.plot_id))) return this.portal.fetch(ctx, signal) as Promise<BhoomiResult>;
    const { rtc, mr } = await latestAcceptedDocs(this.db, ctx.plot_id);
    if (!rtc) return this.portal.fetch(ctx, signal) as Promise<BhoomiResult>;
    return {
      village: ctx.village,
      survey_number: rtc.survey_number,
      hissa_number: rtc.hissa_number,
      extent_acre_gunta: rtc.extent_acre_gunta,
      survey_total_extent_acre_gunta: rtc.survey_total_extent_acre_gunta,
      land_class: rtc.land_class,
      land_class_kn: rtc.land_class === 'AGRICULTURAL' ? 'ಖುಷ್ಕಿ (ಕೃಷಿ)' : 'ಭೂ ಪರಿವರ್ತಿತ (ಕೃಷಿಯೇತರ)',
      khatedars: rtc.khatedars,
      mutation_numbers: mr?.mutations.map((m) => m.mr_no) ?? [],
      survey_hissa_entries: rtc.survey_hissa_entries,
      col9_rights_liabilities: rtc.col9_rights_liabilities,
      col11_other_details: rtc.col11_other_details,
      source: 'OFFICIAL_SIGNED_PDF',
      rtc_pdf_fallback_used: false,
    };
  }
}

export class OfficialDocsKaveriAdapter implements GovtSourceAdapter<KaveriResult> {
  readonly source = 'KAVERI' as const;
  constructor(private readonly db: Queryable, private readonly portal: GovtSourceAdapter) {}
  async fetch(ctx: PlotContext, signal: AbortSignal): Promise<KaveriResult> {
    if (!(await usesOfficialDocs(this.db, ctx.plot_id))) return this.portal.fetch(ctx, signal) as Promise<KaveriResult>;
    const { ec, ecYears } = await latestAcceptedDocs(this.db, ctx.plot_id);
    if (!ec) return this.portal.fetch(ctx, signal) as Promise<KaveriResult>;
    return {
      source: 'OFFICIAL_SIGNED_PDF',
      period_years: ecYears ?? 0,
      transactions: ec.transactions,
      // The EC does not carry the guidance value; it still comes from the Kaveri guidance-value lookup.
      guidance_value_inr_per_acre: MOCK_GUIDANCE_VALUE_INR_PER_ACRE,
    };
  }
}
