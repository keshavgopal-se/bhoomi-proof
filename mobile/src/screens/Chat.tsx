import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { SyncBar } from '../components/SyncBar';
import { Body, Btn, Card, Chip, COLORS, ErrorText, Field, H2, Row, Screen } from '../components/ui';
import { ApiError, api } from '../lib/api';
import { useApp } from '../lib/app';
import { useCachedGet } from '../lib/cache';
import { useT } from '../lib/i18n';
import { enqueue, useSyncState } from '../lib/sync';
import { uuid } from '../lib/uuid';
import { openVault } from '../storage/vault';

/** HH:MM in India time, without relying on the device's time zone or Intl data. */
const istTime = (iso: string) => new Date(Date.parse(iso) + 330 * 60000).toISOString().slice(11, 16);

export function Chat({ id }: { id: string }) {
  const t = useT();
  const { back } = useApp();
  const sync = useSyncState();
  const thread = useCachedGet<any>(`/api/v1/leads/${id}/messages`, [sync.lastRun]);
  const [text, setText] = useState('');
  const [outgoing, setOutgoing] = useState<{ id: string; body: string }[]>([]);
  const [date, setDate] = useState(new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10));
  const [slot, setSlot] = useState<'MORNING' | 'AFTERNOON' | 'EVENING'>('MORNING');
  const [error, setError] = useState<string | null>(null);
  const [visit, setVisit] = useState<any>(null);

  useEffect(() => {
    const h = setInterval(() => void thread.reload(), 8000);
    return () => clearInterval(h);
  }, [thread.reload]); // eslint-disable-line react-hooks/exhaustive-deps

  // Messages still in the outbox.
  useEffect(() => {
    (async () => {
      const items = await (await openVault()).list();
      setOutgoing(items.filter((i) => i.kind === 'CHAT_MESSAGE' && i.payload.lead_id === id).map((i) => ({ id: i.id, body: i.payload.body })));
    })();
  }, [id, sync.pending, sync.lastRun]);

  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setText('');
    const mid = uuid();
    setOutgoing((o) => [...o, { id: mid, body }]);
    await enqueue({ id: mid, kind: 'CHAT_MESSAGE', payload: { lead_id: id, body }, blob: null, depends_on: null });
  };

  const requestVisit = async () => {
    setError(null);
    try {
      setVisit(await api(`/api/v1/leads/${id}/site-visit`, { body: { date, slot } }));
      await thread.reload();
    } catch (e) {
      setError(e instanceof ApiError ? `${e.code}: ${e.message}` : String(e));
    }
  };

  const d = thread.data;
  const sent = new Set((d?.messages ?? []).map((m: any) => m.body));
  return (
    <View style={{ flex: 1 }}>
      <SyncBar />
      <Screen title={t('leads')} onBack={back} testID="chat-screen">
        {d ? (
          <Row>
            <Chip label={d.status} tone="blue" testID="lead-status" />
            {d.site_visit_on ? <Chip label={`${String(d.site_visit_on).slice(0, 10)} · ${t(`slot_${d.site_visit_slot}` as any)}`} tone="green" testID="visit-chip" /> : null}
          </Row>
        ) : null}
        {(d?.messages ?? []).map((m: any) => (
          <View key={m.message_id} testID={m.mine ? 'msg-mine' : 'msg-theirs'} style={{ alignSelf: m.mine ? 'flex-end' : 'flex-start', maxWidth: '82%', backgroundColor: m.mine ? '#d8efe0' : '#fff', padding: 10, borderRadius: 12 }}>
            <Text style={{ color: COLORS.ink }}>{m.body}</Text>
            <Text style={{ fontSize: 10, color: COLORS.grey }}>{istTime(m.created_at)}</Text>
          </View>
        ))}
        {outgoing.filter((o) => !sent.has(o.body)).map((o) => (
          <View key={o.id} testID="msg-pending" style={{ alignSelf: 'flex-end', maxWidth: '82%', backgroundColor: '#fdf1dd', padding: 10, borderRadius: 12 }}>
            <Text>{o.body}</Text>
            <Text style={{ fontSize: 10, color: COLORS.saffron }}>⏳ {t('pending_n', { n: 1 })}</Text>
          </View>
        ))}
        <Field label={t('send')} value={text} onChangeText={setText} testID="chat-input" multiline />
        <Btn label={t('send')} onPress={send} disabled={!text.trim()} testID="chat-send" />
        {d?.my_side === 'BUYER' ? (
          <Card>
            <H2>{t('site_visit')}</H2>
            <Field label={t('date')} value={date} onChangeText={setDate} testID="visit-date" />
            <Row>
              {(['MORNING', 'AFTERNOON', 'EVENING'] as const).map((s) => (
                <Pressable key={s} onPress={() => setSlot(s)} testID={`slot-${s}`} accessibilityRole="radio" accessibilityState={{ checked: slot === s }}
                  style={{ padding: 8, borderRadius: 8, borderWidth: 1.5, borderColor: slot === s ? COLORS.green : '#d6d3c8' }}>
                  <Text>{t(`slot_${s}`)}</Text>
                </Pressable>
              ))}
            </Row>
            <Btn label={t('site_visit')} onPress={requestVisit} testID="request-visit" />
            {visit?.auto_refresh ? <Body muted>Records refresh started so you visit on fresh data.</Body> : null}
            <ErrorText error={error} />
          </Card>
        ) : null}
      </Screen>
    </View>
  );
}
