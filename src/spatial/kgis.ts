import type { Queryable } from '../db.js';

export type RoadAccessFlag = 'DIRECT_ROAD_ACCESS' | 'LANDLOCKED_EASEMENT_CHECK';
export type EcoBufferFlag = 'CLEAR' | 'BUFFER_PROXIMITY_WARNING';

export const DIRECT_ROAD_TOLERANCE_M = 3.0;
const ROAD_SEARCH_RADIUS_M = 20000;

export interface KgisAudit {
  road_access_flag: RoadAccessFlag;
  distance_to_road_m: number | null;
  nearest_road: { road_class: string; name: string | null; name_kn: string | null } | null;
  eco_buffer_flag: EcoBufferFlag;
  eco_buffer_hits: { feature_type: string; name: string | null; name_kn: string | null; buffer_m: number; distance_m: number }[];
}

/**
 * K-GIS road frontage & eco-buffer audit (blueprint 6.1.2), all metric math in EPSG:32643.
 *   ST_DWithin(plot, road, 3.0) -> DIRECT_ROAD_ACCESS, else LANDLOCKED_EASEMENT_CHECK with the
 *   exact distance to the nearest gazetted road. Lakes / Rajakaluve / State Forest use the
 *   per-feature buffer_m (30m / 50m).
 */
export async function auditKgis(db: Queryable, officialGeomGeojson: string): Promise<KgisAudit> {
  const plot = `ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($1), 4326), 32643)`;
  const roads = await db.query<{
    road_class: string;
    name: string | null;
    name_kn: string | null;
    distance_m: number;
    direct: boolean;
  }>(
    `SELECT r.road_class, r.name, r.name_kn,
            ST_Distance(${plot}, ST_Transform(r.geom, 32643)) AS distance_m,
            ST_DWithin(${plot}, ST_Transform(r.geom, 32643), ${DIRECT_ROAD_TOLERANCE_M}) AS direct
       FROM kgis_roads r
      WHERE r.is_gazetted
        AND ST_DWithin(r.geom::geography, ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)::geography, ${ROAD_SEARCH_RADIUS_M})
      ORDER BY distance_m ASC
      LIMIT 1`,
    [officialGeomGeojson],
  );
  const nearest = roads.rows[0];

  const eco = await db.query<{
    feature_type: string;
    name: string | null;
    name_kn: string | null;
    buffer_m: number;
    distance_m: number;
  }>(
    `SELECT e.feature_type, e.name, e.name_kn, e.buffer_m,
            ST_Distance(${plot}, ST_Transform(e.geom, 32643)) AS distance_m
       FROM kgis_eco_features e
      WHERE ST_DWithin(${plot}, ST_Transform(e.geom, 32643), e.buffer_m)
      ORDER BY distance_m ASC`,
    [officialGeomGeojson],
  );

  return {
    road_access_flag: nearest?.direct ? 'DIRECT_ROAD_ACCESS' : 'LANDLOCKED_EASEMENT_CHECK',
    distance_to_road_m: nearest ? Math.round(nearest.distance_m * 10) / 10 : null,
    nearest_road: nearest ? { road_class: nearest.road_class, name: nearest.name, name_kn: nearest.name_kn } : null,
    eco_buffer_flag: eco.rows.length > 0 ? 'BUFFER_PROXIMITY_WARNING' : 'CLEAR',
    eco_buffer_hits: eco.rows.map((r) => ({ ...r, distance_m: Math.round(r.distance_m * 10) / 10 })),
  };
}
