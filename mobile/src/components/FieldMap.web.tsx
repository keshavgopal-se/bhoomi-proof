import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { PMTiles, Protocol } from 'pmtiles';
import { useEffect, useRef } from 'react';
import { View } from 'react-native';
import { pmtilesSource } from '../lib/fieldpackStore';
import { useMapLayer } from '../lib/mapLayers';
import { buildStyle } from '../lib/mapStyle';
import { MapChrome } from './MapChrome';
import type { FieldMapProps } from './FieldMap.types';

// Metro cannot bundle maplibre's web worker; `npm run web:worker` copies it to public/ (served at /app/).
maplibregl.setWorkerUrl('/app/maplibre-gl-worker.mjs');
// Start the workers now, while online, and keep them for the session so maps still draw after the
// connection drops (the web build has no service worker; the Android/iOS app is fully offline).
maplibregl.prewarm();

let protocol: Protocol | null = null;
function pmtilesProtocol() {
  if (!protocol) {
    protocol = new Protocol();
    maplibregl.addProtocol('pmtiles', protocol.tile);
  }
  return protocol;
}

declare global {
  interface Window {
    __bpMap?: maplibregl.Map;
  }
}

export default function FieldMap({ packId, overlay, center, zoom = 17, live, height = 320, testID = 'field-map', imageryAttribution }: FieldMapProps) {
  const ml = useMapLayer();
  const el = useRef<HTMLDivElement | null>(null);
  const map = useRef<maplibregl.Map | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let vectorUrl: string | undefined;
      let imageryUrl: string | undefined;
      if (packId) {
        const p = pmtilesProtocol();
        for (const name of ['tiles.pmtiles', 'imagery.pmtiles'] as const) {
          const src = await pmtilesSource(packId, name);
          const pm = new PMTiles(src as any);
          p.add(pm);
          if (name === 'tiles.pmtiles') vectorUrl = `pmtiles://${pm.source.getKey()}`;
          else imageryUrl = `pmtiles://${pm.source.getKey()}`;
        }
      }
      if (cancelled || !el.current) return;
      map.current?.remove();
      const m = new maplibregl.Map({
        container: el.current,
        style: buildStyle({ vectorUrl, imageryUrl, online: ml.active, overlay, live }),
        center,
        zoom,
        attributionControl: false,
      });
      m.addControl(new maplibregl.ScaleControl({ unit: 'metric' }));
      map.current = m;
      window.__bpMap = m;
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packId, overlay, ml.active?.id]);

  useEffect(() => {
    const m = map.current;
    const src = m?.getSource('live') as maplibregl.GeoJSONSource | undefined;
    if (src && live) src.setData(live);
  }, [live]);

  useEffect(() => () => map.current?.remove(), []);

  return (
    <View testID={testID} style={{ height, borderRadius: 12, overflow: 'hidden', backgroundColor: '#e8e4d8' }}>
      <div ref={el} style={{ width: '100%', height: '100%' }} />
      <MapChrome layers={ml.layers} active={ml.active} online={ml.online} onCycle={ml.cycle} packAttribution={packId ? imageryAttribution : undefined} />
    </View>
  );
}
