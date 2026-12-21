import React, { useState } from 'react';
import { Switch, View } from 'react-native';
import { users } from '../../src/api/endpoints';
import type { Preferences } from '../../src/api/types';
import { useAuth } from '../../src/auth/AuthProvider';
import { errorMessage } from '../../src/format';
import { CURRENCIES } from '../../src/money';
import { Banner, Field, Picker, Screen, Section, Text } from '../../src/ui/components';
import { space } from '../../src/ui/theme';

export default function PreferencesScreen() {
  const { prefs, setPrefs } = useAuth();
  const [err, setErr] = useState<string | null>(null);
  const [tz, setTz] = useState(prefs?.timezone ?? '');
  if (!prefs) return null;

  async function patch(body: Record<string, unknown>) {
    setErr(null);
    try {
      setPrefs(await users.updatePreferences(body));
    } catch (e) {
      setErr(errorMessage(e));
    }
  }

  const toggle = (group: 'notifications' | 'privacy', key: string, label: string, locked?: boolean) => (
    <View key={key} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48 }}>
      <Text style={{ flex: 1 }}>{label}</Text>
      <Switch accessibilityLabel={label} value={!!(prefs[group] as Record<string, boolean>)[key]} disabled={locked}
        onValueChange={(v) => patch({ [group]: { [key]: v } })} />
    </View>
  );

  return (
    <Screen>
      {err ? <Banner text={err} tone="danger" /> : null}
      <Section title="Money">
        <Picker label="Default currency" value={prefs.currency} options={CURRENCIES.map((c) => ({ value: c, label: c }))}
          onChange={(v) => v && patch({ currency: v })} />
        <Picker label="Number format" value={prefs.number_format} onChange={(v) => v && patch({ number_format: v })}
          options={[{ value: 'indian', label: 'Indian (1,00,000.00)' }, { value: 'international', label: 'International (100,000.00)' }]} />
      </Section>
      <Section title="Date & time">
        <Field label="Timezone" value={tz} onChangeText={setTz} onEndEditing={() => tz !== prefs.timezone && patch({ timezone: tz.trim() })}
          autoCapitalize="none" hint="IANA name, e.g. Asia/Kolkata" />
        <Picker label="Date format" value={prefs.date_format} onChange={(v) => v && patch({ date_format: v })}
          options={['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'DD MMM YYYY'].map((f) => ({ value: f, label: f }))} />
        <Picker label="Week starts on" value={prefs.week_start} onChange={(v) => v && patch({ week_start: v })}
          options={[{ value: 'monday', label: 'Monday' }, { value: 'sunday', label: 'Sunday' }]} />
      </Section>
      <Section title="Language & look">
        <Picker label="App language" value={prefs.ui_language} onChange={(v) => v && patch({ ui_language: v })}
          options={[{ value: 'en', label: 'English' }, { value: 'hi', label: 'हिन्दी (Hindi)' }]} />
        <Text v="small" muted style={{ marginBottom: space.md }}>Hindi screens are not translated yet; this saves your preference for when they are.</Text>
        <Picker label="Theme" value={prefs.theme} onChange={(v) => v && patch({ theme: v as Preferences['theme'] })}
          options={[{ value: 'system', label: 'Match device' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
      </Section>
      <Section title="Notifications">
        {toggle('notifications', 'security_alerts_email', 'Security alerts by email (always on)', true)}
        {toggle('notifications', 'product_updates_email', 'Product updates by email')}
        {toggle('notifications', 'weekly_summary_email', 'Weekly summary email')}
        {toggle('notifications', 'push_reminders', 'Reminders on this phone')}
      </Section>
      <Section title="Privacy">
        {toggle('privacy', 'analytics_opt_in', 'Share anonymous usage analytics')}
        {toggle('privacy', 'ai_personalization_opt_in', 'Allow AI personalisation (future module)')}
        {toggle('privacy', 'hide_amounts_on_home', 'Hide amounts on Home')}
      </Section>
    </Screen>
  );
}
