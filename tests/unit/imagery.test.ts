import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { imageryTiles } from '../../src/fieldpack/build.js';
import { imageryProviders, TileCache, tileUrl } from '../../src/fieldpack/imagery.js';

const jpeg = (n: number) => new Uint8Array(200).fill(n);

function fakeFetch(handler: (url: string) => Response | Promise<Response>) {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(String(url));
    return handler(String(url));
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('imagery providers and licences', () => {
  it('only offline-licensed sources may be cached into field packs', () => {
    const list = imageryProviders({ eoxCommercialLicense: false });
    const byId = Object.fromEntries(list.map((p) => [p.id, p]));
    expect(byId['s2cloudless-2016']).toMatchObject({ offline: true, online: true, license: 'CC BY 4.0' });
    expect(byId['s2cloudless-2016']!.attribution).toContain('EOX IT Services');
    expect(byId['esri-world-imagery']).toMatchObject({ offline: false, online: true });
    expect(byId['s2cloudless-2024']).toMatchObject({ offline: false, online: false });
    expect(imageryProviders({ eoxCommercialLicense: true }).find((p) => p.id === 's2cloudless-2024')).toMatchObject({ offline: true, online: true });
  });

  it('builds EOX and Esri URLs in {z}/{y}/{x} order and appends the Esri key', () => {
    const list = imageryProviders({ eoxCommercialLicense: false, esriApiKey: 'k1' });
    expect(tileUrl(list.find((p) => p.id === 's2cloudless-2016')!, 14, 11700, 7634)).toBe(
      'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/14/7634/11700.jpg',
    );
    expect(tileUrl(list.find((p) => p.id === 'esri-world-imagery')!, 17, 1, 2)).toBe(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/17/2/1?token=k1',
    );
  });
});

describe('TileCache', () => {
  it('downloads a tile once, then serves it from disk; missing tiles are null', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bp-tiles-'));
    const { f, calls } = fakeFetch((url) => (url.includes('/14/') ? new Response(jpeg(7)) : new Response('nope', { status: 404 })));
    const p = imageryProviders({ eoxCommercialLicense: false })[0]!;
    const cache = new TileCache(dir, f);
    expect((await cache.get(p, 14, 1, 2))?.[0]).toBe(7);
    expect((await cache.get(p, 14, 1, 2))?.[0]).toBe(7);
    expect(calls).toHaveLength(1);
    expect(await cache.get(p, 13, 1, 2)).toBeNull();
  });

  it('treats a network failure as a gap instead of failing the pack', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bp-tiles-'));
    const { f } = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    const cache = new TileCache(dir, f);
    expect(await cache.get(imageryProviders({ eoxCommercialLicense: false })[0]!, 14, 1, 2)).toBeNull();
  });
});

describe('pack imagery', () => {
  const bounds: [number, number, number, number] = [77.1, 12.14, 77.12, 12.16];

  it('caps zooms at the provider resolution and fills gaps with the DEV basemap', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bp-tiles-'));
    // Serve real tiles only at z14; z15 has a gap.
    const { f } = fakeFetch((url) => (url.includes('/g/14/') ? new Response(jpeg(9)) : new Response('', { status: 404 })));
    const provider = imageryProviders({ eoxCommercialLicense: false })[0]!;
    const out = await imageryTiles({}, bounds, 14, 18, { provider, cache: new TileCache(dir, f) });
    expect(out.maxZoom).toBe(15);
    expect(out.tiles.every((t) => t.z <= 15)).toBe(true);
    const z14 = out.tiles.filter((t) => t.z === 14);
    expect(z14.every((t) => t.data[0] === 9)).toBe(true);
    expect(out.fallback).toBe(out.tiles.length - z14.length);
  });

  it('renders the DEV basemap at every zoom when no provider is set', async () => {
    const out = await imageryTiles({}, bounds, 14, 15, { provider: null });
    expect(out.maxZoom).toBe(15);
    expect(out.fallback).toBe(out.tiles.length);
  });
});
