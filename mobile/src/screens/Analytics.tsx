import { Text, View } from 'react-native';
import { Card, Chip, COLORS, H2, Row, Screen } from '../components/ui';
import { useApp } from '../lib/app';
import { useCachedGet } from '../lib/cache';
import { useT } from '../lib/i18n';

export function Analytics({ id }: { id: string }) {
  const t = useT();
  const { back } = useApp();
  const a = useCachedGet<any>(`/api/v1/plots/${id}/analytics`);
  const d = a.data;
  const max = Math.max(1, ...(d?.daily ?? []).map((x: any) => x.views + x.leads));
  return (
    <Screen title={t('analytics')} onBack={back} testID="analytics-screen">
      {d ? (
        <>
          <Row>
            <Stat label={t('views')} value={d.totals.public_views + d.totals.app_listing_views} testID="stat-views" />
            <Stat label={t('leads_n')} value={d.totals.leads} testID="stat-leads" />
            <Stat label={t('visits')} value={d.totals.site_visit_requests} testID="stat-visits" />
          </Row>
          <Card>
            <H2>30 days</H2>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: 90, gap: 2 }}>
              {d.daily.map((x: any) => (
                <View key={x.day} style={{ flex: 1, height: `${((x.views + x.leads) / max) * 100}%`, minHeight: 1, backgroundColor: x.leads ? COLORS.saffron : COLORS.leaf, borderRadius: 2 }} />
              ))}
            </View>
          </Card>
          <Card>
            <H2>Sources</H2>
            <Row>
              {(d.by_source ?? []).map((r: { utm_source: string; n: number }) => (
                <Chip key={r.utm_source} label={`${r.utm_source}: ${r.n}`} tone="blue" />
              ))}
            </Row>
            <Text>Lead conversion: {d.lead_conversion_pct ?? 0}%</Text>
          </Card>
        </>
      ) : null}
    </Screen>
  );
}

function Stat({ label, value, testID }: { label: string; value: number; testID: string }) {
  return (
    <Card style={{ flex: 1, alignItems: 'center' }} testID={testID}>
      <Text style={{ fontSize: 26, fontWeight: '800', color: COLORS.green }}>{value ?? 0}</Text>
      <Text style={{ color: COLORS.grey, fontSize: 12 }}>{label}</Text>
    </Card>
  );
}
