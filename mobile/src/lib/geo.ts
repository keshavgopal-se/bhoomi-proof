/** Small planar geometry helpers for field use (local equirectangular projection, metres). */
export type LngLat = [number, number];
export interface Fix {
  lat: number;
  lng: number;
  accuracy: number | null;
  at: number;
  /** Metres above sea level, when the GPS reports it. */
  altitude?: number | null;
}

const R = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Project to local metres around a reference latitude. */
function toXY(p: LngLat, lat0: number): [number, number] {
  return [rad(p[0]) * R * Math.cos(rad(lat0)), rad(p[1]) * R];
}

export function pointInRing(pt: LngLat, ring: LngLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInPolygon(pt: LngLat, rings: LngLat[][]): boolean {
  if (!rings.length || !pointInRing(pt, rings[0]!)) return false;
  return !rings.slice(1).some((h) => pointInRing(pt, h));
}

function segDist(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Metres from the point to the nearest edge of the polygon. */
export function distanceToEdgeM(pt: LngLat, rings: LngLat[][]): number {
  const lat0 = pt[1];
  const p = toXY(pt, lat0);
  let best = Infinity;
  for (const ring of rings) {
    for (let i = 0; i + 1 < ring.length; i++) best = Math.min(best, segDist(p, toXY(ring[i]!, lat0), toXY(ring[i + 1]!, lat0)));
  }
  return best;
}

/** Signed distance: negative inside the polygon (depth), positive outside. */
export function signedDistanceM(pt: LngLat, rings: LngLat[][]): number {
  const d = distanceToEdgeM(pt, rings);
  return pointInPolygon(pt, rings) ? -d : d;
}

export function ringAreaM2(ring: LngLat[]): number {
  if (ring.length < 3) return 0;
  const lat0 = ring[0]![1];
  const xy = ring.map((p) => toXY(p, lat0));
  let a = 0;
  for (let i = 0; i < xy.length; i++) {
    const [x1, y1] = xy[i]!;
    const [x2, y2] = xy[(i + 1) % xy.length]!;
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a / 2);
}

export const SQM_PER_GUNTA = 4046.8564224 / 40;
export const guntas = (m2: number) => m2 / SQM_PER_GUNTA;

/** Douglas-Peucker simplification in metres. */
export function simplify(points: LngLat[], tolM: number): LngLat[] {
  if (points.length < 3) return points;
  const lat0 = points[0]![1];
  const xy = points.map((p) => toXY(p, lat0));
  const keep = new Array(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let max = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = segDist(xy[i]!, xy[s]!, xy[e]!);
      if (d > max) {
        max = d;
        idx = i;
      }
    }
    if (max > tolM && idx > 0) {
      keep[idx] = true;
      stack.push([s, idx], [idx, e]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** Close a walked track into a GeoJSON polygon ring (first vertex repeated). */
export function closeRing(track: LngLat[]): LngLat[] {
  if (track.length === 0) return [];
  const first = track[0]!;
  const last = track[track.length - 1]!;
  return first[0] === last[0] && first[1] === last[1] ? track : [...track, first];
}

/** Mean of fixes, weighted by 1/accuracy² (pin averaging). */
export function averageFix(fixes: Fix[]): Fix | null {
  if (!fixes.length) return null;
  let w = 0;
  let lat = 0;
  let lng = 0;
  for (const f of fixes) {
    const wi = 1 / Math.max(1, f.accuracy ?? 10) ** 2;
    w += wi;
    lat += f.lat * wi;
    lng += f.lng * wi;
  }
  const best = Math.min(...fixes.map((f) => f.accuracy ?? 99));
  return { lat: lat / w, lng: lng / w, accuracy: Math.max(1, best / Math.sqrt(fixes.length)), at: fixes[fixes.length - 1]!.at };
}

export function bboxOf(rings: LngLat[][]): [number, number, number, number] {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const r of rings) for (const [x, y] of r) {
    w = Math.min(w, x); s = Math.min(s, y); e = Math.max(e, x); n = Math.max(n, y);
  }
  return [w, s, e, n];
}

export function polygonRings(geom: { type: string; coordinates: any } | null | undefined): LngLat[][][] {
  if (!geom) return [];
  if (geom.type === 'Polygon') return [geom.coordinates];
  if (geom.type === 'MultiPolygon') return geom.coordinates;
  return [];
}

export type Dir8 = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';
export type Dir4 = 'N' | 'E' | 'S' | 'W';
const DIR8: Dir8[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const DIR4: Dir4[] = ['N', 'E', 'S', 'W'];

export const normDeg = (d: number) => ((d % 360) + 360) % 360;
/** 8-point compass direction for a bearing (0 = north, clockwise). */
export const dir8 = (deg: number): Dir8 => DIR8[Math.round(normDeg(deg) / 45) % 8]!;
export const dir4 = (deg: number): Dir4 => DIR4[Math.round(normDeg(deg) / 90) % 4]!;

/** Initial bearing from a to b, degrees from north. */
export function bearingDeg(a: LngLat, b: LngLat): number {
  const [x1, y1] = toXY(a, a[1]);
  const [x2, y2] = toXY(b, a[1]);
  return normDeg((Math.atan2(x2 - x1, y2 - y1) * 180) / Math.PI);
}

export interface Side {
  /** Which way this side faces, outwards from the plot (as in a deed's chakbandi: East, West ...). */
  facing: Dir4;
  /** Outward normal bearing, degrees. */
  bearing: number;
  length_m: number;
  from: LngLat;
  to: LngLat;
}

/**
 * The boundary as compass-facing sides: the walk is simplified (GPS jitter removed), each edge gets the
 * direction its outside faces, and neighbouring edges facing the same way are merged.
 */
export function sidesOf(ring: LngLat[], tolM = 3): Side[] {
  const open = ring.length > 1 && ring[0]![0] === ring[ring.length - 1]![0] && ring[0]![1] === ring[ring.length - 1]![1] ? ring.slice(0, -1) : ring;
  if (open.length < 3) return [];
  let pts = simplify([...open, open[0]!], tolM).slice(0, -1);
  if (pts.length < 3) pts = open;
  const lat0 = pts[0]![1];
  const xy = pts.map((p) => toXY(p, lat0));
  let area2 = 0;
  for (let i = 0; i < xy.length; i++) {
    const [x1, y1] = xy[i]!;
    const [x2, y2] = xy[(i + 1) % xy.length]!;
    area2 += x1 * y2 - x2 * y1;
  }
  const ccw = area2 > 0;
  const edges: Side[] = [];
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = xy[i]!;
    const [x2, y2] = xy[(i + 1) % xy.length]!;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 0.5) continue;
    // Outward normal: right of travel for a counter-clockwise ring, left for clockwise.
    const [nx, ny] = ccw ? [dy, -dx] : [-dy, dx];
    const bearing = normDeg((Math.atan2(nx, ny) * 180) / Math.PI);
    edges.push({ facing: dir4(bearing), bearing, length_m: len, from: pts[i]!, to: pts[(i + 1) % pts.length]! });
  }
  // Merge runs that face the same way (wrapping around the start).
  const merged: Side[] = [];
  for (const e of edges) {
    const last = merged[merged.length - 1];
    if (last && last.facing === e.facing) {
      const total = last.length_m + e.length_m;
      last.bearing = normDeg(last.bearing + angleDiff(last.bearing, e.bearing) * (e.length_m / total));
      last.length_m = total;
      last.to = e.to;
    } else merged.push({ ...e });
  }
  if (merged.length > 1 && merged[0]!.facing === merged[merged.length - 1]!.facing) {
    const tail = merged.pop()!;
    const head = merged[0]!;
    const total = head.length_m + tail.length_m;
    head.bearing = normDeg(tail.bearing + angleDiff(tail.bearing, head.bearing) * (head.length_m / total));
    head.length_m = total;
    head.from = tail.from;
  }
  return merged;
}

/** Signed smallest difference b - a in degrees (-180..180). */
export const angleDiff = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;
