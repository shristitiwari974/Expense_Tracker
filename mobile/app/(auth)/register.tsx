import { router } from 'expo-router';
import React, { useState } from 'react';
import { ApiError } from '../../src/api/client';
import { auth } from '../../src/api/endpoints';
import { useAuth } from '../../src/auth/AuthProvider';
import { errorMessage } from '../../src/format';
import { Banner, Button, Field, Screen, Text } from '../../src/ui/components';
import { space } from '../../src/ui/theme';

function deviceTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
  } catch {
    return 'Asia/Kolkata';
  }
}

export default function Register() {
  const { signIn } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    const e: Record<string, string> = {};
    if (!name.trim()) e.display_name = 'Enter your name';
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) e.email = 'Enter a valid email';
    if (password.length < 10) e.password = 'Use at least 10 characters';
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    setError(null);
    try {
      await auth.register({ email: email.trim(), password, display_name: name.trim(), timezone: deviceTimezone() });
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) {
        const fe = err.fieldErrors();
        setErrors(Object.fromEntries(Object.entries(fe).map(([k, v]) => [k, v[0]])));
      }
      setError(errorMessage(err));
      setBusy(false);
      return;
    }
    // The server verifies new accounts at sign-up when email is turned off, so sign straight in.
    // A server that still sends verification emails answers email_not_verified: show the verify screen.
    try {
      await signIn(email.trim(), password);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'email_not_verified') {
        router.replace({ pathname: '/verify', params: { email: email.trim() } });
        return;
      }
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Text muted style={{ marginBottom: space.lg }}>Your data stays private to your account. You can export or delete it at any time.</Text>
      {error ? <Banner text={error} tone="danger" /> : null}
      <Field label="Name" value={name} onChangeText={setName} autoComplete="name" error={errors.display_name} maxLength={60} />
      <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" autoComplete="email" error={errors.email} />
      <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="new-password" textContentType="newPassword"
        error={errors.password} hint="10+ characters. Avoid common passwords." />
      <Button title="Create account" onPress={submit} loading={busy} />
    </Screen>
  );
}
