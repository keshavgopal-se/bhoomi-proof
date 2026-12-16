import { useState } from 'react';
import { View } from 'react-native';
import { OfflineBadge } from '../components/Badge';
import FieldMap from '../components/FieldMap';
import { ReportBody } from '../components/ReportBody';
import { Secure } from '../components/Secure';
import { Body, Btn, Card, Chip, ErrorText, Field, H2, Screen } from '../components/ui';
import { Watermark } from '../components/Watermark';
import { ApiError, api } from '../lib/api';
import { useApp } from '../lib/app';
import { useCachedGet } from '../lib/cache';
import { bboxOf, polygonRings } from '../lib/geo';
import { useT } from '../lib/i18n';
import { liveFeatures } from '../lib/mapStyle';

/** Buyer's gated report (opened from the ad's QR / bhoomiproof://v/{code} deep link). */
export function Listing({ id }: { id: string }) {
  const t = useT();
  const { back, go, user } = useApp();
  const l = useCachedGet<any>(`/api/v1/listings/${id}?src=app`);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const r = l.data;

  const contact = async () => {
    setBusy(true);
    setError(null);
    try {
      const lead = await api(`/api/v1/listings/${id}/leads`, { body: { message: msg.trim() || undefined, source: 'app' } });
      go({ name: 'chat', id: lead.lead_id });
    } catch (e) {
      setError(e instanceof ApiError ? `${e.code}: ${e.message}` : String(e));
    } finally {
      setBusy(false);
    }
  };

  const official = r?.gated?.boundary?.official_geom;
  const rings = polygonRings(official);
  const bb = rings.length ? bboxOf(rings.flat()) : null;
  return (
    <Secure>
      <Screen title={`BhoomiProof · ${id}`} onBack={back} testID="listing-screen">
        {l.stale ? <Chip label={t('offline')} tone="saffron" testID="stale" /> : null}
        <ErrorText error={l.error} />
        {r && !r.gated ? <Card><H2>{r.status}</H2><Body muted>This listing is not active.</Body></Card> : null}
        {r?.gated ? (
          <View>
            <OfflineBadge jwt={r.verification_jwt} jwk={r.jwk} snapshotSha256={r.snapshot_sha256} />
            {bb ? (
              <View style={{ marginVertical: 10 }}>
                <FieldMap center={[(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2]} zoom={17} live={liveFeatures({ official })} height={240} testID="listing-map" />
              </View>
            ) : null}
            <ReportBody r={{ ...r, location: { ...r.location, survey: r.gated.survey } }} />
            <Body muted testID="disclaimer">{r.disclaimer?.[user.preferred_lang] ?? r.disclaimer?.en}</Body>
            <Watermark lines={['BhoomiProof', user.phone_masked, r.proof_id ?? '', `${new Date(Date.now() + 330 * 60000).toISOString().slice(0, 16).replace('T', ' ')} IST`]} />
          </View>
        ) : null}
        {r?.gated && !r.is_seller ? (
          <Card>
            <H2>{t('contact_seller')} · {r.seller_first_name ?? ''}</H2>
            {r.lead ? (
              <Btn label={t('leads')} onPress={() => go({ name: 'chat', id: r.lead.lead_id })} testID="open-chat" />
            ) : (
              <>
                <Field label={t('contact_seller')} value={msg} onChangeText={setMsg} multiline testID="lead-message" />
                <Btn label={t('send')} onPress={contact} busy={busy} testID="send-lead" />
              </>
            )}
            <ErrorText error={error} />
          </Card>
        ) : null}
      </Screen>
    </Secure>
  );
}
