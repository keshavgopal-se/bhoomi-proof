import { Text, View } from 'react-native';
import { sidesOf, type LngLat } from '../lib/geo';
import { useT } from '../lib/i18n';
import { Body, Card, COLORS, H2 } from './ui';

const ARROW = { N: '↑', E: '→', S: '↓', W: '←' } as const;

/** Chakbandi view: each side of a boundary with the direction it faces and its length. */
export function Sides({ ring, testID = 'sides' }: { ring: LngLat[] | null | undefined; testID?: string }) {
  const t = useT();
  const sides = ring ? sidesOf(ring) : [];
  if (sides.length < 3) return null;
  return (
    <Card testID={testID}>
      <H2>{t('sides_title')}</H2>
      <Body muted>{t('sides_help')}</Body>
      <View style={{ gap: 4, marginTop: 6 }}>
        {sides.map((s, i) => (
          <Text key={i} testID={`side-${s.facing}`} style={{ color: COLORS.ink, fontWeight: '600' }}>
            {ARROW[s.facing]} {t('side_len', { d: t(`dir_${s.facing}` as any), m: s.length_m.toFixed(1) })}
          </Text>
        ))}
      </View>
    </Card>
  );
}
