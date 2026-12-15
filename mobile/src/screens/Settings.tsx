import { useContext, useEffect, useState } from 'react';
import { Pressable, Switch, Text } from 'react-native';
import { Body, Btn, Card, Chip, COLORS, H2, Row, Screen } from '../components/ui';
import { useApp } from '../lib/app';
import { LangContext, useT } from '../lib/i18n';
import { DEFAULT_SETTINGS, discard, getSettings, retryFailed, useSyncState, type Settings as S } from '../lib/sync';
import { openVault } from '../storage/vault';

export function Settings() {
  const t = useT();
  const { back, signOut } = useApp();
  const { lang, setLang } = useContext(LangContext);
  const sync = useSyncState();
  const [s, setS] = useState<S>(DEFAULT_SETTINGS);
  const [encrypted, setEncrypted] = useState<boolean | null>(null);
  useEffect(() => {
    getSettings().then(setS);
    openVault().then((v) => setEncrypted(v.encrypted));
  }, []);
  const save = async (next: S) => {
    setS(next);
    await (await openVault()).kvSet('settings', next);
  };
  return (
    <Screen title={t('settings')} onBack={back} testID="settings-screen">
      <Card>
        <Row style={{ justifyContent: 'space-between' }}>
          <Text style={{ fontSize: 16 }}>{t('wifi_only')}</Text>
          <Switch value={s.wifiOnly} onValueChange={(v) => save({ ...s, wifiOnly: v })} testID="wifi-only" />
        </Row>
        <Chip label={encrypted ? `🔐 ${t('outbox_encrypted')}` : t('outbox_not_encrypted')} tone={encrypted ? 'green' : 'red'} testID="vault-status" />
      </Card>
      <Card>
        <Pressable onPress={() => setLang(lang === 'en' ? 'kn' : 'en')} testID="settings-lang" accessibilityRole="button">
          <Text style={{ fontSize: 16, color: COLORS.green, fontWeight: '700' }}>🌐 {t('language')}</Text>
        </Pressable>
      </Card>
      {sync.failed.length ? (
        <Card testID="failed-items">
          <H2>{t('failed')}</H2>
          {sync.failed.map((f) => (
            <Row key={f.id}>
              <Body style={{ flex: 1 }}>
                {f.kind}: {f.last_error}
              </Body>
              <Btn kind="secondary" label="✕" onPress={() => discard(f.id)} />
            </Row>
          ))}
          <Btn label={t('retry')} onPress={() => retryFailed()} />
        </Card>
      ) : null}
      <Btn kind="danger" label={t('sign_out')} onPress={signOut} testID="sign-out" />
    </Screen>
  );
}
