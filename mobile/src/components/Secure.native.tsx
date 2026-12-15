import * as ScreenCapture from 'expo-screen-capture';
import { useEffect, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { useT } from '../lib/i18n';

/** Android FLAG_SECURE (screenshots, recordings and the recents thumbnail are blank); iOS 13+ blocks screenshots. */
export function Secure({ children }: { children: ReactNode }) {
  const t = useT();
  ScreenCapture.usePreventScreenCapture('report');
  useEffect(() => {
    ScreenCapture.enableAppSwitcherProtectionAsync(0.9).catch(() => {});
    return () => {
      ScreenCapture.disableAppSwitcherProtectionAsync().catch(() => {});
    };
  }, []);
  return (
    <View style={{ flex: 1 }}>
      <Text style={{ fontSize: 11, color: '#6b7280', textAlign: 'center', paddingVertical: 4 }} testID="secure-note">
        🔒 {t('screenshot_blocked')}
      </Text>
      {children}
    </View>
  );
}
