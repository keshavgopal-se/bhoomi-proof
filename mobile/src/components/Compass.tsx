import { Platform, Pressable, Text, View } from 'react-native';
import { dir8 } from '../lib/geo';
import { needsCalibration, type Heading } from '../lib/headingTypes';
import { useT } from '../lib/i18n';
import { requestCompassPermission } from '../lib/useHeading';
import { COLORS } from './ui';

const LETTERS = [
  { k: 'N', deg: 0 },
  { k: 'E', deg: 90 },
  { k: 'S', deg: 180 },
  { k: 'W', deg: 270 },
] as const;

/**
 * Compass rose that turns with the phone: the letters stay pointing at the real directions and the
 * red marker at the top is where the phone is facing.
 */
export function Compass({ heading, size = 96, testID = 'compass' }: { heading: Heading; size?: number; testID?: string }) {
  const t = useT();
  const r = size / 2;
  const deg = heading.deg ?? 0;
  if (!heading.available) {
    return (
      <View testID={`${testID}-unavailable`} style={{ padding: 8, borderRadius: 10, backgroundColor: '#f1efe8' }}>
        <Text style={{ fontSize: 12, color: COLORS.grey }}>🧭 {t('compass_none')}</Text>
      </View>
    );
  }
  return (
    <View testID={testID} style={{ alignItems: 'center', gap: 4 }} accessibilityLabel={heading.deg === null ? 'Compass' : `Facing ${t(`dir_${dir8(deg)}` as any)}, ${Math.round(deg)} degrees`}>
      <View style={{ width: size, height: size + 10 }}>
        <View style={{ position: 'absolute', top: 10, width: size, height: size, borderRadius: r, borderWidth: 2, borderColor: COLORS.green, backgroundColor: '#fff', transform: [{ rotate: `${-deg}deg` }] }}>
          {LETTERS.map((l) => {
            const a = (l.deg * Math.PI) / 180;
            const x = r + Math.sin(a) * (r - 13) - 8;
            const y = r - Math.cos(a) * (r - 13) - 9;
            return (
              <Text key={l.k} style={{ position: 'absolute', left: x, top: y, width: 16, textAlign: 'center', fontWeight: '800', fontSize: 13, color: l.k === 'N' ? COLORS.red : COLORS.ink, transform: [{ rotate: `${l.deg}deg` }] }}>
                {t(`dir_${l.k}` as any).slice(0, l.k.length === 1 ? 1 : 2)}
              </Text>
            );
          })}
        </View>
        <View style={{ position: 'absolute', left: r - 6, top: 0, width: 0, height: 0, borderLeftWidth: 6, borderRightWidth: 6, borderTopWidth: 12, borderTopColor: COLORS.red, borderLeftColor: 'transparent', borderRightColor: 'transparent' }} />
      </View>
      <Text testID={`${testID}-reading`} style={{ fontWeight: '800', color: COLORS.ink }}>
        {heading.deg === null ? '…' : `${t(`dir_${dir8(deg)}` as any)} ${Math.round(deg)}°`}
      </Text>
      {needsCalibration(heading) ? (
        <Text testID={`${testID}-calibrate`} style={{ fontSize: 11, color: COLORS.saffron, textAlign: 'center', maxWidth: 160 }}>
          ∞ {t('compass_calibrate')}
        </Text>
      ) : null}
      {Platform.OS === 'web' && heading.deg === null ? (
        <Pressable onPress={requestCompassPermission} testID={`${testID}-enable`}>
          <Text style={{ fontSize: 11, color: COLORS.blue }}>{t('compass_enable')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
