import { router, useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import { auth } from '../../src/api/endpoints';
import { errorMessage } from '../../src/format';
import { Banner, Button, Field, Screen, Text } from '../../src/ui/components';
import { space } from '../../src/ui/theme';

export default function Verify() {
  const { email = '' } = useLocalSearchParams<{ email?: string }>();
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState<{ text: string; tone: 'info' | 'danger' } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!code.trim()) return;
    setBusy(true);
    try {
      await auth.verifyEmail(code.trim());
      setMsg({ text: 'Email verified. You can sign in now.', tone: 'info' });
      setTimeout(() => router.replace('/sign-in'), 800);
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    if (!email) return;
    try {
      const r = await auth.resendVerification(email);
      setMsg({ text: r.message, tone: 'info' });
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'danger' });
    }
  }

  return (
    <Screen>
      <Text style={{ marginBottom: space.lg }}>
        If {email || 'your email'} can receive mail from us, a verification code is on its way. Paste it below.
      </Text>
      {msg ? <Banner text={msg.text} tone={msg.tone} /> : null}
      <Field label="Verification code" value={code} onChangeText={setCode} autoCapitalize="none" autoCorrect={false} />
      <Button title="Verify" onPress={submit} loading={busy} />
      {email ? <Button title="Send a new code" kind="ghost" onPress={resend} style={{ marginTop: space.sm }} /> : null}
      <Button title="Back to sign in" kind="ghost" onPress={() => router.replace('/sign-in')} />
    </Screen>
  );
}
