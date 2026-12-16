import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { OfflineBadge } from '../components/Badge';
import FieldMap from '../components/FieldMap';
import { Sides } from '../components/Sides';
import { ReportBody } from '../components/ReportBody';
import { Secure } from '../components/Secure';
import { SyncBar } from '../components/SyncBar';
import { Body, Btn, Card, Chip, ErrorText, H2, Row, Screen } from '../components/ui';
import { Watermark } from '../components/Watermark';
import { ApiError, api } from '../lib/api';
import { useApp } from '../lib/app';
import { useCachedGet } from '../lib/cache';
import { downloadPack } from '../lib/fieldpack';
import { bboxOf, polygonRings } from '../lib/geo';
import { useT } from '../lib/i18n';
import { liveFeatures } from '../lib/mapStyle';
import { useSyncState } from '../lib/sync';
import { openVault } from '../storage/vault';

export function Plot({ id }: { id: string }) {
  const t = useT();
  const { go, back } = useApp();
  const sync = useSyncState();
  const [plotId, setPlotId] = useState<string | null>(id.startsWith('c:') ? null : id);
  const [queued, setQueued] = useState<any>(null);

  // A capture saved offline has no plot_id until the outbox syncs it.
  useEffect(() => {
    if (plotId) return;
    (async () => {
      const v = await openVault();
      const cap = id.slice(2);
      const pid = await v.kvGet<string>(`capture:${cap}`);
      if (pid) setPlotId(pid);
      else setQueued((await v.list()).find((i) => i.id === cap)?.payload ?? null);
    })();
  }, [id, plotId, sync.pending, sync.lastRun]);

  if (!plotId) {
    return (
      <View style={{ flex: 1 }}>
        <SyncBar />
        <Screen title={t('status')} onBack={back} testID="plot-queued">
          <Card>
            <H2>{queued?.survey_no ? `Sy. ${queued.survey_no}` : t(queued?.capture_mode === 'SINGLE_POINT' ? 'pin' : 'walk')}</H2>
            <Chip label={t('saved_queued')} tone="saffron" testID="queued-note" />
            <Body muted>{queued?.walked_geojson ? t('points', { n: queued.walked_geojson.coordinates[0].length - 1 }) : ''}</Body>
          </Card>
          <Btn kind="secondary" label={t('add_photo')} onPress={() => go({ name: 'photo', id })} testID="add-photo" />
        </Screen>
      </View>
    );
  }
  return <PlotReport plotId={plotId} />;
}

function PlotReport({ plotId }: { plotId: string }) {
  const t = useT();
  const { go, back, user, config } = useApp();
  const rep = useCachedGet<any>(`/api/v1/plots/${plotId}/report`);
  const media = useCachedGet<{ media: { lat: number; lng: number; heading_deg: number | null }[] }>(`/api/v1/plots/${plotId}/media`);
  const photos = media.data?.media ?? [];
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const r = rep.data;

  // Poll while the government checks are still running.
  useEffect(() => {
    if (!r || r.overall_sync_status === 'COMPLETE') return;
    const h = setInterval(() => void rep.reload(), 4000);
    return () => clearInterval(h);
  }, [r?.overall_sync_status]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? `${e.code}: ${e.message}` : String(e));
    } finally {
      setBusy(null);
    }
  };

  const buyPass = () =>
    act('pass', async () => {
      const order = await api('/api/v1/passes/order', { body: { plot_id: plotId, tier_code: 'SINGLE_45D' } });
      if (config?.razorpay_mode !== 'live') {
        await api('/api/v1/dev/razorpay/mock-checkout', { body: { razorpay_order_id: order.razorpay_order_id, outcome: 'success' } });
      }
      await rep.reload();
    });

  const pack = () =>
    act('pack', async () => {
      const m = await downloadPack({ plotId }, (s) => setNote(s));
      setNote(null);
      go({ name: 'map', id: m.id });
    });

  const official = r?.gated?.boundary?.official_geom;
  const rings = polygonRings(official);
  const bb = rings.length ? bboxOf(rings.flat()) : null;
  const center: [number, number] | null = bb ? [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2] : null;
  const preview = r?.preview !== false;

  return (
    <View style={{ flex: 1 }}>
      <SyncBar />
      <Secure>
        <Screen title={t('status')} onBack={back} testID="plot-screen">
          {rep.stale ? <Chip label={t('offline')} tone="saffron" testID="stale" /> : null}
          <ErrorText error={rep.error} />
          {r ? (
            <View>
              {preview ? <Chip label={`⚠ ${t('preview_wm')}`} tone="red" testID="preview-chip" /> : null}
              {r.pass?.status === 'ACTIVE' ? <OfflineBadge jwt={r.pass.verification_jwt} jwk={r.jwk} /> : null}
              {center ? (
                <View style={{ marginVertical: 10 }}>
                  <FieldMap center={center} zoom={17} live={liveFeatures({ official, track: r.gated?.boundary?.walked_geom?.coordinates?.[0], photos })} height={240} testID="plot-map" />
                  {photos.length ? <Body muted testID="photo-pins">{t('photo_pins', { n: photos.length })}</Body> : null}
                </View>
              ) : null}
              <Sides ring={(r.gated?.boundary?.walked_geom?.coordinates?.[0] as any) ?? rings[0]?.[0]} testID="plot-sides" />
              <ReportBody r={r} />
              <Watermark strong={preview} lines={preview ? [t('preview_wm'), 'BhoomiProof', user.phone_masked] : ['BhoomiProof', user.phone_masked, new Date().toISOString().slice(0, 10)]} />
            </View>
          ) : null}
          {r ? (
            <Card>
              <Btn kind="secondary" label={`📷 ${t('add_photo')}`} onPress={() => go({ name: 'photo', id: plotId })} testID="add-photo" />
              <Btn kind="secondary" label={`📄 ${t('upload_docs')}`} onPress={() => go({ name: 'docs', id: plotId })} testID="open-docs" />
              <Btn kind="secondary" label={`🗺 ${t('download_pack')}`} onPress={pack} busy={busy === 'pack'} testID="plot-pack" />
              {note ? <Body muted>{note}…</Body> : null}
              {r.pass?.status === 'ACTIVE' ? (
                <>
                  <Body testID="pass-code">Listing code: {r.pass.short_code}</Body>
                  <Btn kind="secondary" label={`📈 ${t('analytics')}`} onPress={() => go({ name: 'analytics', id: plotId })} testID="open-analytics" />
                </>
              ) : r.pass_eligibility?.eligible ? (
                <Btn label={config?.razorpay_mode !== 'live' ? `${t('buy_pass')} · ${t('mock_pay')}` : t('buy_pass')} onPress={buyPass} busy={busy === 'pass'} testID="buy-pass" />
              ) : (
                <Body muted>{(r.pass_eligibility?.reasons ?? []).join(', ')}</Body>
              )}
              <ErrorText error={error} />
            </Card>
          ) : null}
          <Row>
            <Body muted>{r?.media?.length ? `📷 ${r.media.length}` : ''}</Body>
          </Row>
        </Screen>
      </Secure>
    </View>
  );
}
