import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps, type ViewStyle } from 'react-native';
import { useContext } from 'react';
import { NON_GOVT_NOTICE } from '../lib/config';
import { LangContext } from '../lib/i18n';
import { COLORS } from '../lib/mapStyle';

export { COLORS };

export function Screen({ title, onBack, children, right, testID }: { title: string; onBack?: () => void; children: ReactNode; right?: ReactNode; testID?: string }) {
  const { lang } = useContext(LangContext);
  return (
    <View style={s.screen} testID={testID}>
      <View style={s.header}>
        {onBack ? (
          <Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel="Back" testID="back" style={s.back}>
            <Text style={s.backText}>‹</Text>
          </Pressable>
        ) : null}
        <Text style={s.title} numberOfLines={1}>
          {title}
        </Text>
        {right}
      </View>
      <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
        {children}
        <Text style={s.notice} testID="non-govt-notice">
          {NON_GOVT_NOTICE[lang]}
        </Text>
      </ScrollView>
    </View>
  );
}

export function Card({ children, style, testID }: { children: ReactNode; style?: ViewStyle; testID?: string }) {
  return (
    <View style={[s.card, style]} testID={testID}>
      {children}
    </View>
  );
}

export function H2({ children }: { children: ReactNode }) {
  return <Text style={s.h2}>{children}</Text>;
}
export function Body({ children, muted, testID, style }: { children: ReactNode; muted?: boolean; testID?: string; style?: any }) {
  return (
    <Text style={[s.bodyText, muted && { color: COLORS.grey }, style]} testID={testID}>
      {children}
    </Text>
  );
}

export function Btn({ label, onPress, kind = 'primary', disabled, busy, testID }: { label: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'danger'; disabled?: boolean; busy?: boolean; testID?: string }) {
  const bg = kind === 'primary' ? COLORS.green : kind === 'danger' ? COLORS.red : '#fff';
  const fg = kind === 'secondary' ? COLORS.green : '#fff';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled || !!busy }}
      onPress={onPress}
      disabled={disabled || busy}
      testID={testID}
      style={({ pressed }) => [s.btn, { backgroundColor: bg, opacity: disabled ? 0.45 : pressed ? 0.8 : 1 }, kind === 'secondary' && s.btnOutline]}
    >
      {busy ? <ActivityIndicator color={fg} /> : <Text style={[s.btnText, { color: fg }]}>{label}</Text>}
    </Pressable>
  );
}

export function Field(props: TextInputProps & { label: string }) {
  const { label, ...rest } = props;
  return (
    <View style={{ marginBottom: 12 }}>
      <Text style={s.label}>{label}</Text>
      <TextInput placeholderTextColor="#9aa19b" style={s.input} accessibilityLabel={label} {...rest} />
    </View>
  );
}

export function Chip({ label, tone = 'grey', testID }: { label: string; tone?: 'green' | 'red' | 'saffron' | 'grey' | 'blue'; testID?: string }) {
  const c = { green: COLORS.green, red: COLORS.red, saffron: COLORS.saffron, grey: COLORS.grey, blue: COLORS.blue }[tone];
  return (
    <View style={[s.chip, { borderColor: c }]} testID={testID}>
      <Text style={{ color: c, fontSize: 12, fontWeight: '600' }}>{label}</Text>
    </View>
  );
}

export function Row({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }, style]}>{children}</View>;
}

export function ErrorText({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <Text style={s.error} testID="error" accessibilityRole="alert">
      {error}
    </Text>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.sand },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 14, paddingBottom: 10, backgroundColor: COLORS.green, gap: 8 },
  back: { paddingRight: 8, paddingVertical: 2 },
  backText: { color: '#fff', fontSize: 28, lineHeight: 28 },
  title: { color: '#fff', fontSize: 19, fontWeight: '700', flex: 1 },
  body: { padding: 16, gap: 12, paddingBottom: 40, maxWidth: 720, width: '100%', alignSelf: 'center' },
  card: { backgroundColor: COLORS.card, borderRadius: 14, padding: 14, gap: 8, shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 6, elevation: 1 },
  h2: { fontSize: 17, fontWeight: '700', color: COLORS.ink },
  bodyText: { fontSize: 15, color: COLORS.ink, lineHeight: 21 },
  btn: { borderRadius: 10, paddingVertical: 13, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', minHeight: 48 },
  btnOutline: { borderWidth: 1.5, borderColor: COLORS.green },
  btnText: { fontSize: 16, fontWeight: '700' },
  label: { fontSize: 13, color: COLORS.grey, marginBottom: 4 },
  input: { backgroundColor: '#fff', borderRadius: 10, borderWidth: 1, borderColor: '#d6d3c8', paddingHorizontal: 12, paddingVertical: 11, fontSize: 16, color: COLORS.ink },
  chip: { borderWidth: 1.2, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3, alignSelf: 'flex-start' },
  error: { color: COLORS.red, fontSize: 14 },
  notice: { fontSize: 11, color: COLORS.grey, textAlign: 'center', marginTop: 20 },
});
