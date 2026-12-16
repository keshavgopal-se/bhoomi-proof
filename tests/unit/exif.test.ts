import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { readGps, readTags, stripMetadata, withExif } from '../../src/media/exif.js';

const jpeg = () => {
  const c = createCanvas(64, 48);
  c.getContext('2d').fillRect(0, 0, 64, 48);
  return c.toBuffer('image/jpeg', 80);
};

describe('EXIF photo tags', () => {
  it('writes GPS (southern/western too), altitude, direction and time that standard readers understand', async () => {
    const out = withExif(jpeg(), { lat: -12.150123, lng: -77.105987, altitudeM: -3.2, accuracyM: 4.5, headingDeg: 359.9, headingTrueNorth: false, takenAt: new Date('2026-12-16T05:30:00Z'), description: 'Sy 483/2, Kollegal' });
    const t = await readTags(out);
    expect(t.latitude).toBeCloseTo(-12.150123, 6);
    expect(t.longitude).toBeCloseTo(-77.105987, 6);
    expect(Array.from(t.GPSAltitudeRef as Uint8Array)).toEqual([1]);
    expect(t.GPSAltitude).toBeCloseTo(3.2, 2);
    expect(t.GPSImgDirection).toBeCloseTo(359.9, 2);
    expect(t.GPSImgDirectionRef).toBe('M');
    expect(t.GPSHPositioningError).toBeCloseTo(4.5, 2);
    expect(t.Software).toBe('BhoomiProof');
    expect(t.ImageDescription).toBe('Sy 483/2, Kollegal');
    // Stored as IST wall time (11:00) with offset +05:30, so readers recover the exact instant.
    expect(t.OffsetTimeOriginal).toBe('+05:30');
    expect((t.DateTimeOriginal as Date).toISOString()).toBe('2026-12-16T05:30:00.000Z');
  });

  it('replaces existing metadata instead of stacking it, and strips it cleanly', async () => {
    const once = withExif(jpeg(), { lat: 12, lng: 77, takenAt: new Date(), description: 'a' });
    const twice = withExif(once, { lat: 13, lng: 78, takenAt: new Date(), description: 'b' });
    expect((await readGps(twice))!.lat).toBeCloseTo(13, 6);
    expect(twice.indexOf(Buffer.from('Exif\0\0', 'latin1'))).toBe(twice.lastIndexOf(Buffer.from('Exif\0\0', 'latin1')));
    const clean = stripMetadata(twice);
    expect(await readGps(clean)).toBeNull();
    expect(clean.equals(jpeg())).toBe(true);
  });

  it('ignores non-JPEG and corrupt input', async () => {
    expect(await readGps(Buffer.from('not an image'))).toBeNull();
    const b = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00]);
    expect(stripMetadata(b).length).toBe(b.length);
  });
});
