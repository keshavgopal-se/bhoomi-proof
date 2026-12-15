import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { Body, Btn, Card, Chip, ErrorText, H2, Row, Screen } from '../components/ui';
import { ApiError } from '../lib/api';
import { useApp } from '../lib/app';
import { useCachedGet } from '../lib/cache';
import { downloadPack, invalidateParcelIndex } from '../lib/fieldpack';
import { deletePack, listPacks } from '../lib/fieldpackStore';
import type { PackMeta } from '../lib/fieldpackTypes';
import { useT } from '../lib/i18n';

export function Packs() {
  const t = useT();
  const { go, back } = useApp();
  const districts = useCachedGet<{ districts: { district: string; district_kn: string; parcels: number; dev_field_test: boolean }[] }>('/api/v1/fieldpacks/districts');
  const [packs, setPacks] = useState<PackMeta[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => listPacks().then(setPacks);
  useEffect(() => {
    void refresh();
  }, []);

  const get = async (district: string) => {
    setBusy(district);
    setError(null);
    try {
      await downloadPack({ district }, setStep);
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? `${e.code}: ${e.message}` : String(e));
    } finally {
      setBusy(null);
      setStep(null);
    }
  };

  return (
    <Screen title={t('field_packs')} onBack={back} testID="packs-screen">
      <Body muted>A field pack holds the cadastral map, roads, water bodies, imagery and the verification key for offline use in the field.</Body>
      <H2>{t('downloaded')}</H2>
      {packs.map((p) => (
        <Card key={p.id} testID="pack-row">
          <Row>
            <Text style={{ fontWeight: '700', flex: 1 }} testID="pack-name">
              {p.manifest.kind === 'DISTRICT' ? p.manifest.district : `Plot pack`}
            </Text>
            <Chip label={`${(p.byte_size / 1048576).toFixed(1)} MB`} />
            <Chip label={`${p.manifest.parcel_count} parcels`} tone="blue" />
          </Row>
          <Row>
            <View style={{ flex: 1 }}>
              <Btn label={t('offline_map')} onPress={() => go({ name: 'map', id: p.id })} testID="open-map" />
            </View>
            <Btn kind="secondary" label="🗑" onPress={async () => { await deletePack(p.id); invalidateParcelIndex(); await refresh(); }} testID="delete-pack" />
          </Row>
        </Card>
      ))}
      {!packs.length ? <Body muted>—</Body> : null}
      <H2>{t('districts')}</H2>
      {districts.stale ? <Chip label={t('offline')} tone="saffron" /> : null}
      {(districts.data?.districts ?? []).map((d) => (
        <Card key={d.district}>
          <Row>
            <Text style={{ fontWeight: '700', flex: 1 }}>
              {d.district} · {d.district_kn}
            </Text>
            <Chip label={`${d.parcels}`} />
            {d.dev_field_test ? <Chip label="DEV" tone="saffron" /> : null}
          </Row>
          <Btn label={busy === d.district ? `${step ?? ''}…` : t('download')} onPress={() => get(d.district)} busy={busy === d.district} disabled={!!busy} testID={`download-${d.district}`} />
        </Card>
      ))}
      <ErrorText error={error} />
    </Screen>
  );
}
