import { createHash } from 'node:crypto';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { AdKitStorage } from '../adkit/storage.js';
import { font, registerAdKitFonts } from '../adkit/renderer.js';
import type { Clock } from '../clock.js';
import type { Db } from '../db.js';
import { formatIst } from '../domain/disclaimer.js';
import { ApiError } from '../errors.js';
import { readGps, stripMetadata, withExif } from '../media/exif.js';
import { surveyLabel } from '../spatial/capture.js';
import type { Actor, PlotService } from './plotService.js';

export const MAX_PHOTOS_PER_PLOT = 5;
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
/** Same 5 m GPS drift allowance as the boundary lock. */
export const MEDIA_BUFFER_M = 5;
export const MAX_PHOTO_ACCURACY_M = 25;
/** The offline outbox may hold a photo for a while; older than this is refused. */
export const MAX_PHOTO_AGE_DAYS = 30;

export interface PhotoInput {
  client_media_uuid: string;
  lat: number;
  lng: number;
  accuracy_m?: number;
  captured_at: string;
  /** Compass direction the camera faced (degrees from north) and its reliability 0-3. */
  heading_deg?: number;
  heading_true_north?: boolean;
  heading_accuracy?: number;
  altitude_m?: number;
  image: Buffer;
}

/** A photo whose own EXIF GPS is further than this from the position the app sent is refused. */
export const MAX_EXIF_GPS_DELTA_M = 100;

const DIR8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export const dir8 = (deg: number) => DIR8[Math.round((((deg % 360) + 360) % 360) / 45) % 8]!;

function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

function isJpeg(b: Buffer) {
  return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}
function isPng(b: Buffer) {
  return b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
}

/**
 * Geo-locked in-app camera photos (blueprint 6.1 step 6). A photo is accepted only if it was taken
 * inside ST_Buffer(official_cadastral_geom, 5 m). The server burns the survey, place, IST time and
 * GPS position into the image, so a photo cannot be passed off as another plot.
 */
export class MediaService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly plots: PlotService,
    private readonly storage: AdKitStorage,
  ) {}

  /** Distance (m) from the point to the official polygon; 0 when inside. */
  async distanceOutside(plotId: string, lat: number, lng: number): Promise<number> {
    const { rows } = await this.db.query<{ d: number }>(
      `SELECT ST_Distance(ST_Transform(official_cadastral_geom, 32643),
                          ST_Transform(ST_SetSRID(ST_MakePoint($2, $3), 4326), 32643)) AS d
         FROM plot_verifications WHERE plot_id = $1`,
      [plotId, lng, lat],
    );
    return rows[0]?.d ?? Number.POSITIVE_INFINITY;
  }

  async upload(actor: Actor, plotId: string, input: PhotoInput) {
    const plot = await this.plots.loadOwnedPlot(actor, plotId);
    const replay = await this.db.query(`SELECT media_id, plot_id FROM plot_media WHERE client_media_uuid = $1`, [input.client_media_uuid]);
    if (replay.rows[0]) {
      if (replay.rows[0].plot_id !== plotId) throw new ApiError(409, 'MEDIA_UUID_CONFLICT', 'client_media_uuid already used');
      return { ...(await this.describe(replay.rows[0].media_id)), idempotent_replay: true };
    }
    if (!isJpeg(input.image) && !isPng(input.image)) throw new ApiError(415, 'UNSUPPORTED_MEDIA', 'Send a JPEG or PNG photo');
    if (input.image.length > MAX_PHOTO_BYTES) throw new ApiError(413, 'PHOTO_TOO_LARGE', 'Photo is larger than 8 MB');
    const now = this.clock.now();
    const takenAt = new Date(input.captured_at);
    if (Number.isNaN(takenAt.getTime()) || takenAt.getTime() > now.getTime() + 5 * 60000) {
      throw new ApiError(400, 'BAD_CAPTURED_AT', 'captured_at is missing or in the future');
    }
    if (now.getTime() - takenAt.getTime() > MAX_PHOTO_AGE_DAYS * 86400000) {
      throw new ApiError(422, 'PHOTO_TOO_OLD', `Photos must be uploaded within ${MAX_PHOTO_AGE_DAYS} days of capture`);
    }
    if (input.accuracy_m !== undefined && input.accuracy_m > MAX_PHOTO_ACCURACY_M) {
      throw new ApiError(422, 'GPS_TOO_INACCURATE', `GPS accuracy was ${Math.round(input.accuracy_m)} m; wait for under ${MAX_PHOTO_ACCURACY_M} m`);
    }
    const count = await this.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM plot_media WHERE plot_id = $1 AND media_type = 'PHOTO'`, [plotId]);
    if (count.rows[0]!.n >= MAX_PHOTOS_PER_PLOT) throw new ApiError(409, 'PHOTO_LIMIT', `Up to ${MAX_PHOTOS_PER_PLOT} photos per plot`);

    const dist = await this.distanceOutside(plotId, input.lat, input.lng);
    if (dist > MEDIA_BUFFER_M) {
      throw new ApiError(422, 'MEDIA_OUTSIDE_BOUNDARY', `Photo was taken ${Math.round(dist)} m outside the plot boundary`, {
        distance_outside_m: Math.round(dist * 10) / 10,
        buffer_m: MEDIA_BUFFER_M,
      });
    }

    // Cross-check: a camera that wrote its own GPS into the file must agree with the position sent.
    const fileGps = await readGps(input.image);
    const exifDelta = fileGps ? haversineM(fileGps, input) : null;
    if (exifDelta !== null && exifDelta > MAX_EXIF_GPS_DELTA_M) {
      throw new ApiError(422, 'EXIF_GPS_MISMATCH', `The photo's own GPS tag is ${Math.round(exifDelta)} m from where it was reported`, {
        exif_gps_delta_m: Math.round(exifDelta),
      });
    }

    const heading = input.heading_deg !== undefined ? ((input.heading_deg % 360) + 360) % 360 : null;
    const facing = heading !== null ? ` · Facing ${dir8(heading)} ${Math.round(heading)}°` : '';
    const sy = surveyLabel(plot.survey_number, plot.hissa_number);
    const stamp = `BhoomiProof · Sy ${sy} · ${plot.village} · ${formatIst(takenAt)} · ${input.lat.toFixed(6)}, ${input.lng.toFixed(6)}${facing}`;
    const burned = await watermark(input.image, stamp, plot.village_kn ?? '');
    // The owner's copy keeps full tags (GPS, altitude, direction, IST time, survey and village).
    const jpeg = withExif(burned, {
      lat: input.lat,
      lng: input.lng,
      altitudeM: input.altitude_m ?? null,
      accuracyM: input.accuracy_m ?? null,
      headingDeg: heading,
      headingTrueNorth: input.heading_true_north ?? false,
      takenAt,
      description: `BhoomiProof geo-locked photo. Sy ${sy}, ${plot.village}${plot.taluk ? `, ${plot.taluk}` : ''}${plot.district ? `, ${plot.district}` : ''}`,
    });
    const sha = createHash('sha256').update(jpeg).digest('hex');
    const { rows } = await this.db.query<{ media_id: string }>(
      `INSERT INTO plot_media (plot_id, media_type, s3_key, capture_lat, capture_lng, inside_boundary_verified, captured_at,
                               client_media_uuid, uploaded_by, accuracy_m, distance_outside_m, sha256, created_at,
                               heading_deg, heading_true_north, heading_accuracy, altitude_m, exif_gps_delta_m)
       VALUES ($1, 'PHOTO', '', $2, $3, TRUE, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING media_id`,
      [
        plotId, input.lat, input.lng, takenAt, input.client_media_uuid, actor.userId, input.accuracy_m ?? null, Math.round(dist * 100) / 100, sha, now,
        heading !== null ? Math.round(heading * 10) / 10 : null, heading !== null ? (input.heading_true_north ?? false) : null, input.heading_accuracy ?? null,
        input.altitude_m ?? null, exifDelta !== null ? Math.round(exifDelta * 10) / 10 : null,
      ],
    );
    const mediaId = rows[0]!.media_id;
    const key = `media/${plotId}/${mediaId}.jpg`;
    await this.storage.put(key, jpeg, 'image/jpeg');
    await this.db.query(`UPDATE plot_media SET s3_key = $2 WHERE media_id = $1`, [mediaId, key]);
    return { ...(await this.describe(mediaId)), idempotent_replay: false };
  }

  async describe(mediaId: string) {
    const { rows } = await this.db.query(
      `SELECT media_id, plot_id, media_type, capture_lat::float AS lat, capture_lng::float AS lng, captured_at,
              inside_boundary_verified, distance_outside_m::float AS distance_outside_m, sha256,
              accuracy_m::float AS accuracy_m, heading_deg::float AS heading_deg, heading_true_north, heading_accuracy,
              altitude_m::float AS altitude_m, exif_gps_delta_m::float AS exif_gps_delta_m
         FROM plot_media WHERE media_id = $1`,
      [mediaId],
    );
    const m = rows[0]!;
    return { ...m, facing: m.heading_deg !== null ? dir8(m.heading_deg) : null, url: `/api/v1/media/${m.media_id}` };
  }

  async list(plotId: string) {
    const { rows } = await this.db.query<{ media_id: string }>(
      `SELECT media_id FROM plot_media WHERE plot_id = $1 ORDER BY captured_at`,
      [plotId],
    );
    return Promise.all(rows.map((r) => this.describe(r.media_id)));
  }

  /** Bytes of a photo, for its owner, an admin, or a signed-in viewer of an ACTIVE listing of the plot. */
  async read(actor: Actor, mediaId: string): Promise<Buffer> {
    if (!/^[0-9a-f-]{36}$/i.test(mediaId)) throw new ApiError(404, 'MEDIA_NOT_FOUND', 'Not found');
    const { rows } = await this.db.query(
      `SELECT m.s3_key, p.owner_user_id,
              EXISTS (SELECT 1 FROM listing_passes l WHERE l.plot_id = m.plot_id AND l.status = 'ACTIVE') AS listed
         FROM plot_media m JOIN plot_verifications p ON p.plot_id = m.plot_id WHERE m.media_id = $1`,
      [mediaId],
    );
    const m = rows[0];
    const own = m && (m.owner_user_id === actor.userId || actor.role === 'ADMIN');
    if (!m || !(own || m.listed)) throw new ApiError(404, 'MEDIA_NOT_FOUND', 'Not found');
    const buf = await this.storage.get(m.s3_key);
    if (!buf) throw new ApiError(404, 'MEDIA_NOT_FOUND', 'Not found');
    // Buyers and brokers get the watermarked image without embedded metadata (GPS, altitude, device time).
    return own ? buf : stripMetadata(buf);
  }
}

/** Downscale to 1600 px and burn a two-line footer into the photo. */
export async function watermark(image: Buffer, line: string, lineKn: string): Promise<Buffer> {
  registerAdKitFonts();
  const img = await loadImage(image);
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  const size = Math.max(12, Math.round(w / 60));
  const band = size * 3.2;
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fillRect(0, h - band, w, band);
  ctx.fillStyle = '#ffffff';
  ctx.font = font('en', 600, size);
  ctx.fillText(line, size * 0.6, h - band + size * 1.3, w - size * 1.2);
  ctx.font = font('kn', 400, size * 0.9);
  ctx.fillText(`${lineKn} · Geo-locked in-app photo`, size * 0.6, h - band + size * 2.6, w - size * 1.2);
  return canvas.toBuffer('image/jpeg', 85);
}
