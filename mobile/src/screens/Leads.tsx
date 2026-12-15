import { Pressable, Text } from 'react-native';
import { Body, Card, Chip, Row, Screen } from '../components/ui';
import { useApp } from '../lib/app';
import { useCachedGet } from '../lib/cache';
import { useT } from '../lib/i18n';

export function Leads() {
  const t = useT();
  const { go, back } = useApp();
  const leads = useCachedGet<{ leads: any[] }>('/api/v1/leads');
  return (
    <Screen title={t('leads')} onBack={back} testID="leads-screen">
      {leads.stale ? <Chip label={t('offline')} tone="saffron" /> : null}
      {(leads.data?.leads ?? []).map((l) => (
        <Pressable key={l.lead_id} onPress={() => go({ name: 'chat', id: l.lead_id })} testID="lead-row">
          <Card>
            <Row>
              <Text style={{ fontWeight: '700', flex: 1 }}>
                Sy. {l.survey_number}
                {l.hissa_number ? `/${l.hissa_number}` : ''} · {l.village} · {l.other_name ?? ''}
              </Text>
              <Chip label={l.my_side} tone="blue" />
              {l.unread ? <Chip label={`${l.unread}`} tone="red" testID="unread" /> : null}
            </Row>
            <Body muted>{l.last_message ?? ''}</Body>
            <Row>
              <Chip label={l.status} tone={l.status === 'VISIT_REQUESTED' ? 'saffron' : 'grey'} />
              {l.site_visit_on ? <Chip label={`${String(l.site_visit_on).slice(0, 10)} ${l.site_visit_slot ?? ''}`} tone="green" /> : null}
            </Row>
          </Card>
        </Pressable>
      ))}
      {!leads.loading && !(leads.data?.leads ?? []).length ? <Body muted>—</Body> : null}
    </Screen>
  );
}
