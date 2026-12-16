import type { Overlay } from './fieldpackTypes';

export const COLORS = {
  ink: '#1d2a1f',
  green: '#1f6b3a',
  leaf: '#2f8f4e',
  sand: '#f4efe4',
  saffron: '#e08a1e',
  red: '#b3261e',
  blue: '#2c6fb7',
  grey: '#6b7280',
  card: '#ffffff',
};

const EMPTY = { type: 'FeatureCollection', features: [] };

/** One MapLibre style for web (maplibre-gl) and Android/iOS (MapLibre Native), fully offline. */
export function buildStyle(opts: { vectorUrl?: string; imageryUrl?: string; online?: { tiles: string[]; max_zoom: number; attribution: string } | null; overlay?: Overlay | null; live?: any }): any {
  const sources: Record<string, any> = {
    live: { type: 'geojson', data: opts.live ?? EMPTY },
  };
  const layers: any[] = [{ id: 'bg', type: 'background', paint: { 'background-color': '#e8e4d8' } }];
  if (opts.imageryUrl) {
    sources.imagery = { type: 'raster', url: opts.imageryUrl, tileSize: 256 };
    layers.push({ id: 'imagery', type: 'raster', source: 'imagery', paint: { 'raster-opacity': 0.85 } });
  }
  if (opts.online) {
    // Streamed satellite layer; drawn over the pack imagery while the phone is online.
    sources.online = { type: 'raster', tiles: opts.online.tiles, tileSize: 256, maxzoom: opts.online.max_zoom, attribution: opts.online.attribution };
    layers.push({ id: 'online-imagery', type: 'raster', source: 'online' });
  }
  const add = (src: string, layer?: string) => {
    const sl = (l: string) => (layer !== undefined ? { 'source-layer': l } : {});
    const s = (l: string) => (layer !== undefined ? src : `${src}-${l}`);
    layers.push(
      { id: 'water', type: 'fill', source: s('water'), ...sl('water'), paint: { 'fill-color': COLORS.blue, 'fill-opacity': 0.45 } },
      { id: 'eco', type: 'fill', source: s('eco_buffers'), ...sl('eco_buffers'), paint: { 'fill-color': COLORS.red, 'fill-opacity': 0.12 } },
      { id: 'parcels-fill', type: 'fill', source: s('parcels'), ...sl('parcels'), paint: { 'fill-color': '#fff7d6', 'fill-opacity': 0.12 } },
      { id: 'parcels-line', type: 'line', source: s('parcels'), ...sl('parcels'), paint: { 'line-color': '#f5d34a', 'line-width': 1.4 } },
      { id: 'roads', type: 'line', source: s('roads'), ...sl('roads'), paint: { 'line-color': '#ffffff', 'line-width': 3 } },
      { id: 'plot-buffer', type: 'line', source: s('plot'), ...sl('plot'), filter: ['==', ['get', 'role'], 'drift_buffer_5m'], paint: { 'line-color': COLORS.saffron, 'line-width': 1.5, 'line-dasharray': [2, 2] } },
      { id: 'plot-official', type: 'line', source: s('plot'), ...sl('plot'), filter: ['==', ['get', 'role'], 'official'], paint: { 'line-color': '#ffd400', 'line-width': 3 } },
      { id: 'plot-walked', type: 'line', source: s('plot'), ...sl('plot'), filter: ['==', ['get', 'role'], 'walked'], paint: { 'line-color': COLORS.leaf, 'line-width': 2 } },
    );
  };
  if (opts.vectorUrl) {
    sources.pack = { type: 'vector', url: opts.vectorUrl };
    add('pack', '');
  } else if (opts.overlay) {
    for (const l of ['water', 'eco_buffers', 'parcels', 'roads', 'plot'] as const) {
      sources[`ov-${l}`] = { type: 'geojson', data: opts.overlay.layers[l] ?? EMPTY };
    }
    add('ov');
  }
  layers.push(
    { id: 'live-track', type: 'line', source: 'live', filter: ['==', ['get', 'kind'], 'track'], paint: { 'line-color': '#00e5ff', 'line-width': 3 } },
    { id: 'live-official', type: 'line', source: 'live', filter: ['==', ['get', 'kind'], 'official'], paint: { 'line-color': '#ffd400', 'line-width': 3 } },
    { id: 'live-pin', type: 'circle', source: 'live', filter: ['==', ['get', 'kind'], 'pin'], paint: { 'circle-radius': 8, 'circle-color': COLORS.saffron, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } },
    { id: 'live-me', type: 'circle', source: 'live', filter: ['==', ['get', 'kind'], 'me'], paint: { 'circle-radius': 6, 'circle-color': COLORS.blue, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } },
  );
  return { version: 8, sources, layers };
}

export function liveFeatures(opts: { track?: [number, number][]; pin?: [number, number] | null; me?: [number, number] | null; official?: any }) {
  const features: any[] = [];
  if (opts.official) features.push({ type: 'Feature', geometry: opts.official, properties: { kind: 'official' } });
  if (opts.track && opts.track.length > 1) features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: opts.track }, properties: { kind: 'track' } });
  if (opts.pin) features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: opts.pin }, properties: { kind: 'pin' } });
  if (opts.me) features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: opts.me }, properties: { kind: 'me' } });
  return { type: 'FeatureCollection', features };
}
