import * as DocumentPicker from 'expo-document-picker';
import { useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { Body, Btn, Card, Chip, COLORS, ErrorText, H2, Row, Screen } from '../components/ui';
import { ApiError, api } from '../lib/api';
import { useApp } from '../lib/app';
import { useCachedGet } from '../lib/cache';
import { formFileFromUri } from '../lib/uploadFile';
import { useT, type Key } from '../lib/i18n';

const SLOTS: { field: 'rtc' | 'mutation_register' | 'ec'; label: Key }[] = [
  { field: 'rtc', label: 'rtc' },
  { field: 'mutation_register', label: 'mr' },
  { field: 'ec', label: 'ec' },
];

type Picked = { name: string; uri: string; file?: File };

/** Path A: the seller uploads the digitally signed PDFs they downloaded from Bhoomi / Kaveri. */
export function Docs({ id }: { id: string }) {
  const t = useT();
  const { back } = useApp();
  const current = useCachedGet<any>(`/api/v1/plots/${id}/official-docs`);
  const [picked, setPicked] = useState<Partial<Record<(typeof SLOTS)[number]['field'], Picked>>>({});
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = async (field: (typeof SLOTS)[number]['field']) => {
    const r = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
    if (r.canceled || !r.assets[0]) return;
    const a = r.assets[0];
    setPicked((p) => ({ ...p, [field]: { name: a.name, uri: a.uri, file: a.file } }));
  };

  const upload = async () => {
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      for (const [field, f] of Object.entries(picked)) {
        if (!f) continue;
        form.append(field, formFileFromUri(f.uri, f.name, 'application/pdf', f.file));
      }
      setResult(await api(`/api/v1/plots/${id}/upload-official-docs`, { form, timeoutMs: 90000 }));
      setPicked({});
      await current.reload();
    } catch (e) {
      if (e instanceof ApiError && e.body?.documents) setResult(e.body);
      else setError(e instanceof ApiError ? `${e.code}: ${e.message}` : String(e));
    } finally {
      setBusy(false);
    }
  };

  const summary = result ?? current.data;
  return (
    <Screen title={t('upload_docs')} onBack={back} testID="docs-screen">
      <Body muted>
        Upload the digitally signed PDFs exactly as downloaded from the Bhoomi and Kaveri portals. Scans, photos and "Print to PDF" copies fail the signature check.
      </Body>
      {SLOTS.map((s) => (
        <Card key={s.field}>
          <Row>
            <Text style={{ fontWeight: '700', flex: 1 }}>{t(s.label)}</Text>
            {summary?.accepted?.[s.field] ? <Chip label="✓" tone="green" testID={`accepted-${s.field}`} /> : null}
          </Row>
          {picked[s.field] ? <Body muted testID={`picked-${s.field}`}>{picked[s.field]!.name}</Body> : null}
          <Btn kind="secondary" label={t('pick_pdf')} onPress={() => pick(s.field)} testID={`pick-${s.field}`} />
        </Card>
      ))}
      <Btn label={t('upload')} onPress={upload} busy={busy} disabled={!Object.keys(picked).length} testID="upload-docs" />
      <ErrorText error={error} />
      {result?.documents ? (
        <Card testID="docs-result">
          <H2>Result</H2>
          {result.documents.map((d: any, i: number) => (
            <View key={i} testID={`doc-${d.status}`} style={{ gap: 2 }}>
              <Text style={{ fontWeight: '700', color: d.status === 'ACCEPTED' ? COLORS.green : COLORS.red }}>
                {d.field ?? d.doc_type}: {d.status}
                {d.badge ? ` · 🏅 ${d.badge}` : ''}
              </Text>
              {d.reject_code ? <Body muted>{d.reject_code}: {d.reject_message ?? d.reject_detail ?? ''}</Body> : null}
              {d.signer_name ? <Body muted>Signed by {d.signer_name}</Body> : null}
            </View>
          ))}
          {result.records_requeued ? <Chip label="Records re-checked from your signed PDFs" tone="blue" testID="requeued" /> : null}
        </Card>
      ) : null}
      {summary?.missing?.length ? <Body muted>Missing: {summary.missing.join(', ')}</Body> : null}
    </Screen>
  );
}
