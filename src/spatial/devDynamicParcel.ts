import type { Queryable } from '../db.js';
import { sqmToGuntas } from '../domain/area.js';
import type { MockRtc } from '../ingestion/adapters/mockGovtData.js';
import type { CaptureGeometry } from './capture.js';

/**
 * DEV_DYNAMIC_PLOT_FALLBACK (dev field testing only, refused in production by config).
 *
 * When a live GPS capture in Karnataka hits no seeded mock Dishaank parcel, wrap a mock cadastral
 * polygon around it so the whole flow (lock, Bhoomi/Kaveri/ISRO mocks, preview, pass) can be tried
 * on any real plot. The polygons go into separate "<place> Field Test" villages flagged
 * is_dev_dynamic, so the seeded Kollegal test polygons stay exactly as they are.
 *
 *  - Perimeter Walk: the walk itself plus a 1.5 m margin -> LOCKED_ALIGNED.
 *  - Single-Point Pin: a 60 m x 60 m square centred on the pin (30 m to every edge) -> LOCKED_SINGLE_POINT.
 */
interface Anchor {
  lat: number;
  lng: number;
  district: string; district_kn: string;
  taluk: string; taluk_kn: string;
  hobli: string; hobli_kn: string;
  village: string; village_kn: string;
}

export const DEV_ANCHORS: Anchor[] = [
  {
    lat: 12.9716, lng: 77.5946,
    district: 'Bengaluru Urban', district_kn: 'ಬೆಂಗಳೂರು ನಗರ',
    taluk: 'Bengaluru North', taluk_kn: 'ಬೆಂಗಳೂರು ಉತ್ತರ',
    hobli: 'Kasaba', hobli_kn: 'ಕಸಬಾ',
    village: 'Bengaluru Field Test', village_kn: 'ಬೆಂಗಳೂರು ಪರೀಕ್ಷಾ ಗ್ರಾಮ',
  },
  {
    lat: 12.1540, lng: 77.1050,
    district: 'Chamarajanagar', district_kn: 'ಚಾಮರಾಜನಗರ',
    taluk: 'Kollegal', taluk_kn: 'ಕೊಳ್ಳೇಗಾಲ',
    hobli: 'Kasaba', hobli_kn: 'ಕಸಬಾ',
    village: 'Kollegal Field Test', village_kn: 'ಕೊಳ್ಳೇಗಾಲ ಪರೀಕ್ಷಾ ಗ್ರಾಮ',
  },
];

const FALLBACK_ANCHOR: Omit<Anchor, 'lat' | 'lng'> = {
  district: 'Karnataka Field Test', district_kn: 'ಕರ್ನಾಟಕ ಪರೀಕ್ಷೆ',
  taluk: 'Field Test', taluk_kn: 'ಪರೀಕ್ಷೆ',
  hobli: 'Field Test', hobli_kn: 'ಪರೀಕ್ಷೆ',
  village: 'Karnataka Field Test', village_kn: 'ಕರ್ನಾಟಕ ಪರೀಕ್ಷಾ ಗ್ರಾಮ',
};

const DEV_VILLAGES = new Set([...DEV_ANCHORS.map((a) => a.village), FALLBACK_ANCHOR.village]);
export const isDevFieldTestVillage = (village: string) => DEV_VILLAGES.has(village);

function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const dLat = r(b.lat - a.lat);
  const dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

/** The Field Test village for a location: Bengaluru or Kollegal within 60 km, else a generic one. */
export function anchorFor(point: { lat: number; lng: number }): Omit<Anchor, 'lat' | 'lng'> {
  const near = DEV_ANCHORS.map((a) => ({ a, km: haversineKm(a, point) })).sort((x, y) => x.km - y.km)[0]!;
  return near.km <= 60 ? near.a : FALLBACK_ANCHOR;
}

/**
 * Insert the dynamic parcel and return its id. Survey number: the one the seller typed (so their
 * real survey number shows up), else the next free 9xx number in that Field Test village.
 */
export async function createDevDynamicParcel(
  db: Queryable,
  capture: CaptureGeometry,
  ownerUserId: string,
  survey?: string,
  hissa?: string,
): Promise<void> {
  const centre = (
    await db.query<{ lat: number; lng: number }>(
      `SELECT ST_Y(c) AS lat, ST_X(c) AS lng FROM (SELECT ST_PointOnSurface(ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)) AS c) s`,
      [capture.geojson],
    )
  ).rows[0]!;
  const a = anchorFor(centre);
  let surveyNo = survey;
  let hissaNo = hissa ?? null;
  if (surveyNo) {
    const taken = await db.query(
      `SELECT 1 FROM cadastral_parcels WHERE village = $1 AND survey_number = $2 AND hissa_number IS NOT DISTINCT FROM $3`,
      [a.village, surveyNo, hissaNo],
    );
    // Same number typed for a different spot: keep it unique by moving to a fresh hissa.
    if (taken.rowCount) hissaNo = `${hissaNo ?? 'T'}${Date.now() % 1000}`;
  } else {
    const next = await db.query<{ n: number }>(
      `SELECT COALESCE(MAX(survey_number::int), 900) + 1 AS n FROM cadastral_parcels
        WHERE village = $1 AND survey_number ~ '^9[0-9]{2,3}$'`,
      [a.village],
    );
    surveyNo = String(next.rows[0]!.n);
  }
  const shape =
    capture.mode === 'PERIMETER_WALK'
      ? `ST_Transform(ST_Buffer(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($1), 4326), 32643), 1.5, 'join=mitre'), 4326)`
      : `ST_Transform(ST_Expand(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($1), 4326), 32643), 30), 4326)`;
  await db.query(
    `INSERT INTO cadastral_parcels (state_code, district, district_kn, taluk, taluk_kn, hobli, hobli_kn, village, village_kn,
                                    survey_number, hissa_number, geom, source_version, is_dev_dynamic, dev_owner_user_id)
     VALUES ('KA', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, ${shape}, 'DEV-DYNAMIC', TRUE, $12)`,
    [capture.geojson, a.district, a.district_kn, a.taluk, a.taluk_kn, a.hobli, a.hobli_kn, a.village, a.village_kn,
     surveyNo, hissaNo, ownerUserId],
  );
}

/** Mock RTC for a dynamic parcel: extent equals the polygon's area, owner is the seller who captured it. */
export async function devDynamicRtc(db: Queryable, village: string, survey: string, hissa: string | null): Promise<MockRtc | undefined> {
  if (!isDevFieldTestVillage(village)) return undefined;
  const { rows } = await db.query<{ area: number; full_name: string | null }>(
    `SELECT ST_Area(ST_Transform(c.geom, 32643)) AS area, u.full_name
       FROM cadastral_parcels c LEFT JOIN users u ON u.user_id = c.dev_owner_user_id
      WHERE c.is_dev_dynamic AND c.village = $1 AND c.survey_number = $2 AND c.hissa_number IS NOT DISTINCT FROM $3`,
    [village, survey, hissa],
  );
  const row = rows[0];
  if (!row) return undefined;
  const guntas = sqmToGuntas(row.area);
  let acres = Math.floor(guntas / 40);
  let g = Math.round(guntas - acres * 40);
  if (g === 40) {
    acres += 1;
    g = 0;
  }
  const extent = `${acres}-${String(g).padStart(2, '0')}`;
  const name = row.full_name?.trim() || 'Field Test Owner';
  return {
    village,
    survey_number: survey,
    hissa_number: hissa,
    extent_acre_gunta: extent,
    survey_total_extent_acre_gunta: extent,
    land_class: 'AGRICULTURAL',
    land_class_kn: 'ಖುಷ್ಕಿ (ಕೃಷಿ)',
    khatedars: [{ name_en: name, name_kn: name, khata_no: `FT-${survey}`, share_extent: extent }],
    mutation_numbers: ['MR FT-01/2020-21'],
    survey_hissa_entries: [hissa ?? '1'],
    col9_rights_liabilities: 'ಯಾವುದೇ ಋಣ ದಾಖಲಾಗಿಲ್ಲ (No liabilities recorded) [DEV FIELD TEST]',
    col11_other_details: 'ಖುಷ್ಕಿ ಜಮೀನು [DEV FIELD TEST - mock record]',
  };
}
