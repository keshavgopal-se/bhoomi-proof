import type { DbClient } from '../db.js';
import { guntasToSqm, parseAcreGuntas, round } from '../domain/area.js';
import { parsePtclColumns } from '../domain/ptcl.js';
import { snapshotHash } from '../domain/snapshot.js';
import { classifyAreaVariance } from '../domain/areaVariance.js';
import { auditKgis } from '../spatial/kgis.js';
import type { BhoomiResult, DishaankResult, IsroResult, KaveriResult } from './adapters/mockAdapters.js';
import type { SourceName } from './types.js';


/** Re-run validate_plot_capture() on the stored geometries + latest RTC facts. */
export async function revalidateLock(client: DbClient, plotId: string): Promise<void> {
  await client.query(
    `UPDATE plot_verifications p
        SET boundary_lock_status = v.lock_status,
            boundary_overlap_ratio = v.overlap_ratio,
            encroachment_sqm = v.encroachment_sqm,
            area_variance_pct = v.area_variance_pct,
            updated_at = NOW()
       FROM plot_verifications src,
            LATERAL validate_plot_capture(src.capture_mode, src.official_cadastral_geom, src.walked_gps_geom,
                                          src.pin_point_geom, src.rtc_area_sqm, src.is_unphodied_hissa) v
      WHERE p.plot_id = $1 AND src.plot_id = p.plot_id`,
    [plotId],
  );
}

async function applyDishaank(client: DbClient, plotId: string, r: DishaankResult): Promise<void> {
  const changed = await client.query<{ changed: boolean }>(
    `SELECT NOT ST_Equals(official_cadastral_geom, ST_SetSRID(ST_GeomFromGeoJSON($2), 4326)) AS changed
       FROM plot_verifications WHERE plot_id = $1`,
    [plotId, r.official_geom_geojson],
  );
  if (changed.rows[0]?.changed) {
    await client.query(
      `UPDATE plot_verifications SET official_cadastral_geom = ST_SetSRID(ST_GeomFromGeoJSON($2), 4326) WHERE plot_id = $1`,
      [plotId, r.official_geom_geojson],
    );
    await revalidateLock(client, plotId);
  }
  const audit = await auditKgis(client, r.official_geom_geojson);
  await client.query(
    `UPDATE plot_verifications
        SET road_access_flag = $2, distance_to_road_m = $3, eco_buffer_flag = $4,
            kgis_audit = $5::jsonb, updated_at = NOW()
      WHERE plot_id = $1`,
    [plotId, audit.road_access_flag, audit.distance_to_road_m, audit.eco_buffer_flag,
     JSON.stringify({ ...audit, dishaank_source_version: r.source_version })],
  );
}

async function applyBhoomi(client: DbClient, plotId: string, r: BhoomiResult): Promise<void> {
  const plot = (
    await client.query<{ village: string; survey_number: string; hissa_number: string | null }>(
      `SELECT village, survey_number, hissa_number FROM plot_verifications WHERE plot_id = $1`,
      [plotId],
    )
  ).rows[0]!;

  // Is there an 11E / Phodi sub-polygon for what the seller claimed?
  const phodi = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
        SELECT 1 FROM cadastral_parcels
         WHERE village = $1 AND survey_number = $2
           AND hissa_number IS NOT NULL
           AND ($3::text IS NULL OR hissa_number = $3)) AS exists`,
    [plot.village, plot.survey_number, plot.hissa_number],
  );
  const phodiPolygonExists = phodi.rows[0]!.exists;
  // Un-phodied: RTC records several hissa / joint holdings on the survey, Dishaank has only the parent.
  const isUnphodied = r.survey_hissa_entries.length > 1 && !phodiPolygonExists;
  const lockedToParent = !phodiPolygonExists;
  const rtcExtent = lockedToParent ? r.survey_total_extent_acre_gunta : r.extent_acre_gunta;
  const rtcAreaSqm = round(guntasToSqm(parseAcreGuntas(rtcExtent)), 2);
  const sellerGuntas = round(parseAcreGuntas(r.extent_acre_gunta), 2);
  const ptcl = parsePtclColumns(r.col9_rights_liabilities, r.col11_other_details);

  await client.query(
    `UPDATE plot_verifications
        SET rtc_area_sqm = $2, is_unphodied_hissa = $3, area_guntas = $4,
            land_classification = $5, ptcl_grant_flag = $6, raw_bhoomi_snapshot = $7::jsonb,
            updated_at = NOW()
      WHERE plot_id = $1`,
    [
      plotId, rtcAreaSqm, isUnphodied, sellerGuntas, r.land_class, ptcl.flag,
      JSON.stringify({
        rtc: r,
        ptcl,
        unphodied_check: { survey_hissa_entries: r.survey_hissa_entries, phodi_polygon_exists: phodiPolygonExists },
        compared_extent_acre_gunta: rtcExtent,
      }),
    ],
  );
  await revalidateLock(client, plotId);
  const variance = await client.query<{ area_variance_pct: number | null }>(
    `SELECT area_variance_pct FROM plot_verifications WHERE plot_id = $1`,
    [plotId],
  );
  await client.query(`UPDATE plot_verifications SET rtc_match_flag = $2 WHERE plot_id = $1`, [
    plotId,
    classifyAreaVariance(variance.rows[0]?.area_variance_pct),
  ]);
}

async function applyKaveri(client: DbClient, plotId: string, r: KaveriResult): Promise<void> {
  const encumbered = r.transactions.some((t) => t.status === 'ACTIVE');
  await client.query(
    `UPDATE plot_verifications SET raw_kaveri_ec_summary = $2::jsonb, ec_status = $3, updated_at = NOW() WHERE plot_id = $1`,
    [plotId, JSON.stringify(r), encumbered ? 'ENCUMBRANCE_NOTED' : 'CLEAR_HISTORY'],
  );
}

async function applyIsro(client: DbClient, plotId: string, r: IsroResult): Promise<void> {
  await client.query(
    `UPDATE plot_verifications
        SET isro_vedas_timeseries = $2::jsonb, soil_moisture_score = $3, groundwater_rating = $4, updated_at = NOW()
      WHERE plot_id = $1`,
    [plotId, JSON.stringify(r), r.soil_moisture_index, r.groundwater_rating],
  );
}

export async function applySourceResult(client: DbClient, plotId: string, source: SourceName, result: unknown): Promise<void> {
  switch (source) {
    case 'DISHAANK':
      return applyDishaank(client, plotId, result as DishaankResult);
    case 'BHOOMI':
      return applyBhoomi(client, plotId, result as BhoomiResult);
    case 'KAVERI':
      return applyKaveri(client, plotId, result as KaveriResult);
    case 'ISRO_VEDAS':
      return applyIsro(client, plotId, result as IsroResult);
  }
}

/** Recompute overall_sync_status from the four per-source statuses. */
export async function recomputeOverall(client: DbClient, plotId: string): Promise<string> {
  const { rows } = await client.query<{ overall_sync_status: string }>(
    `UPDATE plot_verifications
        SET overall_sync_status = CASE
              WHEN dishaank_status = 'VERIFIED' AND bhoomi_status = 'VERIFIED'
                   AND kaveri_status = 'VERIFIED' AND isro_status = 'VERIFIED' THEN 'COMPLETE'
              WHEN 'NOT_FOUND' IN (dishaank_status, bhoomi_status, kaveri_status, isro_status)
                   OR 'FAILED' IN (dishaank_status, bhoomi_status, kaveri_status, isro_status) THEN 'FAILED'
              WHEN 'QUEUED_SERVER_BUSY' IN (dishaank_status, bhoomi_status, kaveri_status, isro_status) THEN 'PARTIAL_RETRYING'
              ELSE 'IN_PROGRESS' END,
            updated_at = NOW()
      WHERE plot_id = $1
      RETURNING overall_sync_status`,
    [plotId],
  );
  return rows[0]!.overall_sync_status;
}

interface PlotRow {
  plot_id: string;
  capture_mode: string;
  state_code: string;
  district: string; district_kn: string | null;
  taluk: string; taluk_kn: string | null;
  hobli: string; hobli_kn: string | null;
  village: string; village_kn: string | null;
  survey_number: string; hissa_number: string | null;
  boundary_lock_status: string;
  boundary_overlap_ratio: number | null;
  encroachment_sqm: number | null;
  overlapping_survey_numbers: string[] | null;
  area_guntas: number | null;
  area_variance_pct: number | null;
  rtc_match_flag: string | null;
  land_classification: string | null;
  ptcl_grant_flag: string | null;
  road_access_flag: string | null;
  distance_to_road_m: number | null;
  eco_buffer_flag: string | null;
  ec_status: string | null;
  groundwater_rating: string | null;
  soil_moisture_score: number | null;
  owner_kyc_verified: boolean;
  raw_bhoomi_snapshot: unknown;
  raw_kaveri_ec_summary: unknown;
  isro_vedas_timeseries: unknown;
  kgis_audit: unknown;
  snapshot_version: number;
  official_geom: string | null;
  walked_geom: string | null;
  pin_geom: string | null;
}

/** Public-safe summary: status pills only, no owner names, survey numbers or coordinates (blueprint 9.2). */
export function buildPublicSummary(p: PlotRow, verifiedAt: Date) {
  return {
    brand: 'BhoomiProof',
    capture_mode: p.capture_mode,
    location: {
      state_code: p.state_code,
      district: p.district, district_kn: p.district_kn,
      taluk: p.taluk, taluk_kn: p.taluk_kn,
      hobli: p.hobli, hobli_kn: p.hobli_kn,
      village: p.village, village_kn: p.village_kn,
    },
    boundary_lock_status: p.boundary_lock_status,
    flags: {
      rtc_match_flag: p.rtc_match_flag,
      land_classification: p.land_classification,
      ptcl_grant_flag: p.ptcl_grant_flag,
      road_access_flag: p.road_access_flag,
      eco_buffer_flag: p.eco_buffer_flag,
      ec_status: p.ec_status,
      owner_kyc_verified: p.owner_kyc_verified,
      groundwater_rating: p.groundwater_rating,
      soil_moisture_score: p.soil_moisture_score,
    },
    snapshot_version: p.snapshot_version,
    verified_at: verifiedAt.toISOString(),
  };
}

export function buildGatedPayload(p: PlotRow) {
  return {
    survey_number: p.survey_number,
    hissa_number: p.hissa_number,
    boundary: {
      overlap_ratio: p.boundary_overlap_ratio,
      encroachment_sqm: p.encroachment_sqm,
      overlapping_survey_numbers: p.overlapping_survey_numbers ?? [],
      area_variance_pct: p.area_variance_pct,
      area_guntas: p.area_guntas,
      official_geom: p.official_geom ? JSON.parse(p.official_geom) : null,
      walked_geom: p.walked_geom ? JSON.parse(p.walked_geom) : null,
      pin_point: p.pin_geom ? JSON.parse(p.pin_geom) : null,
    },
    road: { distance_to_road_m: p.distance_to_road_m },
    kgis_audit: p.kgis_audit,
    bhoomi: p.raw_bhoomi_snapshot,
    kaveri: p.raw_kaveri_ec_summary,
    isro_vedas: p.isro_vedas_timeseries,
  };
}

/** Seal a COMPLETE plot: hash the snapshot, stamp verified_at and append to plot_snapshot_history. */
export async function finalizeSnapshot(client: DbClient, plotId: string, now: Date): Promise<{ version: number; sha256: string }> {
  const { rows } = await client.query<PlotRow>(
    `SELECT *, ST_AsGeoJSON(official_cadastral_geom) AS official_geom, ST_AsGeoJSON(walked_gps_geom) AS walked_geom,
            ST_AsGeoJSON(pin_point_geom) AS pin_geom
       FROM plot_verifications WHERE plot_id = $1`,
    [plotId],
  );
  const plot = rows[0]!;
  const publicSummary = buildPublicSummary(plot, now);
  const gatedPayload = buildGatedPayload(plot);
  const sha = snapshotHash({ plotId, version: plot.snapshot_version, verifiedAt: now, publicSummary, gatedPayload });

  await client.query(
    `UPDATE plot_verifications SET snapshot_sha256 = $2, verified_at = $3, updated_at = NOW() WHERE plot_id = $1`,
    [plotId, sha, now],
  );
  await client.query(
    `INSERT INTO plot_snapshot_history (plot_id, snapshot_version, snapshot_sha256, public_summary_json, gated_payload_json, captured_at)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)
     ON CONFLICT (plot_id, snapshot_version) DO NOTHING`,
    [plotId, plot.snapshot_version, sha, JSON.stringify(publicSummary), JSON.stringify(gatedPayload), now],
  );
  return { version: plot.snapshot_version, sha256: sha };
}
