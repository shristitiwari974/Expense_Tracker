import { router } from 'expo-router';
import React, { useState } from 'react';
import { View } from 'react-native';
import { ApiError } from '../../src/api/client';
import { useAuth } from '../../src/auth/AuthProvider';
import { errorMessage } from '../../src/format';
import { Banner, Button, Field, Screen, Text } from '../../src/ui/components';
import { space } from '../../src/ui/theme';

export default function SignIn() {
  const { signIn, notice, clearNotice } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }
    setBusy(true);
    setError(null);
    clearNotice();
    try {
      await signIn(email.trim(), password);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'email_not_verified') {
        router.push({ pathname: '/verify', params: { email: email.trim() } });
        return;
      }
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen edges={['top', 'bottom']}>
      <View style={{ marginTop: space.xxl * 2, marginBottom: space.xl }}>
        <Text v="display" accessibilityRole="header">Expense Tracker</Text>
        <Text muted style={{ marginTop: space.sm }}>Sign in to your ledger.</Text>
      </View>
      {notice ? <Banner text={notice} tone="warning" /> : null}
      {error ? <Banner text={error} tone="danger" /> : null}
      <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address"
        textContentType="emailAddress" />
      <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password"
        textContentType="password" onSubmitEditing={submit} />
      <Button title="Sign in" onPress={submit} loading={busy} />
      <Button title="Forgot password?" kind="ghost" onPress={() => router.push('/forgot')} style={{ marginTop: space.sm }} />
      <Button title="Create an account" kind="secondary" onPress={() => router.push('/register')} style={{ marginTop: space.lg }} />
    </Screen>
  );
}
