import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { extractText } from 'unpdf';
import type * as pkijs from 'pkijs';
import type { AdKitStorage } from '../adkit/storage.js';
import type { Clock } from '../clock.js';
import type { AppConfig } from '../config.js';
import { withTx, type Db } from '../db.js';
import { ApiError } from '../errors.js';
import { maxAttemptsForWindow } from '../ingestion/backoff.js';
import { DEV_CA_FILE_NAME } from '../officialDocs/constants.js';
import {
  currentRtcYear,
  DocParseError,
  parseOfficialText,
  sameName,
  yearsBetween,
  type OfficialDocType,
  type ParsedDoc,
  type ParsedEc,
  type ParsedMutationRegister,
  type ParsedRtc,
} from '../officialDocs/parse.js';
import { parsePemBundle, verifyPdfSignature } from '../officialDocs/pdfSignature.js';
import type { Actor, PlotService } from './plotService.js';

/** Upload field -> accepted document types. "ec" takes Form 15 (with entries) or Form 16 (nil). */
export const UPLOAD_FIELDS: Record<string, OfficialDocType[]> = {
  rtc: ['RTC'],
  mutation_register: ['MUTATION_REGISTER'],
  ec: ['EC_FORM15', 'EC_FORM16'],
};
export const MAX_DOC_BYTES = 10 * 1024 * 1024;
export const MIN_HISTORY_YEARS = 15;
export const EC_30_YEARS = 30;
/** An EC must run to within this many days of the upload. */
export const EC_MAX_AGE_DAYS = 90;

export interface UploadedFile {
  field: string;
  filename: string;
  data: Buffer;
}

export interface DocResult {
  field: string;
  filename: string;
  doc_id: string;
  doc_type: OfficialDocType | null;
  status: 'ACCEPTED' | 'REJECTED';
  reject_code: string | null;
  reject_detail: string | null;
  signer_name: string | null;
  signed_at: Date | null;
  years_covered: number | null;
  badge: string | null;
}

const REJECT_MESSAGES: Record<string, string> = {
  NOT_A_PDF: 'This is not a PDF file.',
  FILE_TOO_LARGE: 'The file is larger than 10 MB.',
  NO_SIGNATURE: 'This PDF has no digital signature. Download the original signed PDF from Bhoomi / Kaveri; scans and "Print to PDF" copies are not accepted.',
  SIGNATURE_MALFORMED: 'The digital signature could not be read.',
  SIGNATURE_INVALID: 'The digital signature does not match: the file was changed after signing.',
  MODIFIED_AFTER_SIGNING: 'Content was added to the file after it was signed.',
  UNTRUSTED_SIGNER: 'The signer is not a recognised Government of Karnataka signing authority.',
  CERT_NOT_VALID_AT_SIGNING: "The signer's certificate was not valid when the file was signed.",
  UNREADABLE: 'We could not read the document text.',
  WRONG_DOCUMENT_TYPE: 'This is not the document asked for in this slot.',
  LOCATION_MISMATCH: 'District, taluk, village or survey number does not match the plot locked on the Dishaank map.',
  RTC_NOT_CURRENT_YEAR: 'Upload the RTC for the current year.',
  HISTORY_TOO_SHORT: 'The document must cover at least 15 years.',
  EC_OUT_OF_DATE: 'The EC period must run to within the last 90 days.',
};

export class OfficialDocsService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: AppConfig,
    private readonly plots: PlotService,
    private readonly storage: AdKitStorage,
  ) {}

  /** CCA-licensed CA bundle from config, plus the local DEV CA when allowed (never in production). */
  async trustedCas(): Promise<pkijs.Certificate[]> {
    const certs: pkijs.Certificate[] = [];
    if (this.config.officialDocTrustedCaPem) certs.push(...parsePemBundle(this.config.officialDocTrustedCaPem));
    if (this.config.officialDocTrustDevCa) {
      try {
        certs.push(...parsePemBundle(await readFile(path.join(this.config.devKeyDir, DEV_CA_FILE_NAME), 'utf8')));
      } catch {
        // no dev CA generated yet
      }
    }
    return certs;
  }

  private crossCheck(plot: any, doc: ParsedDoc): string | null {
    const wrong: string[] = [];
    if (!sameName(doc.district, plot.district) && !sameName(doc.district, plot.district_kn)) wrong.push(`district ${doc.district}`);
    if (!sameName(doc.taluk, plot.taluk) && !sameName(doc.taluk, plot.taluk_kn)) wrong.push(`taluk ${doc.taluk}`);
    if (!sameName(doc.village, plot.village) && !sameName(doc.village, plot.village_kn)) wrong.push(`village ${doc.village}`);
    if (doc.survey_number.trim() !== String(plot.survey_number)) wrong.push(`survey ${doc.survey_number}`);
    if ((doc.hissa_number ?? null) !== (plot.hissa_number ?? null) && plot.hissa_number && doc.hissa_number) {
      wrong.push(`hissa ${doc.hissa_number}`);
    }
    return wrong.length ? `Document says ${wrong.join(', ')}` : null;
  }

  private rules(doc: ParsedDoc, now: Date): { code: string; detail: string } | null {
    if (doc.doc_type === 'RTC') {
      const year = currentRtcYear(now);
      if (doc.year !== year) return { code: 'RTC_NOT_CURRENT_YEAR', detail: `RTC year ${doc.year}, need ${year}` };
      return null;
    }
    const d = doc as ParsedEc | ParsedMutationRegister;
    const years = yearsBetween(d.period_from, d.period_to);
    if (years < MIN_HISTORY_YEARS) return { code: 'HISTORY_TOO_SHORT', detail: `Covers ${years} years` };
    if (doc.doc_type !== 'MUTATION_REGISTER') {
      const ageDays = (now.getTime() - Date.parse(d.period_to)) / 86400000;
      if (ageDays > EC_MAX_AGE_DAYS) return { code: 'EC_OUT_OF_DATE', detail: `EC ends ${d.period_to}` };
    }
    return null;
  }

  /** POST /api/v1/plots/{plot_id}/upload-official-docs */
  async upload(actor: Actor, plotId: string, files: UploadedFile[]) {
    const plot = await this.plots.loadOwnedPlot(actor, plotId);
    if (plot.state_code !== 'KA') throw new ApiError(422, 'STATE_NOT_SUPPORTED', 'Official records are only checked for Karnataka');
    if (files.length === 0) throw new ApiError(400, 'NO_FILES', 'Attach at least one PDF: rtc, mutation_register or ec');
    const now = this.clock.now();
    const trusted = await this.trustedCas();
    const results: DocResult[] = [];

    for (const f of files) {
      const allowed = UPLOAD_FIELDS[f.field];
      if (!allowed) throw new ApiError(400, 'UNKNOWN_FIELD', `Unknown file field "${f.field}"`, { fields: Object.keys(UPLOAD_FIELDS) });
      const sha = createHash('sha256').update(f.data).digest('hex');
      let reject: { code: string; detail?: string } | null = null;
      let parsed: ParsedDoc | null = null;
      let sig: Awaited<ReturnType<typeof verifyPdfSignature>> | null = null;

      if (f.data.length > MAX_DOC_BYTES) reject = { code: 'FILE_TOO_LARGE' };
      if (!reject) {
        sig = await verifyPdfSignature(f.data, trusted);
        if (!sig.ok) reject = { code: sig.failure!, detail: sig.detail };
      }
      if (!reject) {
        try {
          const { text } = await extractText(new Uint8Array(f.data), { mergePages: true });
          parsed = parseOfficialText(Array.isArray(text) ? text.join('\n') : text);
        } catch (e) {
          reject = { code: 'UNREADABLE', detail: e instanceof DocParseError ? e.message : undefined };
        }
      }
      if (!reject && parsed && !allowed.includes(parsed.doc_type)) {
        reject = { code: 'WRONG_DOCUMENT_TYPE', detail: `Got ${parsed.doc_type} in the ${f.field} slot` };
      }
      if (!reject && parsed) {
        const mismatch = this.crossCheck(plot, parsed);
        if (mismatch) reject = { code: 'LOCATION_MISMATCH', detail: mismatch };
      }
      if (!reject && parsed) reject = this.rules(parsed, now);

      const years = parsed && 'period_from' in parsed ? yearsBetween(parsed.period_from, parsed.period_to) : null;
      const status = reject ? 'REJECTED' : 'ACCEPTED';
      const { rows } = await this.db.query<{ doc_id: string }>(
        `INSERT INTO official_documents (plot_id, uploaded_by, doc_type, status, reject_code, reject_detail, file_sha256, byte_size,
                                         signer_name, signer_issuer, signed_at, period_from, period_to, years_covered, extracted_json, uploaded_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16) RETURNING doc_id`,
        [
          plotId, actor.userId, parsed?.doc_type ?? allowed[0], status, reject?.code ?? null,
          reject ? [REJECT_MESSAGES[reject.code] ?? reject.code, reject.detail].filter(Boolean).join(' ') : null,
          sha, f.data.length, sig?.signer_name ?? null, sig?.signer_issuer ?? null, sig?.signed_at ?? null,
          parsed && 'period_from' in parsed ? parsed.period_from : null,
          parsed && 'period_to' in parsed ? parsed.period_to : null,
          years, parsed ? JSON.stringify(parsed) : null, now,
        ],
      );
      const docId = rows[0]!.doc_id;
      if (status === 'ACCEPTED') {
        const key = `official-docs/${plotId}/${docId}.pdf`;
        await this.storage.put(key, f.data, 'application/pdf');
        await this.db.query(`UPDATE official_documents SET storage_key = $2 WHERE doc_id = $1`, [docId, key]);
      }
      results.push({
        field: f.field,
        filename: f.filename,
        doc_id: docId,
        doc_type: parsed?.doc_type ?? null,
        status,
        reject_code: reject?.code ?? null,
        reject_detail: reject ? [REJECT_MESSAGES[reject.code] ?? reject.code, reject.detail].filter(Boolean).join(' ') : null,
        signer_name: sig?.signer_name ?? null,
        signed_at: sig?.signed_at ?? null,
        years_covered: years,
        badge: parsed?.doc_type?.startsWith('EC') && years !== null && years >= EC_30_YEARS ? '30_YR_EC' : null,
      });
    }

    const summary = await this.summary(plotId);
    // All three in hand (or a newer one replaced an older one): re-run the record checks with them.
    const requeued = summary.complete && results.some((r) => r.status === 'ACCEPTED');
    if (requeued) await this.switchToOfficialDocs(plotId, summary.ec_years_covered);
    return { plot_id: plotId, documents: results, ...summary, records_requeued: requeued };
  }

  /** Latest accepted document of each kind, and whether Path A is complete (RTC + MR + EC). */
  async summary(plotId: string) {
    const { rows } = await this.db.query<{ doc_type: OfficialDocType; doc_id: string; years_covered: number | null; uploaded_at: Date; signer_name: string; period_from: string | null; period_to: string | null }>(
      `SELECT DISTINCT ON (CASE WHEN doc_type LIKE 'EC_%' THEN 'EC' ELSE doc_type END)
              doc_type, doc_id, years_covered::float AS years_covered, uploaded_at, signer_name,
              to_char(period_from, 'YYYY-MM-DD') AS period_from, to_char(period_to, 'YYYY-MM-DD') AS period_to
         FROM official_documents WHERE plot_id = $1 AND status = 'ACCEPTED'
        ORDER BY CASE WHEN doc_type LIKE 'EC_%' THEN 'EC' ELSE doc_type END, uploaded_at DESC`,
      [plotId],
    );
    const by = (t: string) => rows.find((r) => (t === 'EC' ? r.doc_type.startsWith('EC') : r.doc_type === t)) ?? null;
    const ec = by('EC');
    const missing = ['RTC', 'MUTATION_REGISTER', 'EC'].filter((t) => !by(t));
    return {
      accepted: { rtc: by('RTC'), mutation_register: by('MUTATION_REGISTER'), ec },
      missing,
      complete: missing.length === 0,
      ec_years_covered: ec?.years_covered ?? null,
      ec_30_year_badge: (ec?.years_covered ?? 0) >= EC_30_YEARS,
    };
  }

  async list(actor: Actor, plotId: string) {
    await this.plots.loadOwnedPlot(actor, plotId);
    const { rows } = await this.db.query(
      `SELECT doc_id, doc_type, status, reject_code, reject_detail, signer_name, signed_at, years_covered::float AS years_covered, uploaded_at
         FROM official_documents WHERE plot_id = $1 ORDER BY uploaded_at DESC`,
      [plotId],
    );
    return { plot_id: plotId, documents: rows, ...(await this.summary(plotId)) };
  }

  /** Switch the plot to OFFICIAL_SIGNED_PDF and re-run BHOOMI + KAVERI (same PTCL / area / EC rules). */
  private async switchToOfficialDocs(plotId: string, ecYears: number | null) {
    const now = this.clock.now();
    const maxAttempts = maxAttemptsForWindow(this.config.retryBackoffSeconds, this.config.retryWindowHours);
    await withTx(this.db, async (c) => {
      const p = (await c.query<{ snapshot_version: number }>(`SELECT snapshot_version FROM plot_verifications WHERE plot_id = $1 FOR UPDATE`, [plotId])).rows[0]!;
      await c.query(
        `UPDATE ingestion_jobs SET status = 'FAILED_FINAL', last_error_code = 'SUPERSEDED_BY_OFFICIAL_DOCS', updated_at = $2
          WHERE plot_id = $1 AND source_name IN ('BHOOMI', 'KAVERI') AND status IN ('PENDING', 'RUNNING')`,
        [plotId, now],
      );
      await c.query(
        `UPDATE plot_verifications
            SET records_source = 'OFFICIAL_SIGNED_PDF', ec_years_covered = $2, bhoomi_status = 'QUEUED', kaveri_status = 'QUEUED',
                overall_sync_status = 'IN_PROGRESS', updated_at = $3
          WHERE plot_id = $1`,
        [plotId, ecYears, now],
      );
      for (const source of ['BHOOMI', 'KAVERI']) {
        await c.query(
          `INSERT INTO ingestion_jobs (plot_id, source_name, snapshot_version, max_attempts, next_retry_at, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $5, $5)`,
          [plotId, source, p.snapshot_version, maxAttempts, now],
        );
      }
    });
  }
}

/** The worker's view of a plot's accepted documents, used by the official-docs adapters. */
export async function latestAcceptedDocs(db: Db | { query: Db['query'] }, plotId: string) {
  const { rows } = await db.query<{ doc_type: OfficialDocType; extracted_json: ParsedDoc; years_covered: number | null }>(
    `SELECT DISTINCT ON (CASE WHEN doc_type LIKE 'EC_%' THEN 'EC' ELSE doc_type END)
            doc_type, extracted_json, years_covered::float AS years_covered
       FROM official_documents WHERE plot_id = $1 AND status = 'ACCEPTED'
      ORDER BY CASE WHEN doc_type LIKE 'EC_%' THEN 'EC' ELSE doc_type END, uploaded_at DESC`,
    [plotId],
  );
  return {
    rtc: rows.find((r) => r.doc_type === 'RTC')?.extracted_json as ParsedRtc | undefined,
    mr: rows.find((r) => r.doc_type === 'MUTATION_REGISTER')?.extracted_json as ParsedMutationRegister | undefined,
    ec: rows.find((r) => r.doc_type.startsWith('EC'))?.extracted_json as ParsedEc | undefined,
    ecYears: rows.find((r) => r.doc_type.startsWith('EC'))?.years_covered ?? null,
  };
}
