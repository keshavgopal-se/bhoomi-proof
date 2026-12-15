import { useContext } from 'react';
import { Text, View } from 'react-native';
import { LangContext, useT } from '../lib/i18n';
import { Body, Card, Chip, COLORS, H2, Row } from './ui';

const tone = (v: string | null | undefined): 'green' | 'red' | 'saffron' | 'grey' => {
  if (!v) return 'grey';
  if (/^(CLEAR|NIL|MATCHED|LOCKED|HAS_ACCESS|OUTSIDE|NOT_APPLICABLE|NO_|GOOD|VERIFIED|true)/.test(v)) return 'green';
  if (/(HIGH_RISK|BLOCKED|MISMATCH|INSIDE|LANDLOCKED|NO_ROAD|ENCUMBRANCE)/.test(v)) return 'red';
  return 'saffron';
};

function Line({ k, v, testID }: { k: string; v: string | null | undefined; testID?: string }) {
  return (
    <Row style={{ justifyContent: 'space-between' }}>
      <Text style={{ color: COLORS.grey, fontSize: 13, flex: 1 }}>{k}</Text>
      <Chip label={v ?? '—'} tone={tone(v)} testID={testID} />
    </Row>
  );
}

/** Report sections shared by the seller's own report and the buyer's gated listing. */
export function ReportBody({ r }: { r: any }) {
  const t = useT();
  const { lang } = useContext(LangContext);
  const loc = r.location ?? {};
  const village = lang === 'kn' && loc.village_kn ? loc.village_kn : loc.village;
  const flags = r.flags ?? r.gated?.flags ?? {};
  const rtc = r.gated?.bhoomi?.rtc;
  const ec = r.gated?.kaveri;
  return (
    <View style={{ gap: 12 }}>
      <Card testID="report-location">
        <Text style={{ fontSize: 20, fontWeight: '800', color: COLORS.ink }} testID="report-survey">
          Sy. {r.location?.survey ?? r.gated?.survey}
        </Text>
        <Body>
          {village}, {lang === 'kn' && loc.taluk_kn ? loc.taluk_kn : loc.taluk}, {lang === 'kn' && loc.district_kn ? loc.district_kn : loc.district}
        </Body>
        <Row>
          {r.boundary?.lock_status || r.gated?.boundary_lock_status ? <Chip label={r.boundary?.lock_status ?? r.gated?.boundary_lock_status} tone={tone(r.boundary?.lock_status ?? r.gated?.boundary_lock_status)} testID="lock-status" /> : null}
          {r.overall_sync_status ? <Chip label={r.overall_sync_status} tone={r.overall_sync_status === 'COMPLETE' ? 'green' : 'grey'} testID="sync-status" /> : null}
          {(r.records_source ?? r.gated?.records_source) ? <Chip label={`${t('records_source')}: ${r.records_source ?? r.gated?.records_source}`} tone="blue" testID="records-source" /> : null}
          {(r.ec_years_covered ?? r.gated?.ec_years_covered) >= 30 ? <Chip label={`🏅 ${t('ec_badge')}`} tone="green" testID="ec30-badge" /> : null}
        </Row>
        {r.boundary?.disclosure ? <Body muted>{r.boundary.disclosure}</Body> : null}
        {r.verified_at_ist ? <Body muted>Verified {r.verified_at_ist}</Body> : null}
      </Card>
      <Card testID="report-flags">
        <H2>Checks</H2>
        {r.area_check ? <Line k="Area (RTC vs map vs walk)" v={r.area_check.flag} testID="flag-area" /> : null}
        <Line k="Land class" v={flags.land_classification} />
        <Line k="PTCL / grant land" v={flags.ptcl_grant_flag} testID="flag-ptcl" />
        <Line k="Encumbrance (EC)" v={flags.ec_status} testID="flag-ec" />
        <Line k="Road access" v={flags.road_access_flag} />
        <Line k="Lake / forest buffer" v={flags.eco_buffer_flag} />
        <Line k="Groundwater" v={flags.groundwater_rating} />
        <Line k="Owner e-KYC" v={flags.owner_kyc_verified === undefined ? undefined : String(flags.owner_kyc_verified)} />
      </Card>
      {rtc ? (
        <Card testID="report-rtc">
          <H2>RTC {rtc.year ?? ''}</H2>
          {(rtc.khatedars ?? []).map((k: any, i: number) => (
            <Body key={i}>
              {lang === 'kn' && k.name_kn ? k.name_kn : k.name_en} · Khata {k.khata_no} · {k.extent_acre_gunta ?? ''}
            </Body>
          ))}
          {rtc.col9_rights_liabilities ? <Body muted>Col 9: {rtc.col9_rights_liabilities}</Body> : null}
          <Body muted>Source: {rtc.source}</Body>
        </Card>
      ) : null}
      {ec ? (
        <Card testID="report-ec">
          <H2>EC {ec.period_years ? `· ${ec.period_years} yrs` : ''}</H2>
          {(ec.transactions ?? []).slice(0, 6).map((tx: any, i: number) => (
            <Body key={i}>
              {tx.date ?? tx.registered_on ?? ''} · {tx.type ?? tx.nature ?? ''} · {tx.status ?? ''}
            </Body>
          ))}
          <Body muted>Source: {ec.source}</Body>
        </Card>
      ) : null}
    </View>
  );
}
