import { router } from 'expo-router';
import React, { useState } from 'react';
import { auth } from '../../src/api/endpoints';
import { errorMessage } from '../../src/format';
import { Banner, Button, Field, Screen, Text } from '../../src/ui/components';
import { space } from '../../src/ui/theme';

export default function Forgot() {
  const [email, setEmail] = useState('');
  const [step, setStep] = useState<'request' | 'reset'>('request');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState<{ text: string; tone: 'info' | 'danger' } | null>(null);
  const [busy, setBusy] = useState(false);

  async function request() {
    if (!email.trim()) return;
    setBusy(true);
    try {
      const r = await auth.forgotPassword(email.trim());
      setMsg({ text: r.message, tone: 'info' });
      setStep('reset');
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    setBusy(true);
    try {
      await auth.resetPassword(code.trim(), password);
      setMsg({ text: 'Password changed. All devices were signed out. Sign in with your new password.', tone: 'info' });
      setTimeout(() => router.replace('/sign-in'), 1200);
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      {msg ? <Banner text={msg.text} tone={msg.tone} /> : null}
      {step === 'request' ? (
        <>
          <Text muted style={{ marginBottom: space.lg }}>We will email a reset code if an account exists for this address.</Text>
          <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
          <Button title="Send reset code" onPress={request} loading={busy} />
        </>
      ) : (
        <>
          <Field label="Reset code" value={code} onChangeText={setCode} autoCapitalize="none" autoCorrect={false} />
          <Field label="New password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="new-password" hint="10+ characters." />
          <Button title="Set new password" onPress={reset} loading={busy} />
        </>
      )}
    </Screen>
  );
}
