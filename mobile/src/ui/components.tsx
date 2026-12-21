import React from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text as RNText,
  TextInput, type TextInputProps, type TextStyle, View, type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { formatMinor, type NumberFormat } from '../money';
import { MIN_TOUCH, radius, space, type, useColors } from './theme';

type Variant = keyof typeof type;

export function Text({ v = 'body', muted, color, style, children, ...rest }:
  { v?: Variant; muted?: boolean; color?: string; style?: TextStyle | TextStyle[]; children?: React.ReactNode } & React.ComponentProps<typeof RNText>) {
  const c = useColors();
  return <RNText style={[type[v], { color: color ?? (muted ? c.textMuted : c.text) }, style]} {...rest}>{children}</RNText>;
}

export function Screen({ children, scroll = true, padded = true, edges }:
  { children: React.ReactNode; scroll?: boolean; padded?: boolean; edges?: ('top' | 'bottom')[] }) {
  const c = useColors();
  const inner = padded ? { padding: space.lg, paddingBottom: space.xxl } : undefined;
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={edges ?? ['bottom']}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {scroll ? <ScrollView contentContainerStyle={inner} keyboardShouldPersistTaps="handled">{children}</ScrollView>
          : <View style={[{ flex: 1 }, inner]}>{children}</View>}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export function Button({ title, onPress, kind = 'primary', loading, disabled, style, accessibilityHint }:
  { title: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'ghost' | 'danger'; loading?: boolean;
    disabled?: boolean; style?: ViewStyle; accessibilityHint?: string }) {
  const c = useColors();
  const bg = kind === 'primary' ? c.primary : kind === 'danger' ? c.danger : kind === 'secondary' ? c.surfaceAlt : 'transparent';
  const fg = kind === 'primary' ? c.primaryText : kind === 'danger' ? '#FFFFFF' : kind === 'ghost' ? c.primary : c.text;
  const off = disabled || loading;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!off, busy: !!loading }} disabled={off} onPress={() => { onPress(); }}
      style={({ pressed }) => [styles.button, { backgroundColor: bg, opacity: off ? 0.5 : pressed ? 0.8 : 1 }, style]}>
      {loading ? <ActivityIndicator color={fg} /> : <Text v="heading" color={fg}>{title}</Text>}
    </Pressable>
  );
}

export function Field({ label, error, hint, style, ...input }: { label: string; error?: string | null; hint?: string } & TextInputProps) {
  const c = useColors();
  return (
    <View style={{ marginBottom: space.md }}>
      <Text v="label" muted style={{ marginBottom: space.xs }}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor={c.textMuted}
        style={[styles.input, { backgroundColor: c.surface, color: c.text, borderColor: error ? c.danger : 'transparent' }, style]}
        {...input} />
      {error ? <Text v="small" color={c.danger} accessibilityLiveRegion="polite" style={{ marginTop: space.xs }}>{error}</Text>
        : hint ? <Text v="small" muted style={{ marginTop: space.xs }}>{hint}</Text> : null}
    </View>
  );
}

export function AmountInput({ value, onChangeText, currency, error, autoFocus }:
  { value: string; onChangeText: (s: string) => void; currency: string; error?: string | null; autoFocus?: boolean }) {
  const c = useColors();
  return (
    <View style={{ alignItems: 'center', marginVertical: space.lg }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Text v="title" muted style={{ marginRight: space.sm }}>{currency}</Text>
        <TextInput accessibilityLabel={`Amount in ${currency}`} value={value} onChangeText={onChangeText} autoFocus={autoFocus}
          keyboardType="decimal-pad" placeholder="0" placeholderTextColor={c.textMuted}
          style={[type.display, { color: c.text, minWidth: 120, textAlign: 'center', fontVariant: ['tabular-nums'] }]} />
      </View>
      {error ? <Text v="small" color={c.danger} accessibilityLiveRegion="polite">{error}</Text> : null}
    </View>
  );
}

export function Segmented<T extends string>({ options, value, onChange }:
  { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  const c = useColors();
  return (
    <View style={[styles.segment, { backgroundColor: c.surface }]} accessibilityRole="tablist">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable key={o.value} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={o.label}
            onPress={() => onChange(o.value)} style={[styles.segmentItem, on && { backgroundColor: c.bg }]}>
            <Text v="label" muted={!on}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Chip({ label, selected, onPress, tone }:
  { label: string; selected?: boolean; onPress?: () => void; tone?: 'warning' | 'danger' | 'info' | 'success' }) {
  const c = useColors();
  const bg = tone === 'warning' ? c.warningBg : tone === 'danger' ? c.dangerBg : tone === 'info' ? c.infoBg
    : selected ? c.primary : c.surface;
  const fg = tone === 'warning' ? c.warning : tone === 'danger' ? c.danger : selected ? c.primaryText : c.text;
  const body = <Text v="small" color={fg}>{label}</Text>;
  if (!onPress) return <View style={[styles.chip, { backgroundColor: bg }]}>{body}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: !!selected }} accessibilityLabel={label}
      onPress={onPress} style={[styles.chip, { backgroundColor: bg, minHeight: 36 }]}>{body}</Pressable>
  );
}

export function Row({ title, subtitle, right, onPress, left, accessibilityLabel }:
  { title: string; subtitle?: string | null; right?: React.ReactNode; onPress?: () => void; left?: React.ReactNode; accessibilityLabel?: string }) {
  const c = useColors();
  const content = (
    <View style={styles.row}>
      {left ? <View style={{ marginRight: space.md }}>{left}</View> : null}
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1}>{title}</Text>
        {subtitle ? <Text v="small" muted numberOfLines={1}>{subtitle}</Text> : null}
      </View>
      {right}
    </View>
  );
  if (!onPress) return content;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? title} onPress={onPress}
      style={({ pressed }) => ({ backgroundColor: pressed ? c.surface : 'transparent' })}>{content}</Pressable>
  );
}

export function Section({ title, children, action }: { title?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <View style={{ marginTop: space.xl }}>
      {title ? (
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: space.sm }}>
          <Text v="label" muted accessibilityRole="header">{title.toUpperCase()}</Text>
          {action}
        </View>
      ) : null}
      {children}
    </View>
  );
}

export function Money({ minor, currency, format, typeHint, v = 'body', signed }:
  { minor: number; currency: string; format?: NumberFormat; typeHint?: string; v?: Variant; signed?: boolean }) {
  const c = useColors();
  const color = typeHint === 'expense' ? c.text : typeHint === 'income' ? c.income : typeHint === 'refund' ? c.income
    : typeHint === 'transfer' ? c.transfer : c.text;
  const prefix = signed ? (typeHint === 'expense' ? '−' : typeHint === 'income' || typeHint === 'refund' ? '+' : '') : '';
  return <Text v={v} color={color} style={{ fontVariant: ['tabular-nums'] }}>{prefix}{formatMinor(minor, currency, format)}</Text>;
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  const c = useColors();
  return (
    <View style={styles.center} accessibilityLabel={label} accessibilityRole="progressbar">
      <ActivityIndicator color={c.primary} />
    </View>
  );
}

export function EmptyState({ title, message, action }: { title: string; message?: string; action?: React.ReactNode }) {
  return (
    <View style={[styles.center, { paddingVertical: space.xxl }]}>
      <Text v="heading" style={{ textAlign: 'center' }}>{title}</Text>
      {message ? <Text muted style={{ textAlign: 'center', marginTop: space.sm }}>{message}</Text> : null}
      {action ? <View style={{ marginTop: space.lg }}>{action}</View> : null}
    </View>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const msg = (error as { message?: string })?.message ?? 'Something went wrong.';
  return <EmptyState title="Couldn't load this" message={msg} action={onRetry ? <Button title="Try again" kind="secondary" onPress={onRetry} /> : undefined} />;
}

export function Banner({ text, tone = 'info', action }: { text: string; tone?: 'info' | 'warning' | 'danger' | 'success'; action?: React.ReactNode }) {
  const c = useColors();
  const bg = tone === 'warning' ? c.warningBg : tone === 'danger' ? c.dangerBg : c.infoBg;
  return (
    <View accessibilityRole="alert" style={[styles.banner, { backgroundColor: bg }]}>
      <Text v="small" style={{ flex: 1 }}>{text}</Text>
      {action}
    </View>
  );
}

export function Sheet({ visible, onClose, title, children }: { visible: boolean; onClose: () => void; title: string; children: React.ReactNode }) {
  const c = useColors();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close" accessibilityRole="button" />
      <View style={[styles.sheet, { backgroundColor: c.bg }]} accessibilityViewIsModal>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: space.md }}>
          <Text v="heading" accessibilityRole="header">{title}</Text>
          <Button title="Close" kind="ghost" onPress={onClose} style={{ paddingHorizontal: space.sm }} />
        </View>
        <ScrollView keyboardShouldPersistTaps="handled">{children}</ScrollView>
      </View>
    </Modal>
  );
}

export function ConfirmSheet({ visible, title, message, confirmLabel, danger, onConfirm, onCancel, loading, children }:
  { visible: boolean; title: string; message?: string; confirmLabel: string; danger?: boolean; onConfirm: () => void;
    onCancel: () => void; loading?: boolean; children?: React.ReactNode }) {
  return (
    <Sheet visible={visible} onClose={onCancel} title={title}>
      {message ? <Text muted style={{ marginBottom: space.md }}>{message}</Text> : null}
      {children}
      <Button title={confirmLabel} kind={danger ? 'danger' : 'primary'} onPress={onConfirm} loading={loading} style={{ marginTop: space.md }} />
      <Button title="Cancel" kind="ghost" onPress={onCancel} style={{ marginTop: space.sm }} />
    </Sheet>
  );
}

/** Tap-to-open single-choice picker. */
export function Picker<T extends string>({ label, value, options, onChange, placeholder = 'None', allowNone }:
  { label: string; value: T | null; options: { value: T; label: string; hint?: string }[]; onChange: (v: T | null) => void;
    placeholder?: string; allowNone?: boolean }) {
  const c = useColors();
  const [open, setOpen] = React.useState(false);
  const current = options.find((o) => o.value === value);
  return (
    <View style={{ marginBottom: space.md }}>
      <Text v="label" muted style={{ marginBottom: space.xs }}>{label}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${current?.label ?? placeholder}`}
        onPress={() => setOpen(true)} style={[styles.input, { backgroundColor: c.surface, justifyContent: 'center' }]}>
        <Text muted={!current}>{current?.label ?? placeholder}</Text>
      </Pressable>
      <Sheet visible={open} onClose={() => setOpen(false)} title={label}>
        {allowNone ? <Row title={placeholder} onPress={() => { onChange(null); setOpen(false); }} /> : null}
        {options.map((o) => (
          <Row key={o.value} title={o.label} subtitle={o.hint} onPress={() => { onChange(o.value); setOpen(false); }}
            right={o.value === value ? <Text color={c.primary}>✓</Text> : undefined} />
        ))}
      </Sheet>
    </View>
  );
}

export function Divider() {
  const c = useColors();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.border }} />;
}

const styles = StyleSheet.create({
  button: { minHeight: MIN_TOUCH + 4, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.lg },
  input: { minHeight: MIN_TOUCH + 4, borderRadius: radius.md, paddingHorizontal: space.md, fontSize: 16, borderWidth: 1 },
  segment: { flexDirection: 'row', borderRadius: radius.md, padding: 3 },
  segmentItem: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm },
  chip: { borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6, marginRight: space.sm, marginBottom: space.sm,
    justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingVertical: space.sm },
  center: { alignItems: 'center', justifyContent: 'center', padding: space.lg },
  banner: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.md, padding: space.md, marginBottom: space.md },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { maxHeight: '85%', borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space.lg, paddingBottom: space.xxl },
});
