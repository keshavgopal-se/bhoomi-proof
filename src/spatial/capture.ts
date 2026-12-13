import type { Queryable } from '../db.js';
import { ApiError } from '../errors.js';

export type CaptureMode = 'SINGLE_POINT' | 'PERIMETER_WALK';
export type LockStatus =
  | 'LOCKED_ALIGNED'
  | 'LOCKED_SINGLE_POINT'
  | 'PARTIAL_UNPHODIED_HISSA'
  | 'BLOCKED_ENCROACHMENT'
  | 'EDGE_AMBIGUOUS_PIN';

export const PASS_ELIGIBLE_LOCKS: LockStatus[] = ['LOCKED_ALIGNED', 'LOCKED_SINGLE_POINT', 'PARTIAL_UNPHODIED_HISSA'];

export interface CadastralParcel {
  parcel_id: number;
  state_code: string;
  district: string;
  district_kn: string | null;
  taluk: string;
  taluk_kn: string | null;
  hobli: string;
  hobli_kn: string | null;
  village: string;
  village_kn: string | null;
  survey_number: string;
  hissa_number: string | null;
  geom_geojson: string;
}

export interface CaptureGeometry {
  mode: CaptureMode;
  /** GeoJSON (EPSG:4326) of the pin Point or walked Polygon. */
  geojson: string;
}

export interface ValidationResult {
  lock_status: LockStatus;
  overlap_ratio: number;
  encroachment_sqm: number;
  area_variance_pct: number | null;
}

const PARCEL_COLUMNS = `parcel_id, state_code, district, district_kn, taluk, taluk_kn, hobli, hobli_kn,
  village, village_kn, survey_number, hissa_number, ST_AsGeoJSON(geom) AS geom_geojson`;

const CAPTURE_SQL = `ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)`;

export function surveyLabel(survey: string, hissa: string | null | undefined): string {
  return hissa ? `${survey}/${hissa}` : survey;
}

/** Reject self-intersecting / degenerate walks before they reach validate_plot_capture(). */
export async function assertValidCaptureGeometry(db: Queryable, capture: CaptureGeometry): Promise<void> {
  const { rows } = await db.query<{ valid: boolean; reason: string; area: number | null }>(
    `SELECT ST_IsValid(g) AS valid, ST_IsValidReason(g) AS reason,
            CASE WHEN GeometryType(g) = 'POLYGON' THEN ST_Area(ST_Transform(g, 32643)) END AS area
       FROM (SELECT ${CAPTURE_SQL} AS g) s`,
    [capture.geojson],
  );
  const row = rows[0]!;
  if (!row.valid) {
    throw new ApiError(422, 'INVALID_GEOMETRY', `Walked boundary is not a valid polygon: ${row.reason}`);
  }
  if (capture.mode === 'PERIMETER_WALK' && (row.area === null || row.area < 10)) {
    throw new ApiError(422, 'INVALID_GEOMETRY', 'Walked boundary encloses less than 10 m²');
  }
}

/** State Geo-Fence: which supported state's boundary contains the capture (point-on-surface). */
export async function resolveStateCode(db: Queryable, geojson: string): Promise<string | null> {
  const { rows } = await db.query<{ state_code: string }>(
    `SELECT state_code FROM state_boundaries
      WHERE ST_Contains(geom, ST_PointOnSurface(${CAPTURE_SQL}))
      LIMIT 1`,
    [geojson],
  );
  return rows[0]?.state_code ?? null;
}

export async function gpsAreaSqm(db: Queryable, geojson: string): Promise<number> {
  const { rows } = await db.query<{ area: number }>(
    `SELECT ST_Area(ST_Transform(${CAPTURE_SQL}, 32643)) AS area`,
    [geojson],
  );
  return rows[0]!.area;
}

/**
 * Find the official Dishaank parcel for a capture.
 *  - survey given: that survey (+ hissa) within 2 km of the capture. If the hissa has no 11E/Phodi
 *    polygon, fall back to the parent survey polygon (the un-phodied case).
 *  - SINGLE_POINT, no survey: the parcel containing the pin (smallest first, so a hissa polygon wins
 *    over its parent), else the nearest parcel within 5 m (which will come back EDGE_AMBIGUOUS_PIN).
 *  - PERIMETER_WALK, no survey: the parcel with the largest overlap with the walk.
 */
export async function resolveParcel(
  db: Queryable,
  capture: CaptureGeometry,
  surveyNo: string | undefined,
  hissaNo: string | undefined,
): Promise<CadastralParcel> {
  if (surveyNo) {
    const { rows } = await db.query<CadastralParcel>(
      `SELECT ${PARCEL_COLUMNS} FROM cadastral_parcels
        WHERE survey_number = $2
          AND (hissa_number IS NULL OR hissa_number = $3::text)
          AND ST_DWithin(geom::geography, ${CAPTURE_SQL}::geography, 2000)
        ORDER BY (hissa_number IS NOT DISTINCT FROM $3) DESC,
                 ST_Distance(geom::geography, ${CAPTURE_SQL}::geography) ASC
        LIMIT 1`,
      [capture.geojson, surveyNo, hissaNo ?? null],
    );
    if (rows[0]) return rows[0];

    if (!hissaNo) {
      const hissas = await db.query<{ hissa_number: string }>(
        `SELECT hissa_number FROM cadastral_parcels
          WHERE survey_number = $2 AND hissa_number IS NOT NULL
            AND ST_DWithin(geom::geography, ${CAPTURE_SQL}::geography, 2000)
          ORDER BY hissa_number`,
        [capture.geojson, surveyNo],
      );
      if (hissas.rows.length > 0) {
        throw new ApiError(422, 'HISSA_REQUIRED', `Survey ${surveyNo} is split into Hissa polygons; send hissa_no`, {
          available_hissa_numbers: hissas.rows.map((r) => r.hissa_number),
        });
      }
    }
    throw new ApiError(
      422,
      'PARCEL_NOT_FOUND',
      `Survey ${surveyLabel(surveyNo, hissaNo)} was not found in the cadastral layer near this location`,
    );
  }

  if (capture.mode === 'SINGLE_POINT') {
    const { rows } = await db.query<CadastralParcel>(
      `SELECT ${PARCEL_COLUMNS} FROM cadastral_parcels
        WHERE ST_DWithin(ST_Transform(geom, 32643), ST_Transform(${CAPTURE_SQL}, 32643), 5.0)
        ORDER BY ST_Contains(geom, ${CAPTURE_SQL}) DESC, ST_Area(geom) ASC,
                 ST_Distance(ST_Transform(geom, 32643), ST_Transform(${CAPTURE_SQL}, 32643)) ASC
        LIMIT 1`,
      [capture.geojson],
    );
    if (rows[0]) return rows[0];
  } else {
    const { rows } = await db.query<CadastralParcel>(
      `SELECT ${PARCEL_COLUMNS} FROM cadastral_parcels
        WHERE ST_Intersects(geom, ${CAPTURE_SQL})
        ORDER BY ST_Area(ST_Intersection(ST_Transform(geom, 32643), ST_Transform(${CAPTURE_SQL}, 32643))) DESC,
                 ST_Area(geom) ASC
        LIMIT 1`,
      [capture.geojson],
    );
    if (rows[0]) return rows[0];
  }
  throw new ApiError(422, 'PARCEL_NOT_FOUND', 'No Dishaank cadastral parcel found at this location');
}

export async function validateCapture(
  db: Queryable,
  capture: CaptureGeometry,
  parcel: CadastralParcel,
  rtcAreaSqm: number | null,
  isUnphodied: boolean,
): Promise<ValidationResult> {
  const walked = capture.mode === 'PERIMETER_WALK' ? capture.geojson : null;
  const pin = capture.mode === 'SINGLE_POINT' ? capture.geojson : null;
  const { rows } = await db.query<ValidationResult>(
    `SELECT * FROM validate_plot_capture(
        $1,
        ST_SetSRID(ST_GeomFromGeoJSON($2), 4326),
        CASE WHEN $3::text IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON($3), 4326) END,
        CASE WHEN $4::text IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON($4), 4326) END,
        $5::numeric, $6::boolean)`,
    [capture.mode, parcel.geom_geojson, walked, pin, rtcAreaSqm, isUnphodied],
  );
  return rows[0]!;
}

/**
 * Neighbour surveys the capture spills into or may flip to.
 *  - PERIMETER_WALK: parcels overlapping the part of the walk outside the 5m drift buffer (> 1 m²).
 *  - SINGLE_POINT: other parcels within 5m of the pin (GPS drift could flip to them).
 */
export async function overlappingSurveyNumbers(
  db: Queryable,
  capture: CaptureGeometry,
  parcel: CadastralParcel,
): Promise<string[]> {
  const sql =
    capture.mode === 'PERIMETER_WALK'
      ? `WITH spill AS (
           SELECT ST_Difference(ST_Transform(${CAPTURE_SQL}, 32643),
                                ST_Buffer(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($2), 4326), 32643), 5.0)) AS g)
         SELECT c.survey_number, c.hissa_number
           FROM cadastral_parcels c, spill
          WHERE c.parcel_id <> $3
            AND ST_Intersects(c.geom, ST_Transform(spill.g, 4326))
            AND ST_Area(ST_Intersection(ST_Transform(c.geom, 32643), spill.g)) > 1.0
          ORDER BY c.survey_number, c.hissa_number`
      : `SELECT c.survey_number, c.hissa_number
           FROM cadastral_parcels c
          WHERE c.parcel_id <> $3
            AND ST_DWithin(ST_Transform(c.geom, 32643), ST_Transform(${CAPTURE_SQL}, 32643), 5.0)
            AND $2::text IS NOT NULL
          ORDER BY c.survey_number, c.hissa_number`;
  const { rows } = await db.query<{ survey_number: string; hissa_number: string | null }>(sql, [
    capture.geojson,
    parcel.geom_geojson,
    parcel.parcel_id,
  ]);
  // A parent polygon that is also split into hissas would double count; keep unique labels.
  return [...new Set(rows.map((r) => surveyLabel(r.survey_number, r.hissa_number)))];
}
