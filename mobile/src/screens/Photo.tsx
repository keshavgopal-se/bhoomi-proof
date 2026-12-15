import { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { PhotoCapture } from '../components/PhotoCapture';
import { SyncBar } from '../components/SyncBar';
import { Body, Card, Chip, COLORS, H2, Screen } from '../components/ui';
import { useApp } from '../lib/app';
import { parcelAt } from '../lib/fieldpack';
import { polygonRings, signedDistanceM, type LngLat } from '../lib/geo';
import { useT } from '../lib/i18n';
import { enqueue, useSyncState } from '../lib/sync';
import { useGps } from '../lib/useGps';
import { uuid } from '../lib/uuid';
import { openVault } from '../storage/vault';

const BUFFER_M = 5; // same as the server's MEDIA_BUFFER_M
const MAX_ACCURACY_M = 25;

/**
 * Geo-locked photo: the shutter only unlocks inside the plot (+5 m), checked on the device against
 * the official boundary (cached report, or the offline field pack for captures not yet synced).
 * The server re-checks and burns in the watermark.
 */
export function Photo({ id }: { id: string }) {
  const t = useT();
  const { back } = useApp();
  const gps = useGps();
  const sync = useSyncState();
  const [boundary, setBoundary] = useState<LngLat[][][] | null>(null);
  const [taken, setTaken] = useState(0);
  const isCapture = id.startsWith('c:');

  useEffect(() => {
    (async () => {
      const v = await openVault();
      const plotId = isCapture ? await v.kvGet<string>(`capture:${id.slice(2)}`) : id;
      if (plotId) {
        const rep = await v.kvGet<any>(`get:/api/v1/plots/${plotId}/report`);
        const rings = polygonRings(rep?.gated?.boundary?.official_geom);
        if (rings.length) return setBoundary(rings);
      }
      if (isCapture) {
        const item = (await v.list()).find((i) => i.id === id.slice(2));
        if (item?.payload.walked_geojson) return setBoundary([item.payload.walked_geojson.coordinates]);
      }
    })();
  }, [id, isCapture]);

  const [packParcel, setPackParcel] = useState<LngLat[][][] | null>(null);
  useEffect(() => {
    if (boundary || !gps.fix) return;
    parcelAt([gps.fix.lng, gps.fix.lat]).then((h) => h && setPackParcel(h.parcel.rings));
  }, [boundary, gps.fix?.lat, gps.fix?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  const rings = boundary ?? packParcel;
  const outsideM = useMemo(() => {
    if (!rings || !gps.fix) return null;
    return Math.max(0, Math.min(...rings.map((r) => signedDistanceM([gps.fix!.lng, gps.fix!.lat], r))));
  }, [rings, gps.fix]);
  const accOk = (gps.fix?.accuracy ?? 99) <= MAX_ACCURACY_M;
  const inside = outsideM !== null && outsideM <= BUFFER_M && accOk;

  const onPhoto = async (bytes: Uint8Array) => {
    const f = gps.fix!;
    const mediaId = uuid();
    const plotId = isCapture ? await (await openVault()).kvGet<string>(`capture:${id.slice(2)}`) : id;
    await enqueue({
      id: mediaId,
      kind: 'UPLOAD_PHOTO',
      payload: { plot_id: plotId, capture_uuid: isCapture ? id.slice(2) : null, client_media_uuid: mediaId, lat: f.lat, lng: f.lng, accuracy_m: f.accuracy ?? 10, captured_at: new Date().toISOString() },
      blob: bytes,
      depends_on: isCapture && !plotId ? id.slice(2) : null,
    });
    setTaken((n) => n + 1);
  };

  return (
    <View style={{ flex: 1 }}>
      <SyncBar />
      <Screen title={t('add_photo')} onBack={back} testID="photo-screen">
        <Card testID={inside ? 'geo-lock-open' : 'geo-lock-closed'} style={{ backgroundColor: inside ? '#e3f1e7' : '#fde9cf' }}>
          <Text style={{ fontWeight: '700', color: inside ? COLORS.green : COLORS.saffron }}>
            {outsideM === null ? 'GPS…' : inside ? `🔓 ${t('photo_ok')}` : accOk ? `🔒 ${t('photo_outside', { m: outsideM.toFixed(0) })}` : `🔒 ${t('gps_acc', { m: Math.round(gps.fix?.accuracy ?? 0) })}`}
          </Text>
        </Card>
        <PhotoCapture enabled={inside} label={`📷 ${t('take_photo')}`} onPhoto={onPhoto} />
        {taken ? <Chip label={`📷 ${taken} · ${t('pending_n', { n: sync.pending })}`} tone="saffron" testID="photos-queued" /> : null}
        <Card>
          <H2>{t('add_photo')}</H2>
          <Body muted>Max 5 photos per plot. Each photo is stamped with the survey number, village, time and GPS by the server.</Body>
        </Card>
      </Screen>
    </View>
  );
}
