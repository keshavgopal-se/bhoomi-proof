import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { SyncBar } from '../components/SyncBar';
import { Body, Btn, Card, Chip, COLORS, Field, H2, Row, Screen } from '../components/ui';
import { useApp } from '../lib/app';
import { useCachedGet } from '../lib/cache';
import { useT } from '../lib/i18n';
import { useSyncState } from '../lib/sync';
import { openVault } from '../storage/vault';

interface PlotRow {
  plot_id: string;
  survey_number: string;
  hissa_number: string | null;
  village: string;
  village_kn: string | null;
  boundary_lock_status: string;
  overall_sync_status: string;
  records_source: string;
  pass: { status: string; short_code: string } | null;
  lead_count: number;
}

export function Home() {
  const t = useT();
  const { user, go } = useApp();
  const sync = useSyncState();
  const isBuyer = user.role === 'BUYER';
  const plots = useCachedGet<{ plots: PlotRow[] }>(isBuyer ? null : '/api/v1/plots', [sync.pending, sync.lastRun]);
  const [queued, setQueued] = useState<{ id: string; mode: string; survey?: string }[]>([]);
  const [code, setCode] = useState('');

  useEffect(() => {
    (async () => {
      const items = await (await openVault()).list();
      setQueued(items.filter((i) => i.kind === 'SUBMIT_PLOT').map((i) => ({ id: i.payload.client_capture_uuid, mode: i.payload.capture_mode, survey: i.payload.survey_no })));
    })();
  }, [sync.pending, sync.lastRun]);

  return (
    <View style={{ flex: 1 }}>
      <SyncBar />
      <Screen
        title={t('app_name')}
        testID="home-screen"
        right={
          <Pressable onPress={() => go({ name: 'settings' })} testID="open-settings" accessibilityRole="button" accessibilityLabel={t('settings')}>
            <Text style={{ color: '#fff', fontSize: 20 }}>⚙︎</Text>
          </Pressable>
        }
      >
        <Body muted>
          {user.full_name ?? ''} · {t(`role_${user.role === 'ADMIN' ? 'OWNER' : user.role}`)} · {user.phone_masked}
        </Body>
        {!isBuyer ? <Btn label={`📍  ${t('new_capture')}`} onPress={() => go({ name: 'capture' })} testID="new-capture" /> : null}
        <Row>
          <View style={{ flex: 1 }}>
            <Btn kind="secondary" label={t('field_packs')} onPress={() => go({ name: 'packs' })} testID="open-packs" />
          </View>
          <View style={{ flex: 1 }}>
            <Btn kind="secondary" label={t('leads')} onPress={() => go({ name: 'leads' })} testID="open-leads" />
          </View>
        </Row>
        <Card>
          <H2>{t('open_listing')}</H2>
          <Row>
            <View style={{ flex: 1 }}>
              <Field label={t('enter_code')} value={code} onChangeText={(v) => setCode(v.trim())} autoCapitalize="none" testID="listing-code" />
            </View>
            <Btn label={t('open')} onPress={() => go({ name: 'listing', id: code })} disabled={code.length < 6} testID="open-listing" />
          </Row>
        </Card>
        {!isBuyer ? (
          <>
            <H2>{t('my_plots')}</H2>
            {plots.stale ? <Chip label={t('offline')} tone="saffron" /> : null}
            {queued.map((q) => (
              <Pressable key={q.id} onPress={() => go({ name: 'plot', id: `c:${q.id}` })} testID="queued-capture">
                <Card style={{ borderLeftWidth: 4, borderLeftColor: COLORS.saffron }}>
                  <Row>
                    <Text style={{ fontWeight: '700', flex: 1 }}>{q.survey ? `Sy. ${q.survey}` : t(q.mode === 'SINGLE_POINT' ? 'pin' : 'walk')}</Text>
                    <Chip label={t('pending_n', { n: 1 })} tone="saffron" />
                  </Row>
                </Card>
              </Pressable>
            ))}
            {(plots.data?.plots ?? []).map((p) => (
              <Pressable key={p.plot_id} onPress={() => go({ name: 'plot', id: p.plot_id })} testID={`plot-${p.survey_number}${p.hissa_number ? '-' + p.hissa_number : ''}`}>
                <Card>
                  <Row>
                    <Text style={{ fontWeight: '700', fontSize: 16, flex: 1 }}>
                      Sy. {p.survey_number}
                      {p.hissa_number ? `/${p.hissa_number}` : ''} · {p.village}
                    </Text>
                    <Chip label={p.overall_sync_status} tone={p.overall_sync_status === 'COMPLETE' ? 'green' : 'grey'} />
                  </Row>
                  <Row>
                    <Chip label={p.boundary_lock_status} tone={p.boundary_lock_status.startsWith('LOCKED') ? 'green' : 'red'} />
                    {p.pass ? <Chip label={`Pass ${p.pass.status} · ${p.pass.short_code}`} tone="blue" /> : null}
                    {p.lead_count ? <Chip label={`${t('leads_n')}: ${p.lead_count}`} tone="saffron" /> : null}
                  </Row>
                </Card>
              </Pressable>
            ))}
            {!queued.length && !(plots.data?.plots ?? []).length && !plots.loading ? <Body muted>{t('no_plots')}</Body> : null}
          </>
        ) : null}
      </Screen>
    </View>
  );
}
