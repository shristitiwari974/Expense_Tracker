import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React, { useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ApiError } from '../src/api/client';
import { AuthProvider, useAuth } from '../src/auth/AuthProvider';
import { clearAllDrafts } from '../src/offline/sqliteDraftStore';
import { SyncProvider } from '../src/offline/SyncProvider';
import { Loading } from '../src/ui/components';
import { useColors } from '../src/ui/theme';

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: (count, err) => (err instanceof ApiError ? err.retryable && count < 2 : count < 2),
      },
      mutations: { retry: false }, // financial writes are never auto-retried blindly; drafts handle that with idempotency keys
    },
  });
}

function Gate() {
  const { status } = useAuth();
  const c = useColors();
  if (status === 'loading') return <Loading label="Opening your session" />;
  const signedIn = status === 'signedIn';
  return (
    <SyncProvider enabled={signedIn}>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerTintColor: c.primary, headerStyle: { backgroundColor: c.bg }, headerTitleStyle: { color: c.text },
        contentStyle: { backgroundColor: c.bg }, headerShadowVisible: false }}>
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Protected guard={!signedIn}>
          <Stack.Screen name="(auth)" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Protected guard={signedIn}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="transaction/new" options={{ title: 'New entry', presentation: 'modal' }} />
          <Stack.Screen name="transaction/[id]" options={{ title: 'Details' }} />
          <Stack.Screen name="transaction/edit/[id]" options={{ title: 'Edit' }} />
          <Stack.Screen name="drafts" options={{ title: 'Offline drafts' }} />
          <Stack.Screen name="manage/accounts" options={{ title: 'Accounts' }} />
          <Stack.Screen name="manage/categories" options={{ title: 'Categories' }} />
          <Stack.Screen name="manage/payment-methods" options={{ title: 'Payment methods' }} />
          <Stack.Screen name="manage/recurring" options={{ title: 'Recurring' }} />
          <Stack.Screen name="settings/preferences" options={{ title: 'Preferences' }} />
          <Stack.Screen name="settings/security" options={{ title: 'Security' }} />
          <Stack.Screen name="settings/privacy" options={{ title: 'Privacy & data' }} />
        </Stack.Protected>
      </Stack>
    </SyncProvider>
  );
}

export default function RootLayout() {
  const [client] = useState(makeClient);
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={client}>
        <AuthProvider onSignedOut={clearAllDrafts}>
          <Gate />
        </AuthProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
