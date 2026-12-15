import { Pressable, Text, View } from 'react-native';
import { useT } from '../lib/i18n';
import { useNet } from '../lib/network';
import { runSync, useSyncState } from '../lib/sync';
import { COLORS } from './ui';

/** Always-visible strip: connection, how many items wait in the encrypted outbox, Sync now. */
export function SyncBar() {
  const t = useT();
  const net = useNet();
  const s = useSyncState();
  const label = !net.online
    ? t('offline')
    : s.blocked === 'WIFI_ONLY'
      ? t('wifi_waiting')
      : t('online');
  return (
    <View testID="sync-bar" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: net.online ? '#e3f1e7' : '#fde9cf' }}>
      <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: net.online ? COLORS.leaf : COLORS.saffron }} />
      <Text testID="net-status" style={{ fontSize: 13, color: COLORS.ink }}>
        {label}
      </Text>
      <Text testID="outbox-count" style={{ fontSize: 13, color: COLORS.ink, flex: 1 }}>
        {s.pending ? t('pending_n', { n: s.pending }) : t('all_synced')}
        {s.failed.length ? ` · ${t('failed')}: ${s.failed.length}` : ''}
      </Text>
      {s.pending > 0 && net.online ? (
        <Pressable testID="sync-now" accessibilityRole="button" onPress={() => runSync({ reason: 'manual', force: true })}>
          <Text style={{ color: COLORS.green, fontWeight: '700' }}>{s.running ? '…' : t('sync_now')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
