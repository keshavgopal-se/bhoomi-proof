import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, type Db } from '../../src/db.js';

/**
 * PostGIS validate_plot_capture() edge cases, called directly in SQL.
 * Geometries come from the mock Kollegal layout (seeds/002): Survey 483/2 is the
 * 100m x 80m rectangle x 0..100, y 0..80 (metres, EPSG:32643 offsets).
 */
let db: Db;
beforeAll(() => {
  db = createPool(process.env.DATABASE_URL!);
});
afterAll(async () => {
  await db.end();
});

const OFFICIAL = `bp_mock_local_rect(0, 0, 100, 80)`;

async function pin(dx: number, dy: number, opts: { rtc?: number | null; unphodied?: boolean } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM validate_plot_capture('SINGLE_POINT', ${OFFICIAL}, NULL, bp_mock_local_point($1, $2), $3, $4)`,
    [dx, dy, opts.rtc ?? null, opts.unphodied ?? false],
  );
  return rows[0];
}

async function walk(x1: number, y1: number, x2: number, y2: number, opts: { rtc?: number | null; unphodied?: boolean } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM validate_plot_capture('PERIMETER_WALK', ${OFFICIAL}, bp_mock_local_rect($1, $2, $3, $4), NULL, $5, $6)`,
    [x1, y1, x2, y2, opts.rtc ?? null, opts.unphodied ?? false],
  );
  return rows[0];
}

describe('validate_plot_capture(): SINGLE_POINT', () => {
  it('LOCKED_SINGLE_POINT for a pin well inside the survey', async () => {
    expect(await pin(50, 40)).toMatchObject({ lock_status: 'LOCKED_SINGLE_POINT', overlap_ratio: 1, encroachment_sqm: 0 });
  });

  it('EDGE_AMBIGUOUS_PIN for a pin 2m inside the edge', async () => {
    expect(await pin(50, 2)).toMatchObject({ lock_status: 'EDGE_AMBIGUOUS_PIN', overlap_ratio: 1 });
  });

  it('5.0m boundary: 4.9m is ambiguous, 5.1m locks', async () => {
    expect((await pin(4.9, 40)).lock_status).toBe('EDGE_AMBIGUOUS_PIN');
    expect((await pin(5.1, 40)).lock_status).toBe('LOCKED_SINGLE_POINT');
  });

  it('EDGE_AMBIGUOUS_PIN for a pin 2m OUTSIDE the edge (blueprint draft wrongly returned LOCKED_SINGLE_POINT)', async () => {
    expect(await pin(102, 40)).toMatchObject({ lock_status: 'EDGE_AMBIGUOUS_PIN', overlap_ratio: 0 });
  });

  it('EDGE_AMBIGUOUS_PIN with zero overlap for a pin nowhere near the survey', async () => {
    expect(await pin(160, 40)).toMatchObject({ lock_status: 'EDGE_AMBIGUOUS_PIN', overlap_ratio: 0 });
  });

  it('PARTIAL_UNPHODIED_HISSA for an interior pin on an un-phodied survey', async () => {
    expect((await pin(50, 40, { unphodied: true })).lock_status).toBe('PARTIAL_UNPHODIED_HISSA');
  });

  it('edge guard outranks the un-phodied flag', async () => {
    expect((await pin(50, 1, { unphodied: true })).lock_status).toBe('EDGE_AMBIGUOUS_PIN');
  });

  it('computes RTC area variance (8000 m² polygon vs RTC)', async () => {
    expect((await pin(50, 40, { rtc: 8000 })).area_variance_pct).toBe(0);
    expect((await pin(50, 40, { rtc: 7600 })).area_variance_pct).toBeCloseTo(5.26, 2);
    expect((await pin(50, 40, { rtc: null })).area_variance_pct).toBeNull();
    expect((await pin(50, 40, { rtc: 0 })).area_variance_pct).toBeNull();
  });

  it('raises when the pin is missing', async () => {
    await expect(db.query(`SELECT * FROM validate_plot_capture('SINGLE_POINT', ${OFFICIAL}, NULL, NULL, NULL, false)`)).rejects.toThrow(
      /PIN_POINT_REQUIRED/,
    );
  });
});

describe('validate_plot_capture(): PERIMETER_WALK', () => {
  it('LOCKED_ALIGNED for a walk that traces the official polygon', async () => {
    const r = await walk(1, 1, 99, 79);
    expect(r).toMatchObject({ lock_status: 'LOCKED_ALIGNED', overlap_ratio: 1, encroachment_sqm: 0 });
  });

  it('LOCKED_ALIGNED when GPS drift stays inside the 5m canopy buffer', async () => {
    const r = await walk(-4, -4, 104, 84);
    expect(r.lock_status).toBe('LOCKED_ALIGNED');
    expect(r.encroachment_sqm).toBeLessThan(10); // only the rounded buffer corners
  });

  it('LOCKED_ALIGNED at ~9% spillover, BLOCKED_ENCROACHMENT at ~11%', async () => {
    // walked x 0..(105+s): spill = s*80 outside the buffer; ratio = s*80 / ((105+s)*80)
    const ok = await walk(0, 0, 115.4, 80); // 10.4/115.4 = 9.0%
    expect(ok.lock_status).toBe('LOCKED_ALIGNED');
    const blocked = await walk(0, 0, 118, 80); // 13/118 = 11.0%
    expect(blocked.lock_status).toBe('BLOCKED_ENCROACHMENT');
    expect(blocked.encroachment_sqm).toBeCloseTo(13 * 80, -1);
    expect(blocked.overlap_ratio).toBeCloseTo(105 / 118, 2);
  });

  it('BLOCKED_ENCROACHMENT for a walk spilling 25m into neighbour 484', async () => {
    const r = await walk(0, 0, 125, 80);
    expect(r.lock_status).toBe('BLOCKED_ENCROACHMENT');
    expect(r.encroachment_sqm).toBeCloseTo(1600, -1);
  });

  it('PARTIAL_UNPHODIED_HISSA for a clean walk on an un-phodied survey', async () => {
    expect((await walk(1, 1, 99, 79, { unphodied: true })).lock_status).toBe('PARTIAL_UNPHODIED_HISSA');
  });

  it('spillover block outranks the un-phodied flag', async () => {
    expect((await walk(0, 0, 125, 80, { unphodied: true })).lock_status).toBe('BLOCKED_ENCROACHMENT');
  });

  it('raises on a zero-area walk instead of silently returning LOCKED_ALIGNED', async () => {
    await expect(
      db.query(
        `SELECT * FROM validate_plot_capture('PERIMETER_WALK', ${OFFICIAL},
           ST_SetSRID(ST_MakePolygon(ST_MakeLine(ARRAY[bp_mock_local_point(0,0), bp_mock_local_point(50,0), bp_mock_local_point(100,0), bp_mock_local_point(0,0)])), 4326),
           NULL, NULL, false)`,
      ),
    ).rejects.toThrow(/WALKED_GEOM_ZERO_AREA/);
  });

  it('raises on a missing walk, missing official polygon or unknown capture mode', async () => {
    await expect(db.query(`SELECT * FROM validate_plot_capture('PERIMETER_WALK', ${OFFICIAL}, NULL, NULL, NULL, false)`)).rejects.toThrow(
      /WALKED_GEOM_REQUIRED/,
    );
    await expect(db.query(`SELECT * FROM validate_plot_capture('PERIMETER_WALK', NULL, ${OFFICIAL}, NULL, NULL, false)`)).rejects.toThrow(
      /OFFICIAL_GEOM_REQUIRED/,
    );
    await expect(db.query(`SELECT * FROM validate_plot_capture('DRONE', ${OFFICIAL}, ${OFFICIAL}, NULL, NULL, false)`)).rejects.toThrow(
      /INVALID_CAPTURE_MODE/,
    );
  });
});
