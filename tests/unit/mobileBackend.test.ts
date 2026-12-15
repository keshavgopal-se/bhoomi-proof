import { PMTiles, type Source } from 'pmtiles';
import { describe, expect, it } from 'vitest';
import { TileType, tileRange, writePmtiles } from '../../src/fieldpack/pmtilesWriter.js';
import { currentRtcYear, detectDocType, parseOfficialText, sameName, yearsBetween } from '../../src/officialDocs/parse.js';
import { ecFixture, rtcFixture } from '../../src/officialDocs/fixtures.js';
import { maskPhone, normaliseIndianMobile } from '../../src/services/authService.js';
import { anchorFor } from '../../src/spatial/devDynamicParcel.js';

const src = (buf: Uint8Array): Source => ({ getKey: () => 'm', getBytes: async (o, l) => ({ data: buf.slice(o, o + l).buffer }) });

describe('PMTiles v3 writer', () => {
  it('round-trips through the reference reader, including leaf directories and de-duplicated tiles', async () => {
    const tiles = [];
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    // Random lengths keep the directory incompressible enough to need leaf directories.
    for (let x = 0; x < 256; x++) {
      for (let y = 0; y < 256; y++) {
        tiles.push({ z: 8, x, y, data: y < 128 ? new Uint8Array([x, y, ...Array.from({ length: Math.floor(rnd() * 300) }, () => 1)]) : new Uint8Array([5, 5, 5]) });
      }
    }
    tiles.push({ z: 0, x: 0, y: 0, data: new Uint8Array([9, 9]) });
    const buf = writePmtiles({ tiles, tileType: TileType.PNG, tileCompression: 'none', bounds: [70, 8, 80, 18], metadata: { name: 't' } });
    const pm = new PMTiles(src(new Uint8Array(buf)));
    const h = await pm.getHeader();
    expect(h).toMatchObject({ minZoom: 0, maxZoom: 8, numAddressedTiles: 65537, clustered: true });
    expect(h.leafDirectoryLength).toBeGreaterThan(0);
    expect(Array.from(new Uint8Array((await pm.getZxy(8, 100, 5))!.data)).slice(0, 2)).toEqual([100, 5]);
    expect(Array.from(new Uint8Array((await pm.getZxy(8, 3, 200))!.data))).toEqual([5, 5, 5]);
    expect(Array.from(new Uint8Array((await pm.getZxy(0, 0, 0))!.data))).toEqual([9, 9]);
    expect(await pm.getZxy(9, 0, 0)).toBeUndefined();
    expect(await pm.getMetadata()).toEqual({ name: 't' });
  });

  it('computes the tile range of a bbox', () => {
    expect(tileRange([77.1, 12.14, 77.12, 12.16], 14)).toEqual({ minX: 11700, maxX: 11701, minY: 7634, maxY: 7635 });
  });
});

describe('official PDF text parsing (dev template)', () => {
  const now = new Date('2026-12-13T10:00:00Z');
  it('reads an i-RTC and an EC', () => {
    const f = rtcFixture(now);
    const rtc = parseOfficialText(['DEV', ...f.lines].join('\n'));
    expect(rtc).toMatchObject({ doc_type: 'RTC', year: '2026-27', village: 'Kollegal', survey_number: '483', hissa_number: '2', extent_acre_gunta: '1-39' });
    expect(rtc.doc_type === 'RTC' && rtc.khatedars[0]).toMatchObject({ name_en: 'Manjunatha bin Siddappa', khata_no: '212' });
    const ec = parseOfficialText(ecFixture(now, { active: true }).lines.join('\n'));
    expect(ec).toMatchObject({ doc_type: 'EC_FORM15' });
    expect(ec.doc_type === 'EC_FORM15' && ec.transactions.map((t) => t.status)).toEqual(['COMPLETED', 'ACTIVE']);
    expect(detectDocType('Document: Kaveri EC Form 16')).toBe('EC_FORM16');
    expect(() => parseOfficialText('hello')).toThrow(/which document/);
  });
  it('compares names loosely and counts years', () => {
    expect(sameName('Kollegala', 'KOLLEGAL')).toBe(true);
    expect(sameName('Chamarajanagara', 'Chamarajanagar')).toBe(true);
    expect(sameName('Mysuru', 'Kollegal')).toBe(false);
    expect(yearsBetween('1996-12-10', '2026-12-10')).toBe(30);
    expect(currentRtcYear(new Date('2027-03-31T12:00:00Z'))).toBe('2026-27');
    expect(currentRtcYear(new Date('2027-03-31T19:00:00Z'))).toBe('2027-28'); // already 1 April in IST
  });
});

describe('phone numbers and dev anchors', () => {
  it('normalises Indian mobiles', () => {
    for (const raw of ['9845012345', '+91 98450 12345', '098450-12345', '919845012345']) expect(normaliseIndianMobile(raw)).toBe('+919845012345');
    for (const raw of ['5845012345', '984501234', '+1 415 555 0100', '']) expect(normaliseIndianMobile(raw)).toBeNull();
    expect(maskPhone('+919845012345')).toBe('+91 ••••• 12345');
  });
  it('picks the Field Test village by distance', () => {
    expect(anchorFor({ lat: 13.05, lng: 77.6 }).village).toBe('Bengaluru Field Test');
    expect(anchorFor({ lat: 12.16, lng: 77.12 }).village).toBe('Kollegal Field Test');
    expect(anchorFor({ lat: 15.85, lng: 74.5 }).village).toBe('Karnataka Field Test');
  });
});
