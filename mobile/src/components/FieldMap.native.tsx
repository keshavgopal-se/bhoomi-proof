import { Camera, GeoJSONSource, Layer, Map } from '@maplibre/maplibre-react-native';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { pmtilesSource } from '../lib/fieldpackStore';
import { useMapLayer } from '../lib/mapLayers';
import { buildStyle } from '../lib/mapStyle';
import { MapChrome } from './MapChrome';
import type { FieldMapProps } from './FieldMap.types';

export default function FieldMap({ packId, overlay, center, zoom = 17, live, height = 320, testID = 'field-map', imageryAttribution }: FieldMapProps) {
  const ml = useMapLayer();
  const [style, setStyle] = useState<any>(null);
  useEffect(() => {
    (async () => {
      const vectorUrl = packId ? await pmtilesSource(packId, 'tiles.pmtiles') : undefined;
      const imageryUrl = packId ? await pmtilesSource(packId, 'imagery.pmtiles') : undefined;
      // Live layers are drawn as React children below so the style is not rebuilt on every GPS fix.
      const s = buildStyle({ vectorUrl: vectorUrl as string, imageryUrl: imageryUrl as string, online: ml.active, overlay });
      s.layers = s.layers.filter((l: any) => l.source !== 'live');
      delete s.sources.live;
      setStyle(s);
    })();
  }, [packId, overlay, ml.active?.id]);
  if (!style) return <View testID={testID} style={{ height, borderRadius: 12, backgroundColor: '#e8e4d8' }} />;
  return (
    <View testID={testID} style={{ height, borderRadius: 12, overflow: 'hidden' }}>
      <Map style={{ flex: 1 }} mapStyle={style} attribution={false} logo={false}>
        <Camera initialViewState={{ center, zoom }} />
        <GeoJSONSource id="live" data={live ?? { type: 'FeatureCollection', features: [] }}>
          <Layer type="line" id="live-official" filter={['==', ['get', 'kind'], 'official']} paint={{ 'line-color': '#ffd400', 'line-width': 3 }} />
          <Layer type="line" id="live-track" filter={['==', ['get', 'kind'], 'track']} paint={{ 'line-color': '#00e5ff', 'line-width': 3 }} />
          <Layer type="line" id="live-photo-dir" filter={['==', ['get', 'kind'], 'photo-dir']} paint={{ 'line-color': '#ff4fa3', 'line-width': 3 }} />
          <Layer type="circle" id="live-photo" filter={['==', ['get', 'kind'], 'photo']} paint={{ 'circle-radius': 6, 'circle-color': '#ff4fa3', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 }} />
          <Layer type="circle" id="live-pin" filter={['==', ['get', 'kind'], 'pin']} paint={{ 'circle-radius': 8, 'circle-color': '#e08a1e', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 }} />
          <Layer type="circle" id="live-me" filter={['==', ['get', 'kind'], 'me']} paint={{ 'circle-radius': 6, 'circle-color': '#2c6fb7', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 }} />
        </GeoJSONSource>
      </Map>
      <MapChrome layers={ml.layers} active={ml.active} online={ml.online} onCycle={ml.cycle} packAttribution={packId ? imageryAttribution : undefined} />
    </View>
  );
}
