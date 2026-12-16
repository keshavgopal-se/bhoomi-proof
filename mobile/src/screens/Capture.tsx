import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Compass } from '../components/Compass';
import FieldMap from '../components/FieldMap';
import { Sides } from '../components/Sides';
import { SyncBar } from '../components/SyncBar';
import { Body, Btn, Card, Chip, COLORS, ErrorText, Field, H2, Row, Screen } from '../components/ui';
import { useApp } from '../lib/app';
import { DRIFT_ALERT_M } from '../lib/config';
import { distanceToParcel, parcelAt, type CachedParcel } from '../lib/fieldpack';
import { listPacks } from '../lib/fieldpackStore';
import type { PackMeta } from '../lib/fieldpackTypes';
import { averageFix, closeRing, dir8, guntas, haversineM, ringAreaM2, simplify, type Fix, type LngLat } from '../lib/geo';
import { driftBuzz, tick } from '../lib/haptics';
import { useT } from '../lib/i18n';
import { liveFeatures } from '../lib/mapStyle';
import { enqueue } from '../lib/sync';
import { useGps } from '../lib/useGps';
import { useHeading } from '../lib/useHeading';
import { uuid } from '../lib/uuid';

type Mode = 'SINGLE_POINT' | 'PERIMETER_WALK';
const MAX_ACCURACY_M = 30;
const MIN_STEP_M = 1.5;

export function Capture() {
  const t = useT();
  const { go, back } = useApp();
  const gps = useGps();
  const heading = useHeading();
  const [mode, setMode] = useState<Mode>('PERIMETER_WALK');
  const [walking, setWalking] = useState(false);
  const [track, setTrack] = useState<LngLat[]>([]);
  const [pin, setPin] = useState<Fix | null>(null);
  const [survey, setSurvey] = useState('');
  const [consent, setConsent] = useState(false);
  const [here, setHere] = useState<{ parcel: CachedParcel; inside: boolean; distanceM: number } | null>(null);
  const [target, setTarget] = useState<CachedParcel | null>(null);
  const [drift, setDrift] = useState<number | null>(null);
  const [packs, setPacks] = useState<PackMeta[]>([]);
  const [error, setError] = useState<string | null>(null);
  const recent = useRef<Fix[]>([]);
  const lastBuzz = useRef(0);

  useEffect(() => {
    listPacks().then(setPacks);
  }, []);

  // Every GPS fix: offline parcel lookup, walk recording and the 5 m drift alarm.
  useEffect(
    () =>
      gps.onFix(async (f) => {
        recent.current = [...recent.current.slice(-9), f];
        const pt: LngLat = [f.lng, f.lat];
        const hit = await parcelAt(pt);
        setHere(hit);
        if (hit?.inside && !survey) setSurvey(hit.parcel.survey);
        if (!walking) return;
        if ((f.accuracy ?? 99) <= MAX_ACCURACY_M) {
          setTrack((tr) => {
            const last = tr[tr.length - 1];
            if (last && haversineM({ lng: last[0], lat: last[1] }, f) < MIN_STEP_M) return tr;
            tick();
            return [...tr, pt];
          });
        }
        const tgt = target ?? (hit?.inside ? hit.parcel : null);
        if (tgt && !target) setTarget(tgt);
        if (tgt) {
          const d = distanceToParcel(pt, tgt);
          setDrift(d);
          if (d > DRIFT_ALERT_M && Date.now() - lastBuzz.current > 3000) {
            lastBuzz.current = Date.now();
            driftBuzz();
          }
        }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [walking, target, survey],
  );

  const pack = useMemo(() => {
    const f = gps.fix;
    if (!f) return packs[0] ?? null;
    return packs.find((p) => f.lng >= p.manifest.bounds[0] && f.lng <= p.manifest.bounds[2] && f.lat >= p.manifest.bounds[1] && f.lat <= p.manifest.bounds[3]) ?? null;
  }, [packs, gps.fix?.lat ? Math.round(gps.fix.lat * 1000) : 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const areaG = track.length >= 3 ? guntas(ringAreaM2(closeRing(track))) : 0;
  const me: [number, number] | null = gps.fix ? [gps.fix.lng, gps.fix.lat] : null;
  const live = liveFeatures({
    track: walking || track.length ? closeRingIf(track, !walking) : [],
    pin: pin ? [pin.lng, pin.lat] : null,
    me,
    official: target ? { type: 'MultiPolygon', coordinates: target.rings } : here?.parcel ? { type: 'MultiPolygon', coordinates: here.parcel.rings } : null,
  });

  const canSave = consent && (mode === 'SINGLE_POINT' ? !!pin : !walking && track.length >= 4);

  const save = async () => {
    setError(null);
    const id = uuid();
    const body: Record<string, any> = { client_capture_uuid: id, capture_mode: mode, dpdp_consent: consent };
    if (survey.trim()) body.survey_no = survey.trim();
    if (mode === 'SINGLE_POINT') body.pin_point = { lat: pin!.lat, lng: pin!.lng, accuracy_m: Math.round((pin!.accuracy ?? 10) * 10) / 10 };
    else body.walked_geojson = { type: 'Polygon', coordinates: [closeRing(simplify(track, 0.5))] };
    try {
      await enqueue({ id, kind: 'SUBMIT_PLOT', payload: body, blob: null, depends_on: null });
      go({ name: 'plot', id: `c:${id}` });
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <SyncBar />
      <Screen title={t('new_capture')} onBack={back} testID="capture-screen">
        <Row>
          {(['PERIMETER_WALK', 'SINGLE_POINT'] as const).map((m) => (
            <Pressable key={m} onPress={() => !walking && setMode(m)} testID={`mode-${m}`} accessibilityRole="radio" accessibilityState={{ checked: mode === m }}
              style={{ flex: 1, padding: 12, borderRadius: 10, borderWidth: 1.5, borderColor: mode === m ? COLORS.green : '#d6d3c8', backgroundColor: mode === m ? '#e3f1e7' : '#fff', alignItems: 'center' }}>
              <Text style={{ fontWeight: '700' }}>{m === 'PERIMETER_WALK' ? `🚶 ${t('walk')}` : `📍 ${t('pin')}`}</Text>
            </Pressable>
          ))}
        </Row>
        <Body muted>{mode === 'PERIMETER_WALK' ? t('walk_help') : t('pin_help')}</Body>

        <Row style={{ alignItems: 'center' }}>
          <Compass heading={heading} />
          <Body muted style={{ flex: 1 }}>{heading.deg !== null ? t('facing', { d: t(`dir_${dir8(heading.deg)}` as any) }) : ''}</Body>
        </Row>
        {me ? <FieldMap packId={pack?.id} center={me} zoom={18} live={live} height={300} testID="capture-map" imageryAttribution={pack?.manifest.imagery_attribution} /> : null}

        <Row>
          <Chip testID="gps-accuracy" label={gps.fix ? t('gps_acc', { m: Math.round(gps.fix.accuracy ?? 0) }) : 'GPS…'} tone={(gps.fix?.accuracy ?? 99) <= 10 ? 'green' : 'saffron'} />
          {here?.inside ? <Chip testID="parcel-here" label={t('inside_parcel', { s: here.parcel.survey })} tone="blue" /> : null}
          {mode === 'PERIMETER_WALK' ? <Chip testID="walk-points" label={t('points', { n: track.length })} /> : null}
          {areaG ? <Chip testID="walk-area" label={t('area', { g: areaG.toFixed(1) })} /> : null}
        </Row>
        {!packs.length || (!pack && gps.fix) ? <Body muted testID="no-pack">{t('no_pack')}</Body> : null}
        {walking && drift !== null && drift > DRIFT_ALERT_M ? (
          <Card testID="drift-alert" style={{ backgroundColor: '#fbe3e1', borderColor: COLORS.red, borderWidth: 1.5 }}>
            <Text style={{ color: COLORS.red, fontWeight: '800', fontSize: 16 }}>📳 {t('drift_alert', { m: drift.toFixed(1) })}</Text>
          </Card>
        ) : null}
        <ErrorText error={gps.error} />

        {mode === 'PERIMETER_WALK' ? (
          walking ? (
            <Btn label={t('stop_walk')} kind="danger" onPress={() => setWalking(false)} testID="stop-walk" />
          ) : (
            <Btn label={t('start_walk')} onPress={() => { setTrack([]); setDrift(null); setTarget(null); setWalking(true); }} disabled={!gps.fix} testID="start-walk" />
          )
        ) : (
          <Btn label={pin ? `✓ ${pin.lat.toFixed(6)}, ${pin.lng.toFixed(6)}` : t('drop_pin')} onPress={() => setPin(averageFix(recent.current))} disabled={!gps.fix} testID="drop-pin" />
        )}

        {mode === 'PERIMETER_WALK' && !walking && track.length >= 4 ? <Sides ring={closeRing(track)} testID="walk-sides" /> : null}

        <Card>
          <H2>{t('survey_no')}</H2>
          <Field label={t('survey_no')} value={survey} onChangeText={setSurvey} testID="survey-no" autoCapitalize="none" />
          <Pressable onPress={() => setConsent(!consent)} testID="consent" accessibilityRole="checkbox" accessibilityState={{ checked: consent }} style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
            <Text style={{ fontSize: 20 }}>{consent ? '☑' : '☐'}</Text>
            <Text style={{ flex: 1, fontSize: 13, color: COLORS.ink }}>{t('consent')}</Text>
          </Pressable>
          <Btn label={t('save_offline')} onPress={save} disabled={!canSave} testID="save-capture" />
          <ErrorText error={error} />
        </Card>
      </Screen>
    </View>
  );
}

function closeRingIf(track: LngLat[], close: boolean) {
  return close && track.length > 2 ? closeRing(track) : track;
}
