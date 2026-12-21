import { router } from 'expo-router';
import React, { useState } from 'react';
import { useAuth } from '../../src/auth/AuthProvider';
import { useSync } from '../../src/offline/SyncProvider';
import { ConfirmSheet, Divider, Row, Screen, Section, Text } from '../../src/ui/components';
import { space, useColors } from '../../src/ui/theme';

export default function ProfileTab() {
  const c = useColors();
  const { profile, prefs, signOut } = useAuth();
  const { drafts } = useSync();
  const [confirm, setConfirm] = useState(false);
  const pending = drafts.filter((d) => d.state !== 'synced').length;
  const go = (p: string) => () => router.push(p as never);
  const chevron = <Text muted>›</Text>;

  return (
    <Screen>
      <Text v="title">{profile?.display_name}</Text>
      <Text muted>{profile?.email}</Text>
      <Text v="small" muted style={{ marginTop: space.xs }}>{prefs?.currency} · {prefs?.timezone}</Text>

      <Section title="Money setup">
        <Row title="Accounts" subtitle="Bank, cards, cash, wallets, UPI" onPress={go('/manage/accounts')} right={chevron} />
        <Divider />
        <Row title="Categories" onPress={go('/manage/categories')} right={chevron} />
        <Divider />
        <Row title="Payment methods" onPress={go('/manage/payment-methods')} right={chevron} />
        <Divider />
        <Row title="Recurring" subtitle="Rent, salary, subscriptions" onPress={go('/manage/recurring')} right={chevron} />
        <Divider />
        <Row title="Offline drafts" subtitle={pending ? `${pending} not yet synced` : 'All synced'} onPress={go('/drafts')} right={chevron} />
      </Section>

      <Section title="Account">
        <Row title="Preferences" subtitle="Currency, language, timezone, theme" onPress={go('/settings/preferences')} right={chevron} />
        <Divider />
        <Row title="Security" subtitle="Password and signed-in devices" onPress={go('/settings/security')} right={chevron} />
        <Divider />
        <Row title="Privacy & data" subtitle="Export or delete your data" onPress={go('/settings/privacy')} right={chevron} />
        <Divider />
        <Row title="Sign out" onPress={() => setConfirm(true)} right={<Text color={c.danger}>›</Text>} />
      </Section>

      <ConfirmSheet visible={confirm} title="Sign out?" confirmLabel="Sign out" danger onCancel={() => setConfirm(false)}
        message={pending ? `${pending} offline draft(s) have not synced and will be removed from this device.` : 'You can sign back in any time.'}
        onConfirm={() => { setConfirm(false); void signOut(); }} />
    </Screen>
  );
}
