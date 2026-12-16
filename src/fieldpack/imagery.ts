import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * Satellite imagery sources.
 *
 * Offline field packs may only carry imagery whose licence allows caching and redistribution inside
 * our app. Sentinel-2 cloudless 2016 by EOX is CC BY 4.0, so it is the default. EOX's later yearly
 * mosaics are CC BY-NC-SA 4.0: commercial use needs an EOX commercial licence (EOX_COMMERCIAL_LICENSE).
 * Esri World Imagery may be streamed online with attribution but must not be harvested into offline
 * packs (Esri terms), so it is online-only here.
 */
export interface ImageryProvider {
  id: string;
  name: string;
  /** XYZ template with {z} {x} {y}. */
  url: string;
  /** Highest zoom with real detail; maps over-zoom beyond it. */
  maxZoom: number;
  attribution: string;
  license: string;
  /** May be cached into offline .fieldpack archives. */
  offline: boolean;
  /** May be streamed by the app while online. */
  online: boolean;
}

const EOX_ATTR = (years: string) =>
  `Sentinel-2 cloudless - https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data ${years})`;

export function imageryProviders(opts: { eoxCommercialLicense: boolean; esriApiKey?: string; customUrl?: string; customAttribution?: string }): ImageryProvider[] {
  const esriToken = opts.esriApiKey ? `?token=${encodeURIComponent(opts.esriApiKey)}` : '';
  const list: ImageryProvider[] = [
    {
      id: 's2cloudless-2016',
      name: 'Sentinel-2 cloudless 2016',
      url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg',
      maxZoom: 15,
      attribution: EOX_ATTR('2016 & 2017'),
      license: 'CC BY 4.0',
      offline: true,
      online: true,
    },
    {
      id: 's2cloudless-2024',
      name: 'Sentinel-2 cloudless 2024',
      url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg',
      maxZoom: 15,
      attribution: EOX_ATTR('2024'),
      license: opts.eoxCommercialLicense ? 'EOX Commercial Attribution-RestrictedUse' : 'CC BY-NC-SA 4.0 (non-commercial)',
      offline: opts.eoxCommercialLicense,
      online: opts.eoxCommercialLicense,
    },
    {
      id: 'esri-world-imagery',
      name: 'Esri World Imagery',
      url: `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}${esriToken}`,
      maxZoom: 19,
      attribution: 'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
      license: 'Esri terms of use (online display only)',
      offline: false,
      online: true,
    },
  ];
  if (opts.customUrl) {
    list.push({
      id: 'custom',
      name: 'Custom imagery',
      url: opts.customUrl,
      maxZoom: 18,
      attribution: opts.customAttribution || 'Custom imagery',
      license: 'Configured by operator',
      offline: true,
      online: true,
    });
  }
  return list;
}

export const DEV_BASEMAP = 'dev-basemap';

export function tileUrl(p: ImageryProvider, z: number, x: number, y: number) {
  return p.url.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
}

/**
 * Fetches imagery tiles once and keeps them on disk, so building many packs for one district costs the
 * provider one download per tile. A few requests run at a time, with a plain identifying User-Agent.
 */
export class TileCache {
  constructor(
    private dir: string,
    private fetchImpl: typeof fetch = fetch,
    private concurrency = 6,
  ) {}

  private path(p: ImageryProvider, z: number, x: number, y: number) {
    return join(this.dir, p.id, String(z), String(x), `${y}.jpg`);
  }

  /** null = the provider has no tile there (outside coverage) or could not be reached. */
  async get(p: ImageryProvider, z: number, x: number, y: number): Promise<Uint8Array | null> {
    const file = this.path(p, z, x, y);
    try {
      return new Uint8Array(await readFile(file));
    } catch {
      /* not cached yet */
    }
    try {
      const res = await this.fetchImpl(tileUrl(p, z, x, y), {
        headers: { 'User-Agent': 'BhoomiProof-fieldpack/1.0' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return null;
      const data = new Uint8Array(await res.arrayBuffer());
      if (data.byteLength < 100) return null;
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, data);
      return data;
    } catch {
      return null;
    }
  }

  async getMany(p: ImageryProvider, keys: { z: number; x: number; y: number }[]) {
    const out = new Array<Uint8Array | null>(keys.length);
    let next = 0;
    const worker = async () => {
      while (next < keys.length) {
        const i = next++;
        const k = keys[i]!;
        out[i] = await this.get(p, k.z, k.x, k.y);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, keys.length) }, worker));
    return out;
  }
}
