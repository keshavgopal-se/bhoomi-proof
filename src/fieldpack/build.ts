import type { ImageryProvider, TileCache } from './imagery.js';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { createCanvas } from '@napi-rs/canvas';
import { zipSync, strToU8 } from 'fflate';
import GeoJSONVT from 'geojson-vt';
import vtpbf from 'vt-pbf';
import type { Queryable } from '../db.js';
import { TileType, tileRange, writePmtiles } from './pmtilesWriter.js';

export type Bounds = [number, number, number, number];

interface Feature {
  type: 'Feature';
  geometry: { type: string; coordinates: any };
  properties: Record<string, string | number | boolean | null>;
}
interface FC {
  type: 'FeatureCollection';
  features: Feature[];
}

export const FIELDPACK_FORMAT = 'bhoomiproof.fieldpack';
export const PLOT_PACK_HALF_SIDE_M = 1000; // 2 km x 2 km
export const PLOT_VECTOR_ZOOMS = [12, 19] as const;
export const DISTRICT_VECTOR_ZOOMS = [10, 16] as const;
export const PLOT_IMAGERY_ZOOMS = [14, 18] as const;
export const DISTRICT_IMAGERY_ZOOMS = [10, 14] as const;

/** Everything in the box the field pack covers, as GeoJSON layers (EPSG:4326). */
export async function loadLayers(db: Queryable, bounds: Bounds, opts: { plotId?: string; district?: string; viewerUserId?: string } = {}) {
  const env = `ST_MakeEnvelope($1, $2, $3, $4, 4326)`;
  const parcels = await db.query<{ id: number; survey: string; village: string; village_kn: string | null; district: string; taluk: string; hobli: string; dev: boolean; geom: string; label: string }>(
    `SELECT parcel_id AS id, survey_number || COALESCE('/' || hissa_number, '') AS survey, village, village_kn, district, taluk, hobli,
            is_dev_dynamic AS dev, ST_AsGeoJSON(geom, 7) AS geom, ST_AsGeoJSON(ST_PointOnSurface(geom), 7) AS label
       FROM cadastral_parcels
      WHERE ST_Intersects(geom, ${env})
        AND ($5::text IS NULL OR district = $5)
        AND (NOT is_dev_dynamic OR dev_owner_user_id = $6::uuid)
      ORDER BY parcel_id LIMIT 50000`,
    [...bounds, opts.district ?? null, opts.viewerUserId ?? null],
  );
  const roads = await db.query<{ cls: string; name: string | null; geom: string }>(
    `SELECT road_class AS cls, name, ST_AsGeoJSON(ST_Intersection(geom, ${env}), 7) AS geom FROM kgis_roads WHERE ST_Intersects(geom, ${env})`,
    bounds,
  );
  const eco = await db.query<{ type: string; name: string | null; buffer_m: number; geom: string; buffer: string }>(
    `SELECT feature_type AS type, name, buffer_m::float AS buffer_m, ST_AsGeoJSON(geom, 7) AS geom,
            ST_AsGeoJSON(ST_Transform(ST_Buffer(ST_Transform(geom, 32643), buffer_m), 4326), 7) AS buffer
       FROM kgis_eco_features WHERE ST_Intersects(geom, ST_Expand(${env}, 0.001))`,
    bounds,
  );
  const fc = (features: Feature[]): FC => ({ type: 'FeatureCollection', features });
  const layers: Record<string, FC> = {
    parcels: fc(parcels.rows.map((p) => ({
      type: 'Feature', geometry: JSON.parse(p.geom),
      properties: { id: p.id, survey: p.survey, village: p.village, village_kn: p.village_kn, district: p.district, taluk: p.taluk, hobli: p.hobli, dev: p.dev },
    }))),
    parcel_labels: fc(parcels.rows.map((p) => ({ type: 'Feature', geometry: JSON.parse(p.label), properties: { survey: p.survey } }))),
    roads: fc(roads.rows.filter((r) => r.geom).map((r) => ({ type: 'Feature', geometry: JSON.parse(r.geom), properties: { class: r.cls, name: r.name } }))),
    water: fc(eco.rows.map((e) => ({ type: 'Feature', geometry: JSON.parse(e.geom), properties: { type: e.type, name: e.name } }))),
    eco_buffers: fc(eco.rows.map((e) => ({ type: 'Feature', geometry: JSON.parse(e.buffer), properties: { type: e.type, buffer_m: e.buffer_m } }))),
  };
  if (opts.plotId) {
    const plot = await db.query<{ official: string; buffer: string; walked: string | null; pin: string | null; survey: string }>(
      `SELECT ST_AsGeoJSON(official_cadastral_geom, 7) AS official,
              ST_AsGeoJSON(ST_Transform(ST_Buffer(ST_Transform(official_cadastral_geom, 32643), 5.0), 4326), 7) AS buffer,
              ST_AsGeoJSON(walked_gps_geom, 7) AS walked, ST_AsGeoJSON(pin_point_geom, 7) AS pin,
              survey_number || COALESCE('/' || hissa_number, '') AS survey
         FROM plot_verifications WHERE plot_id = $1`,
      [opts.plotId],
    );
    const p = plot.rows[0]!;
    layers.plot = fc([
      { type: 'Feature', geometry: JSON.parse(p.official), properties: { role: 'official', survey: p.survey } },
      { type: 'Feature', geometry: JSON.parse(p.buffer), properties: { role: 'drift_buffer_5m', survey: p.survey } },
      ...(p.walked ? [{ type: 'Feature' as const, geometry: JSON.parse(p.walked), properties: { role: 'walked', survey: p.survey } }] : []),
      ...(p.pin ? [{ type: 'Feature' as const, geometry: JSON.parse(p.pin), properties: { role: 'pin', survey: p.survey } }] : []),
    ]);
  }
  return { layers, parcelCount: parcels.rows.length };
}

/** Mapbox Vector Tiles for every non-empty tile in range, one MVT layer per GeoJSON layer. */
export function vectorTiles(layers: Record<string, FC>, bounds: Bounds, minZ: number, maxZ: number) {
  const indexes = Object.entries(layers)
    .filter(([, fc]) => fc.features.length > 0)
    .map(([name, fc]) => [name, new GeoJSONVT(fc as any, { maxZoom: maxZ, indexMaxZoom: maxZ, tolerance: 2, extent: 4096, buffer: 64 })] as const);
  const tiles: { z: number; x: number; y: number; data: Uint8Array }[] = [];
  for (let z = minZ; z <= maxZ; z++) {
    const r = tileRange(bounds, z);
    for (let x = r.minX; x <= r.maxX; x++) {
      for (let y = r.minY; y <= r.maxY; y++) {
        const found: Record<string, unknown> = {};
        for (const [name, idx] of indexes) {
          const t = idx.getTile(z, x, y);
          if (t && t.features.length) found[name] = t;
        }
        if (Object.keys(found).length === 0) continue;
        tiles.push({ z, x, y, data: gzipSync(vtpbf.fromGeojsonVt(found as any, { version: 2 })) });
      }
    }
  }
  return tiles;
}

function project(lon: number, lat: number, z: number, tx: number, ty: number): [number, number] {
  const n = 2 ** z * 256;
  const x = ((lon + 180) / 360) * n - tx * 256;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n - ty * 256;
  return [x, y];
}

/** Small deterministic noise so the basemap reads as terrain, not a flat colour. */
function noise(x: number, y: number) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * DEV BASEMAP: a raster rendered from our own layers (field-like ground, parcels, roads, water) so the
 * offline raster pipeline works without a licensed imagery source. Set FIELDPACK_IMAGERY_URL to bundle
 * real satellite tiles instead.
 */
export function renderBasemapTile(layers: Record<string, FC>, z: number, tx: number, ty: number): Uint8Array {
  const c = createCanvas(256, 256);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#6f7d4a';
  ctx.fillRect(0, 0, 256, 256);
  const cell = 16;
  for (let i = 0; i < 256; i += cell) {
    for (let j = 0; j < 256; j += cell) {
      const v = noise(tx * 256 + i, ty * 256 + j);
      ctx.fillStyle = `rgba(${90 + v * 60},${100 + v * 50},${50 + v * 30},0.5)`;
      ctx.fillRect(i, j, cell, cell);
    }
  }
  const ring = (coords: number[][]) => {
    coords.forEach(([lon, lat], i) => {
      const [x, y] = project(lon!, lat!, z, tx, ty);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
  };
  const polys = (g: Feature['geometry']): number[][][][] => (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []);
  for (const f of layers.parcels?.features ?? []) {
    const v = noise(Number(f.properties.id) * 7, 3);
    ctx.fillStyle = `rgba(${120 + v * 70},${130 + v * 40},${60 + v * 20},0.55)`;
    ctx.beginPath();
    for (const p of polys(f.geometry)) for (const r of p) ring(r);
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(40,90,140,0.9)';
  for (const f of layers.water?.features ?? []) {
    ctx.beginPath();
    for (const p of polys(f.geometry)) for (const r of p) ring(r);
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(205,190,160,0.95)';
  ctx.lineWidth = Math.max(1.5, 2 ** (z - 16) * 4);
  for (const f of layers.roads?.features ?? []) {
    ctx.beginPath();
    const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [];
    for (const l of lines) ring(l);
    ctx.stroke();
  }
  return new Uint8Array(c.toBuffer('image/jpeg', 70));
}

export interface PackImagery {
  /** null = render the DEV basemap from our own layers (tests, or no licensed source). */
  provider: ImageryProvider | null;
  cache?: TileCache;
}

/** Satellite tiles for the pack, capped at the provider's real resolution; gaps fall back to the DEV basemap. */
export async function imageryTiles(layers: Record<string, FC>, bounds: Bounds, minZ: number, maxZ: number, imagery: PackImagery) {
  const top = imagery.provider ? Math.max(minZ, Math.min(maxZ, imagery.provider.maxZoom)) : maxZ;
  const keys: { z: number; x: number; y: number }[] = [];
  for (let z = minZ; z <= top; z++) {
    const r = tileRange(bounds, z);
    for (let x = r.minX; x <= r.maxX; x++) for (let y = r.minY; y <= r.maxY; y++) keys.push({ z, x, y });
  }
  const fetched = imagery.provider && imagery.cache ? await imagery.cache.getMany(imagery.provider, keys) : keys.map(() => null);
  let fallback = 0;
  const tiles = keys.map((k, i) => {
    const data = fetched[i];
    if (data) return { ...k, data };
    fallback++;
    return { ...k, data: renderBasemapTile(layers, k.z, k.x, k.y) };
  });
  return { tiles, maxZoom: top, fallback };
}

export interface BuiltPack {
  zip: Buffer;
  sha256: string;
  manifest: Record<string, unknown>;
  parcelCount: number;
}

/** Zip the pack: manifest, vector + imagery PMTiles, the cadastral overlay and (plot packs) the signed report. */
export async function buildFieldpack(args: {
  db: Queryable;
  kind: 'PLOT' | 'DISTRICT';
  bounds: Bounds;
  plotId?: string;
  district?: string;
  viewerUserId?: string;
  signedReport?: unknown;
  verificationKeys: unknown;
  imagery: PackImagery;
  createdAt: Date;
}): Promise<BuiltPack> {
  const { layers, parcelCount } = await loadLayers(args.db, args.bounds, { plotId: args.plotId, district: args.district, viewerUserId: args.viewerUserId });
  const [vMin, vMax] = args.kind === 'PLOT' ? PLOT_VECTOR_ZOOMS : DISTRICT_VECTOR_ZOOMS;
  const [iMin, iMax] = args.kind === 'PLOT' ? PLOT_IMAGERY_ZOOMS : DISTRICT_IMAGERY_ZOOMS;
  const vector = writePmtiles({
    tiles: vectorTiles(layers, args.bounds, vMin, vMax),
    tileType: TileType.MVT,
    tileCompression: 'gzip',
    bounds: args.bounds,
    metadata: {
      name: 'BhoomiProof field pack',
      vector_layers: Object.keys(layers).map((id) => ({ id, fields: {} })),
      attribution: 'Cadastral: Dishaank (mock data in dev) · K-GIS',
    },
  });
  const img = await imageryTiles(layers, args.bounds, iMin, iMax, args.imagery);
  const p = args.imagery.provider;
  // A provider that served nothing (offline build machine, outside coverage) is not credited.
  const realTiles = img.tiles.length - img.fallback;
  const imagerySource = p && realTiles > 0 ? p.id : 'DEV_BASEMAP';
  const imageryAttribution = p && realTiles > 0 ? p.attribution : 'DEV basemap rendered from cadastral layers';
  const imagery = writePmtiles({
    tiles: img.tiles,
    tileType: TileType.JPEG,
    tileCompression: 'none',
    bounds: args.bounds,
    metadata: { name: 'imagery', source: imagerySource, attribution: imageryAttribution },
  });
  const overlay = { type: 'FeatureCollection', layers };
  const files: Record<string, Uint8Array> = {
    'tiles.pmtiles': new Uint8Array(vector),
    'imagery.pmtiles': new Uint8Array(imagery),
    'cadastral_overlay.geojson': strToU8(JSON.stringify(overlay)),
    'verification_keys.json': strToU8(JSON.stringify(args.verificationKeys)),
  };
  if (args.signedReport) files['signed_report.json'] = strToU8(JSON.stringify(args.signedReport));
  const manifest = {
    format: FIELDPACK_FORMAT,
    format_version: 1,
    kind: args.kind,
    plot_id: args.plotId ?? null,
    district: args.district ?? null,
    created_at: args.createdAt.toISOString(),
    bounds: args.bounds,
    center: [(args.bounds[0] + args.bounds[2]) / 2, (args.bounds[1] + args.bounds[3]) / 2],
    vector_zooms: [vMin, vMax],
    imagery_zooms: [iMin, img.maxZoom],
    imagery_source: imagerySource,
    imagery_attribution: imageryAttribution,
    imagery_license: p && realTiles > 0 ? p.license : null,
    imagery_fallback_tiles: img.fallback,
    parcel_count: parcelCount,
    files: Object.fromEntries(
      Object.entries(files).map(([name, data]) => [name, { bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') }]),
    ),
    notice: 'BhoomiProof is an independent private platform, not affiliated with the Government of Karnataka.',
  };
  const zip = Buffer.from(zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest, null, 2)), ...files }, { level: 6 }));
  return { zip, sha256: createHash('sha256').update(zip).digest('hex'), manifest, parcelCount };
}
