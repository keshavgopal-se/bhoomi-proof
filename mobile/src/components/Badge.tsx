import { useMemo } from 'react';
import { Text, View } from 'react-native';
import { verifyEs256Jwt } from '../lib/es256';
import { useT } from '../lib/i18n';
import { COLORS } from './ui';

/** The "Verified" seal, checked on the device with the cached public key (no network needed). */
export function OfflineBadge({ jwt, jwk, snapshotSha256 }: { jwt?: string | null; jwk?: any; snapshotSha256?: string | null }) {
  const t = useT();
  const r = useMemo(() => (jwt && jwk ? verifyEs256Jwt(jwt, jwk, { snapshotSha256: snapshotSha256 ?? undefined }) : null), [jwt, jwk, snapshotSha256]);
  if (!r) return null;
  return (
    <View testID={r.ok ? 'badge-ok' : 'badge-bad'} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 10, backgroundColor: r.ok ? '#e3f1e7' : '#fbe3e1' }}>
      <Text style={{ fontSize: 20 }}>{r.ok ? '✅' : '⚠️'}</Text>
      <View style={{ flex: 1 }}>
        <Text style={{ fontWeight: '700', color: r.ok ? COLORS.green : COLORS.red }}>{r.ok ? t('badge_ok') : `${t('badge_bad')} (${r.reason})`}</Text>
        {r.claims?.kid ? null : null}
        {r.ok ? <Text style={{ fontSize: 12, color: COLORS.grey }}>Proof {String(r.claims?.snapshot_sha256 ?? '').slice(0, 12)} · exp {new Date((r.claims?.exp ?? 0) * 1000).toISOString().slice(0, 10)}</Text> : null}
      </View>
    </View>
  );
}
