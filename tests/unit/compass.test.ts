import { describe, expect, it } from 'vitest';
import { bearingDeg, dir4, dir8, sidesOf, type LngLat } from '../../mobile/src/lib/geo.js';

// Seed plot 483/2 in Kollegal: a ~100 m x 80 m rectangle, corners SW, NW, NE, SE.
const SW: LngLat = [77.105, 12.15];
const NW: LngLat = [77.105006, 12.150723];
const NE: LngLat = [77.105924, 12.150716];
const SE: LngLat = [77.105919, 12.149993];

describe('compass directions', () => {
  it('maps bearings to 8 and 4 points', () => {
    expect([0, 44, 46, 90, 135, 180, 225, 270, 315, 359].map(dir8)).toEqual(['N', 'NE', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'N']);
    expect([-10, 50, 170, 260].map(dir4)).toEqual(['N', 'E', 'S', 'W']);
    expect(bearingDeg(SW, NW)).toBeGreaterThan(0);
    expect(bearingDeg(SW, NW)).toBeLessThan(1);
    expect(bearingDeg(SW, SE)).toBeCloseTo(90.4, 0);
  });
});

describe('boundary sides (chakbandi)', () => {
  const expectSides = (ring: LngLat[]) => {
    const sides = sidesOf(ring);
    expect(sides.map((s) => s.facing).sort()).toEqual(['E', 'N', 'S', 'W']);
    const len = Object.fromEntries(sides.map((s) => [s.facing, s.length_m]));
    expect(len.W).toBeCloseTo(80, 0);
    expect(len.E).toBeCloseTo(80, 0);
    expect(len.N).toBeCloseTo(100, 0);
    expect(len.S).toBeCloseTo(100, 0);
  };

  it('labels each side by the way it faces, for either walking direction', () => {
    expectSides([SW, NW, NE, SE, SW]); // clockwise
    expectSides([SW, SE, NE, NW, SW]); // counter-clockwise
  });

  it('merges a jittery GPS walk into four sides', () => {
    const walk: LngLat[] = [];
    const corners = [SW, NW, NE, SE, SW];
    let k = 0;
    for (let c = 0; c < 4; c++) {
      const [a, b] = [corners[c]!, corners[c + 1]!];
      for (let i = 0; i < 20; i++) {
        const f = i / 20;
        const jitter = ((k++ * 7919) % 11) / 11 - 0.5; // +-0.5 m-ish, deterministic
        walk.push([a[0] + (b[0] - a[0]) * f + jitter * 0.000005, a[1] + (b[1] - a[1]) * f + jitter * 0.000005]);
      }
    }
    expectSides([...walk, walk[0]!]);
  });

  it('returns nothing for too few points', () => {
    expect(sidesOf([SW, NW])).toEqual([]);
  });
});
