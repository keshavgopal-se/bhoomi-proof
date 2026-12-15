import { gzipSync } from 'node:zlib';
import { zxyToTileId } from 'pmtiles';

/**
 * Minimal PMTiles v3 writer (https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md):
 * header | root directory | metadata | leaf directories | tile data. Tiles are clustered (sorted by
 * Hilbert tile id) and identical tiles are stored once. Directories and metadata are gzip-compressed.
 */
export enum TileType {
  MVT = 1,
  PNG = 2,
  JPEG = 3,
}
const COMPRESSION_NONE = 1;
const COMPRESSION_GZIP = 2;
const HEADER_BYTES = 127;
const ROOT_MAX = 16384 - HEADER_BYTES;

interface Entry {
  tileId: number;
  offset: number;
  length: number;
  runLength: number;
}

export interface PmtilesInput {
  tiles: { z: number; x: number; y: number; data: Uint8Array }[];
  tileType: TileType;
  /** Compression of the tile payloads themselves (MVT tiles are gzipped, images are not). */
  tileCompression: 'gzip' | 'none';
  bounds: [number, number, number, number]; // minLon, minLat, maxLon, maxLat
  metadata: Record<string, unknown>;
}

function writeVarint(out: number[], n: number) {
  let v = n;
  while (v >= 0x80) {
    out.push((v % 0x80) | 0x80);
    v = Math.floor(v / 0x80);
  }
  out.push(v);
}

function serializeDirectory(entries: Entry[]): Buffer {
  const out: number[] = [];
  writeVarint(out, entries.length);
  let last = 0;
  for (const e of entries) {
    writeVarint(out, e.tileId - last);
    last = e.tileId;
  }
  for (const e of entries) writeVarint(out, e.runLength);
  for (const e of entries) writeVarint(out, e.length);
  entries.forEach((e, i) => {
    const prev = entries[i - 1];
    writeVarint(out, i > 0 && prev && e.offset === prev.offset + prev.length ? 0 : e.offset + 1);
  });
  return gzipSync(Buffer.from(out));
}

/** Root directory, plus leaf directories when the root would not fit in the first 16 KB. */
function buildDirectories(entries: Entry[]): { root: Buffer; leaves: Buffer } {
  const root = serializeDirectory(entries);
  if (root.length <= ROOT_MAX) return { root, leaves: Buffer.alloc(0) };
  for (let leafSize = 4096; ; leafSize *= 2) {
    const rootEntries: Entry[] = [];
    const leafBufs: Buffer[] = [];
    let offset = 0;
    for (let i = 0; i < entries.length; i += leafSize) {
      const chunk = entries.slice(i, i + leafSize);
      const buf = serializeDirectory(chunk);
      rootEntries.push({ tileId: chunk[0]!.tileId, offset, length: buf.length, runLength: 0 });
      leafBufs.push(buf);
      offset += buf.length;
    }
    const r = serializeDirectory(rootEntries);
    if (r.length <= ROOT_MAX) return { root: r, leaves: Buffer.concat(leafBufs) };
  }
}

function u64(buf: Buffer, pos: number, n: number) {
  buf.writeBigUInt64LE(BigInt(n), pos);
}

export function writePmtiles(input: PmtilesInput): Buffer {
  const sorted = input.tiles
    .map((t) => ({ ...t, tileId: zxyToTileId(t.z, t.x, t.y) }))
    .sort((a, b) => a.tileId - b.tileId);
  const entries: Entry[] = [];
  const blobs: Buffer[] = [];
  const seen = new Map<string, { offset: number; length: number }>();
  let dataLen = 0;
  for (const t of sorted) {
    const buf = Buffer.from(t.data);
    const hash = buf.toString('base64');
    let loc = seen.get(hash);
    if (!loc) {
      loc = { offset: dataLen, length: buf.length };
      seen.set(hash, loc);
      blobs.push(buf);
      dataLen += buf.length;
    }
    const last = entries[entries.length - 1];
    if (last && last.tileId + last.runLength === t.tileId && last.offset === loc.offset) last.runLength += 1;
    else entries.push({ tileId: t.tileId, offset: loc.offset, length: loc.length, runLength: 1 });
  }
  const { root, leaves } = buildDirectories(entries);
  const metadata = gzipSync(Buffer.from(JSON.stringify(input.metadata)));
  const zooms = sorted.map((t) => t.z);
  const minZoom = zooms.length ? Math.min(...zooms) : 0;
  const maxZoom = zooms.length ? Math.max(...zooms) : 0;

  const header = Buffer.alloc(HEADER_BYTES);
  header.write('PMTiles', 0, 'latin1');
  header.writeUInt8(3, 7);
  const rootOffset = HEADER_BYTES;
  const metaOffset = rootOffset + root.length;
  const leafOffset = metaOffset + metadata.length;
  const dataOffset = leafOffset + leaves.length;
  u64(header, 8, rootOffset);
  u64(header, 16, root.length);
  u64(header, 24, metaOffset);
  u64(header, 32, metadata.length);
  u64(header, 40, leafOffset);
  u64(header, 48, leaves.length);
  u64(header, 56, dataOffset);
  u64(header, 64, dataLen);
  u64(header, 72, sorted.length);
  u64(header, 80, entries.length);
  u64(header, 88, blobs.length);
  header.writeUInt8(1, 96); // clustered
  header.writeUInt8(COMPRESSION_GZIP, 97);
  header.writeUInt8(input.tileCompression === 'gzip' ? COMPRESSION_GZIP : COMPRESSION_NONE, 98);
  header.writeUInt8(input.tileType, 99);
  header.writeUInt8(minZoom, 100);
  header.writeUInt8(maxZoom, 101);
  const [w, s, e, n] = input.bounds;
  header.writeInt32LE(Math.round(w * 1e7), 102);
  header.writeInt32LE(Math.round(s * 1e7), 106);
  header.writeInt32LE(Math.round(e * 1e7), 110);
  header.writeInt32LE(Math.round(n * 1e7), 114);
  header.writeUInt8(Math.min(maxZoom, Math.max(minZoom, 16)), 118);
  header.writeInt32LE(Math.round(((w + e) / 2) * 1e7), 119);
  header.writeInt32LE(Math.round(((s + n) / 2) * 1e7), 123);
  return Buffer.concat([header, root, metadata, leaves, ...blobs]);
}

/** Slippy-map tile range covering a bbox at zoom z. */
export function tileRange(bounds: [number, number, number, number], z: number) {
  const n = 2 ** z;
  const x = (lon: number) => Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
  const y = (lat: number) => {
    const r = (lat * Math.PI) / 180;
    return Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)));
  };
  return { minX: x(bounds[0]), maxX: x(bounds[2]), minY: y(bounds[3]), maxY: y(bounds[1]) };
}
