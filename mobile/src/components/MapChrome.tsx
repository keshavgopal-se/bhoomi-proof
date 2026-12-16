import { Pressable, Text, View } from 'react-native';
import type { MapLayer } from '../lib/mapLayers';

/** Layer switch and the attribution line every imagery source requires. */
export function MapChrome({ layers, active, online, onCycle, packAttribution }: { layers: MapLayer[]; active: MapLayer | null; online: boolean; onCycle: () => void; packAttribution?: string }) {
  const attribution = active?.attribution ?? packAttribution;
  return (
    <>
      {layers.length ? (
        <Pressable
          onPress={onCycle}
          testID="map-layer-toggle"
          accessibilityRole="button"
          accessibilityLabel="Change map layer"
          style={{ position: 'absolute', top: 8, right: 8, backgroundColor: 'rgba(255,255,255,0.92)', borderRadius: 16, paddingHorizontal: 10, paddingVertical: 5 }}
        >
          <Text style={{ fontSize: 12, fontWeight: '700', color: '#1f6b3a' }}>{active ? `🛰 ${active.name}` : online ? '🗺 Map' : '🗺 Offline'}</Text>
        </Pressable>
      ) : null}
      {attribution ? (
        <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(255,255,255,0.75)', paddingHorizontal: 6, paddingVertical: 2 }}>
          <Text testID="map-attribution" numberOfLines={2} style={{ fontSize: 9, color: '#333' }}>
            {attribution}
          </Text>
        </View>
      ) : null}
    </>
  );
}
