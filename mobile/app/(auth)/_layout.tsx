import { Stack } from 'expo-router';
import React from 'react';
import { useColors } from '../../src/ui/theme';

export default function AuthLayout() {
  const c = useColors();
  return (
    <Stack screenOptions={{ headerTintColor: c.primary, headerStyle: { backgroundColor: c.bg }, headerShadowVisible: false,
      headerTitleStyle: { color: c.text }, contentStyle: { backgroundColor: c.bg } }}>
      <Stack.Screen name="sign-in" options={{ headerShown: false }} />
      <Stack.Screen name="register" options={{ title: 'Create account' }} />
      <Stack.Screen name="verify" options={{ title: 'Verify email' }} />
      <Stack.Screen name="forgot" options={{ title: 'Reset password' }} />
    </Stack>
  );
}
