import { describe, expect, it } from 'vitest';
import { normaliseOutline, normalisePhone } from '../../src/services/publicService.js';
import { esc } from '../../src/web/publicPage.js';

describe('normalisePhone', () => {
  it.each([
    ['9876543210', '+919876543210'],
    ['+91 98765 43210', '+919876543210'],
    ['091-98765-43210', '+919876543210'],
    ['09876543210', '+919876543210'],
    ['919876543210', '+919876543210'],
  ])('%s -> %s', (raw, out) => expect(normalisePhone(raw)).toBe(out));
  it.each(['', '12345', '5876543210', '98765432101', 'abc'])('rejects %j', (raw) => expect(normalisePhone(raw)).toBeNull());
});

describe('normaliseOutline', () => {
  it('scales a projected ring into 0..100 keeping the aspect ratio and flipping y', () => {
    const ring = [[500000, 1340000], [500100, 1340000], [500100, 1340050], [500000, 1340050], [500000, 1340000]];
    expect(normaliseOutline(JSON.stringify({ type: 'Polygon', coordinates: [ring] }))).toEqual([[0, 50], [100, 50], [100, 0], [0, 0]]);
  });
  it('returns null without a polygon', () => {
    expect(normaliseOutline(null)).toBeNull();
    expect(normaliseOutline(JSON.stringify({ type: 'Point', coordinates: [1, 2] }))).toBeNull();
  });
});

describe('esc', () => {
  it('escapes HTML metacharacters', () => expect(esc(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;'));
});
