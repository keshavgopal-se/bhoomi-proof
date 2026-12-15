import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { unzipSync } from 'fflate';
import { api, apiBytes } from './api';
import type { FC, PackMeta } from './fieldpackTypes';
import { listPacks, readContents, storePack } from './fieldpackStore';
import { bboxOf, pointInPolygon, polygonRings, signedDistanceM, type LngLat } from './geo';

interface BuildResponse {
  fieldpack_id: string;
  sha256: string;
  byte_size: number;
  download_url: string;
  manifest: PackMeta['manifest'];
}

/** Ask the server to build a pack, download it, check its SHA-256 and keep it on the device. */
export async function downloadPack(req: { district: string } | { plotId: string }, onStep?: (s: string) => void): Promise<PackMeta> {
  onStep?.('building');
  const built = await api<BuildResponse>('district' in req ? '/api/v1/fieldpacks/district' : `/api/v1/plots/${req.plotId}/fieldpack`, {
    body: 'district' in req ? { district: req.district } : {},
    timeoutMs: 120000,
  });
  onStep?.('downloading');
  const { bytes } = await apiBytes(built.download_url);
  onStep?.('verifying');
  if (bytesToHex(sha256(bytes)) !== built.sha256) throw new Error('Field pack checksum mismatch');
  const files = unzipSync(bytes);
  const meta: PackMeta = { id: built.fieldpack_id, sha256: built.sha256, byte_size: built.byte_size, downloaded_at: Date.now(), manifest: built.manifest };
  await storePack(meta, files);
  invalidateParcelIndex();
  onStep?.('done');
  return meta;
}

// ---- Offline spatial query cache --------------------------------------------------------------

export interface CachedParcel {
  survey: string;
  village: string;
  village_kn?: string;
  district?: string;
  rings: LngLat[][][];
  bbox: [number, number, number, number];
}

let index: { cells: Map<string, CachedParcel[]>; count: number } | null = null;
const CELL = 0.005; // ~550 m grid
const cellKey = (lng: number, lat: number) => `${Math.floor(lng / CELL)}:${Math.floor(lat / CELL)}`;

export function invalidateParcelIndex() {
  index = null;
}

/** Grid index over every parcel in every downloaded pack. Built once, then queried per GPS fix. */
export async function parcelIndex() {
  if (index) return index;
  const cells = new Map<string, CachedParcel[]>();
  let count = 0;
  const seen = new Set<string>();
  for (const p of await listPacks()) {
    const { overlay } = await readContents(p.id);
    const parcels: FC | undefined = overlay?.layers?.parcels;
    for (const f of parcels?.features ?? []) {
      const key = `${f.properties.village}|${f.properties.survey}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const rings = polygonRings(f.geometry);
      const parcel: CachedParcel = { survey: String(f.properties.survey), village: f.properties.village, village_kn: f.properties.village_kn, district: f.properties.district, rings, bbox: bboxOf(rings.flat()) };
      count++;
      const [w, s, e, n] = parcel.bbox;
      for (let x = Math.floor(w / CELL); x <= Math.floor(e / CELL); x++) {
        for (let y = Math.floor(s / CELL); y <= Math.floor(n / CELL); y++) {
          const k = `${x}:${y}`;
          (cells.get(k) ?? cells.set(k, []).get(k)!).push(parcel);
        }
      }
    }
  }
  index = { cells, count };
  return index;
}

/** Offline "which survey number am I standing in", plus signed distance to its edge. */
export async function parcelAt(pt: LngLat): Promise<{ parcel: CachedParcel; inside: boolean; distanceM: number } | null> {
  const idx = await parcelIndex();
  const candidates = idx.cells.get(cellKey(pt[0], pt[1])) ?? [];
  let best: { parcel: CachedParcel; inside: boolean; distanceM: number } | null = null;
  for (const parcel of candidates) {
    for (const rings of parcel.rings) {
      if (pointInPolygon(pt, rings)) return { parcel, inside: true, distanceM: signedDistanceM(pt, rings) };
      const d = signedDistanceM(pt, rings);
      if (!best || d < best.distanceM) best = { parcel, inside: false, distanceM: d };
    }
  }
  return best && best.distanceM < 60 ? best : null;
}

/** Signed distance (m) from a point to one known parcel: negative inside, positive outside. */
export function distanceToParcel(pt: LngLat, parcel: CachedParcel): number {
  return Math.min(...parcel.rings.map((r) => signedDistanceM(pt, r)));
}
