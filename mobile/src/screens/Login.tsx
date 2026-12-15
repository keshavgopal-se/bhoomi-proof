import { useContext, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Body, Btn, Card, Chip, COLORS, ErrorText, Field, Row, Screen } from '../components/ui';
import { ApiError, api } from '../lib/api';
import { LangContext, useT } from '../lib/i18n';
import type { User } from '../lib/app';

type Step = 'phone' | 'otp' | 'profile';

export function Login({ onSignedIn }: { onSignedIn: (token: string, user: User) => void }) {
  const t = useT();
  const { lang, setLang } = useContext(LangContext);
  const [step, setStep] = useState<Step>('phone');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  const [masked, setMasked] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<'OWNER' | 'BROKER' | 'BUYER'>('OWNER');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? `${e.message}${e.body?.attempts_left !== undefined ? ` (${e.body.attempts_left} left)` : ''}` : String(e));
    } finally {
      setBusy(false);
    }
  };

  const request = () =>
    run(async () => {
      const r = await api('/api/v1/auth/otp/request', { body: { phone } });
      setMasked(r.phone_masked);
      setHint(r.test_mode ? r.test_code_hint : null);
      setStep('otp');
    });

  const verify = (withProfile: boolean) =>
    run(async () => {
      try {
        const r = await api('/api/v1/auth/otp/verify', {
          body: { phone, code, ...(withProfile ? { role, full_name: name.trim() || undefined, preferred_lang: lang } : {}) },
        });
        onSignedIn(r.token, r.user);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'PROFILE_REQUIRED') {
          setStep('profile');
          return;
        }
        throw e;
      }
    });

  return (
    <Screen
      title={t('app_name')}
      testID="login-screen"
      right={
        <Pressable onPress={() => setLang(lang === 'en' ? 'kn' : 'en')} testID="lang-toggle" accessibilityRole="button">
          <Text style={{ color: '#fff', fontWeight: '700' }}>{t('language')}</Text>
        </Pressable>
      }
    >
      <View style={{ alignItems: 'center', paddingVertical: 18 }}>
        <Text style={{ fontSize: 38 }}>🌾</Text>
        <Text style={{ fontSize: 24, fontWeight: '800', color: COLORS.green }}>{t('app_name')}</Text>
        <Body muted>{t('tagline')}</Body>
      </View>
      <Card>
        {step === 'phone' ? (
          <>
            <Field label={t('phone')} value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholder="98450 12345" testID="phone" autoComplete="tel" />
            <Btn label={t('send_otp')} onPress={request} busy={busy} disabled={phone.replace(/\D/g, '').length < 10} testID="send-otp" />
          </>
        ) : null}
        {step === 'otp' ? (
          <>
            <Body muted>{masked}</Body>
            {hint ? <Chip label={t('test_otp_hint', { code: hint })} tone="saffron" testID="otp-hint" /> : null}
            <Field label={t('otp')} value={code} onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" testID="otp" autoComplete="one-time-code" />
            <Btn label={t('verify')} onPress={() => verify(false)} busy={busy} disabled={code.length !== 6} testID="verify-otp" />
          </>
        ) : null}
        {step === 'profile' ? (
          <>
            <Field label={t('your_name')} value={name} onChangeText={setName} testID="full-name" />
            <Body muted>{t('i_am')}</Body>
            <Row>
              {(['OWNER', 'BROKER', 'BUYER'] as const).map((r) => (
                <Pressable key={r} onPress={() => setRole(r)} testID={`role-${r}`} accessibilityRole="radio" accessibilityState={{ checked: role === r }}
                  style={{ paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10, borderWidth: 1.5, borderColor: role === r ? COLORS.green : '#d6d3c8', backgroundColor: role === r ? '#e3f1e7' : '#fff' }}>
                  <Text style={{ fontWeight: '600', color: COLORS.ink }}>{t(`role_${r}`)}</Text>
                </Pressable>
              ))}
            </Row>
            <Btn label={t('continue')} onPress={() => verify(true)} busy={busy} disabled={!name.trim()} testID="finish-profile" />
          </>
        ) : null}
        <ErrorText error={error} />
      </Card>
    </Screen>
  );
}
