import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { OfflineBadge } from '../components/Badge';
import { Compass } from '../components/Compass';
import FieldMap from '../components/FieldMap';
import { Body, Card, Chip, H2, Row, Screen } from '../components/ui';
import { useApp } from '../lib/app';
import { readContents, listPacks } from '../lib/fieldpackStore';
import type { PackContents, PackMeta } from '../lib/fieldpackTypes';
import { useT } from '../lib/i18n';
import { liveFeatures } from '../lib/mapStyle';
import { useGps } from '../lib/useGps';
import { useHeading } from '../lib/useHeading';

/** Offline map from a downloaded pack, with the signed report's badge checked on the device. */
export function MapScreen({ id }: { id: string }) {
  const t = useT();
  const { back } = useApp();
  const gps = useGps();
  const heading = useHeading();
  const [meta, setMeta] = useState<PackMeta | null>(null);
  const [contents, setContents] = useState<PackContents | null>(null);
  useEffect(() => {
    (async () => {
      setMeta((await listPacks()).find((p) => p.id === id) ?? null);
      setContents(await readContents(id));
    })();
  }, [id]);
  if (!meta || !contents) return <Screen title={t('offline_map')} onBack={back}><Body muted>…</Body></Screen>;
  const report = contents.report;
  return (
    <Screen title={t('offline_map')} onBack={back} testID="map-screen">
      <Row>
        <Chip label={meta.manifest.kind === 'DISTRICT' ? meta.manifest.district! : 'Plot'} tone="blue" testID="map-kind" />
        <Chip label={`z${meta.manifest.vector_zooms[0]}-${meta.manifest.vector_zooms[1]}`} />
        <Chip label={meta.manifest.imagery_source} tone="saffron" />
      </Row>
      <FieldMap packId={id} overlay={contents.overlay} center={meta.manifest.center} zoom={meta.manifest.kind === 'PLOT' ? 17 : 13} live={liveFeatures({ me: gps.fix ? [gps.fix.lng, gps.fix.lat] : null })} height={420} testID="offline-map" imageryAttribution={meta.manifest.imagery_attribution} />
      <Row style={{ alignItems: 'center' }}>
        <Compass heading={heading} size={72} testID="map-compass" />
      </Row>
      {report ? (
        <Card testID="pack-report">
          <H2>Sy. {report.report?.en?.location?.survey ?? ''}</H2>
          {report.verification_jwt ? (
            <OfflineBadge jwt={report.verification_jwt} jwk={contents.keys?.keys?.[0]} snapshotSha256={report.snapshot_sha256} />
          ) : (
            <Chip label={t('preview_wm')} tone="red" />
          )}
          <Body muted>{report.report?.en?.verified_at_ist ?? ''}</Body>
        </Card>
      ) : null}
      <View />
    </Screen>
  );
}
