import exifr from 'exifr';

/**
 * Minimal EXIF writer for our own watermarked JPEGs (canvas output has no metadata), plus helpers to
 * read GPS from uploads and to strip metadata from copies shown to other people.
 */
export interface PhotoTags {
  lat: number;
  lng: number;
  altitudeM?: number | null;
  accuracyM?: number | null;
  /** Direction the camera faced, degrees from north. */
  headingDeg?: number | null;
  headingTrueNorth?: boolean;
  takenAt: Date;
  description: string;
}

const BYTE = 1;
const ASCII = 2;
const LONG = 4;
const RATIONAL = 5;
const SIZE: Record<number, number> = { [BYTE]: 1, [ASCII]: 1, [LONG]: 4, [RATIONAL]: 8 };

interface Entry {
  tag: number;
  type: number;
  count: number;
  data: Buffer;
}

const ascii = (tag: number, s: string): Entry => {
  const data = Buffer.from(`${s.replace(/[^\x20-\x7e]/g, '?')}\0`, 'latin1');
  return { tag, type: ASCII, count: data.length, data };
};
const rationals = (tag: number, vals: [number, number][]): Entry => {
  const data = Buffer.alloc(8 * vals.length);
  vals.forEach(([n, d], i) => {
    data.writeUInt32BE(Math.max(0, Math.round(n)), i * 8);
    data.writeUInt32BE(Math.max(1, Math.round(d)), i * 8 + 4);
  });
  return { tag, type: RATIONAL, count: vals.length, data };
};
const bytes = (tag: number, vals: number[]): Entry => ({ tag, type: BYTE, count: vals.length, data: Buffer.from(vals) });
const long = (tag: number, v: number): Entry => {
  const data = Buffer.alloc(4);
  data.writeUInt32BE(v);
  return { tag, type: LONG, count: 1, data };
};

const ifdSize = (entries: Entry[]) => 2 + 12 * entries.length + 4 + entries.reduce((a, e) => a + (e.data.length > 4 ? e.data.length + (e.data.length % 2) : 0), 0);

function writeIfd(entries: Entry[], offset: number): Buffer {
  const sorted = [...entries].sort((a, b) => a.tag - b.tag);
  const buf = Buffer.alloc(ifdSize(sorted));
  buf.writeUInt16BE(sorted.length, 0);
  let dataAt = 2 + 12 * sorted.length + 4;
  sorted.forEach((e, i) => {
    const p = 2 + i * 12;
    buf.writeUInt16BE(e.tag, p);
    buf.writeUInt16BE(e.type, p + 2);
    buf.writeUInt32BE(e.count, p + 4);
    if (e.count * SIZE[e.type]! <= 4) e.data.copy(buf, p + 8);
    else {
      buf.writeUInt32BE(offset + dataAt, p + 8);
      e.data.copy(buf, dataAt);
      dataAt += e.data.length + (e.data.length % 2);
    }
  });
  buf.writeUInt32BE(0, 2 + 12 * sorted.length); // no next IFD
  return buf;
}

const dms = (v: number): [number, number][] => {
  const a = Math.abs(v);
  const d = Math.floor(a);
  const m = Math.floor((a - d) * 60);
  const s = (a - d - m / 60) * 3600;
  return [
    [d, 1],
    [m, 1],
    [Math.round(s * 10000), 10000],
  ];
};

/** EXIF "YYYY:MM:DD HH:MM:SS" in IST (offset recorded separately). */
const exifIst = (d: Date) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, ':');

export function buildExif(t: PhotoTags): Buffer {
  const gps: Entry[] = [
    bytes(0x0000, [2, 3, 0, 0]),
    ascii(0x0001, t.lat >= 0 ? 'N' : 'S'),
    rationals(0x0002, dms(t.lat)),
    ascii(0x0003, t.lng >= 0 ? 'E' : 'W'),
    rationals(0x0004, dms(t.lng)),
  ];
  if (t.altitudeM != null && Number.isFinite(t.altitudeM)) {
    gps.push(bytes(0x0005, [t.altitudeM < 0 ? 1 : 0]), rationals(0x0006, [[Math.abs(t.altitudeM) * 100, 100]]));
  }
  if (t.headingDeg != null && Number.isFinite(t.headingDeg)) {
    gps.push(ascii(0x0010, t.headingTrueNorth ? 'T' : 'M'), rationals(0x0011, [[(((t.headingDeg % 360) + 360) % 360) * 100, 100]]));
  }
  if (t.accuracyM != null && Number.isFinite(t.accuracyM)) gps.push(rationals(0x001f, [[t.accuracyM * 100, 100]]));
  const exif: Entry[] = [ascii(0x9003, exifIst(t.takenAt)), ascii(0x9011, '+05:30')];
  // IFD0 pointers are fixed-size, so sizes are known before the offsets.
  const ifd0Entries = (exifAt: number, gpsAt: number) => [ascii(0x010e, t.description), ascii(0x0131, 'BhoomiProof'), ascii(0x0132, exifIst(t.takenAt)), long(0x8769, exifAt), long(0x8825, gpsAt)];
  const ifd0Size = ifdSize(ifd0Entries(0, 0));
  const exifAt = 8 + ifd0Size;
  const gpsAt = exifAt + ifdSize(exif);
  const header = Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08]);
  return Buffer.concat([header, writeIfd(ifd0Entries(exifAt, gpsAt), 8), writeIfd(exif, exifAt), writeIfd(gps, gpsAt)]);
}

/** Insert an EXIF APP1 segment right after SOI (the JPEG must not have one already). */
export function withExif(jpeg: Buffer, tags: PhotoTags): Buffer {
  const tiff = buildExif(tags);
  const len = 2 + 6 + tiff.length;
  if (len > 0xffff) throw new Error('EXIF too large');
  const app1 = Buffer.alloc(4);
  app1.writeUInt16BE(0xffe1, 0);
  app1.writeUInt16BE(len, 2);
  const body = stripMetadata(jpeg);
  return Buffer.concat([body.subarray(0, 2), app1, Buffer.from('Exif\0\0', 'latin1'), tiff, body.subarray(2)]);
}

/** Remove APP1 (EXIF/XMP) and comment segments; image data is untouched. */
export function stripMetadata(jpeg: Buffer): Buffer {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg;
  const out: Buffer[] = [jpeg.subarray(0, 2)];
  let p = 2;
  while (p + 4 <= jpeg.length && jpeg[p] === 0xff) {
    const marker = jpeg[p + 1]!;
    if (marker === 0xda) break; // start of scan: the rest is image data
    const len = jpeg.readUInt16BE(p + 2);
    if (len < 2 || p + 2 + len > jpeg.length) break;
    if (marker !== 0xe1 && marker !== 0xfe) out.push(jpeg.subarray(p, p + 2 + len));
    p += 2 + len;
  }
  out.push(jpeg.subarray(p));
  return Buffer.concat(out);
}

/** GPS position recorded in an uploaded photo's EXIF, if any. */
export async function readGps(image: Buffer): Promise<{ lat: number; lng: number } | null> {
  try {
    const g = await exifr.gps(image);
    if (!g || !Number.isFinite(g.latitude) || !Number.isFinite(g.longitude)) return null;
    if (g.latitude === 0 && g.longitude === 0) return null;
    return { lat: g.latitude, lng: g.longitude };
  } catch {
    return null;
  }
}

export async function readTags(image: Buffer) {
  try {
    return (await exifr.parse(image, { gps: true, tiff: true, exif: true, translateValues: false })) ?? null;
  } catch {
    return null;
  }
}
