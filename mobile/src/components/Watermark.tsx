import { StyleSheet, Text, View } from 'react-native';

/** Repeating diagonal watermark naming the viewer, so a photo of the screen is traceable. */
export function Watermark({ lines, strong }: { lines: string[]; strong?: boolean }) {
  const text = lines.join('  ·  ');
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} testID="watermark" accessibilityLabel={`Watermark: ${text}`}>
      <View style={{ position: 'absolute', top: -200, left: -200, right: -200, bottom: -200, transform: [{ rotate: '-28deg' }], justifyContent: 'space-around' }}>
        {Array.from({ length: 22 }, (_, i) => (
          <Text key={i} numberOfLines={1} style={{ fontSize: strong ? 20 : 14, fontWeight: '800', color: strong ? 'rgba(179,38,30,0.16)' : 'rgba(29,42,31,0.09)', marginLeft: (i % 2) * 90 }}>
            {`${text}    ${text}    ${text}`}
          </Text>
        ))}
      </View>
    </View>
  );
}
