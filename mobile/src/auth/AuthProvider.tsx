import { useQueryClient } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';
import { ApiError, onAuthLost } from '../api/client';
import { auth as authApi, users } from '../api/endpoints';
import type { Preferences, Profile } from '../api/types';
import { registerAuthContext } from '../ui/authBridge';
import { clearTokens, loadTokens, saveTokens } from './tokenStore';

type Status = 'loading' | 'signedOut' | 'signedIn';
type Ctx = {
  status: Status;
  profile: Profile | null;
  prefs: Preferences | null;
  offlineSession: boolean; // signed in from stored tokens while the server was unreachable
  notice: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: (opts?: { remote?: boolean; notice?: string }) => Promise<void>;
  reload: () => Promise<void>;
  setPrefs: (p: Preferences) => void;
  setProfile: (p: Profile) => void;
  clearNotice: () => void;
};

const AuthContext = createContext<Ctx | null>(null);
registerAuthContext(AuthContext as unknown as React.Context<{ prefs: Preferences | null } | null>);
const SNAPSHOT_KEY = 'et.profile.v1'; // last known profile/prefs so the app can open offline

export function AuthProvider({ children, onSignedOut }: { children: React.ReactNode; onSignedOut?: () => Promise<void> }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<Status>('loading');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [offlineSession, setOffline] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadMe = useCallback(async () => {
    const [p, pr] = await Promise.all([users.me(), users.preferences()]);
    setProfile(p);
    setPrefs(pr);
    setOffline(false);
    await SecureStore.setItemAsync(SNAPSHOT_KEY, JSON.stringify({ p, pr }));
  }, []);

  const signOut = useCallback(async (opts: { remote?: boolean; notice?: string } = {}) => {
    if (opts.remote !== false) {
      try {
        await authApi.logout();
      } catch {
        /* best effort: the local session is cleared regardless */
      }
    }
    await clearTokens();
    await SecureStore.deleteItemAsync(SNAPSHOT_KEY);
    qc.clear();
    await onSignedOut?.();
    setProfile(null);
    setPrefs(null);
    setNotice(opts.notice ?? null);
    setStatus('signedOut');
  }, [qc, onSignedOut]);

  useEffect(() => {
    onAuthLost(() => {
      void signOut({ remote: false, notice: 'Your session ended (signed out elsewhere or expired). Please sign in again.' });
    });
    return () => onAuthLost(null);
  }, [signOut]);

  // Session restoration on launch.
  useEffect(() => {
    (async () => {
      const tokens = await loadTokens();
      if (!tokens) {
        setStatus('signedOut');
        return;
      }
      try {
        await loadMe();
        setStatus('signedIn');
      } catch (e) {
        if (e instanceof ApiError && e.network) {
          const snap = await SecureStore.getItemAsync(SNAPSHOT_KEY);
          if (snap) {
            const { p, pr } = JSON.parse(snap) as { p: Profile; pr: Preferences };
            setProfile(p);
            setPrefs(pr);
            setOffline(true);
            setStatus('signedIn');
            return;
          }
        }
        await clearTokens();
        setStatus('signedOut');
      }
    })();
  }, [loadMe]);

  const signIn = useCallback(async (email: string, password: string) => {
    const tokens = await authApi.login({
      email, password, platform: Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'other',
      device_name: `${Platform.OS === 'ios' ? 'iPhone/iPad' : 'Android'} app`,
    });
    await saveTokens(tokens);
    await loadMe();
    setNotice(null);
    setStatus('signedIn');
  }, [loadMe]);

  const value = useMemo<Ctx>(() => ({
    status, profile, prefs, offlineSession, notice, signIn, signOut, reload: loadMe, setPrefs, setProfile,
    clearNotice: () => setNotice(null),
  }), [status, profile, prefs, offlineSession, notice, signIn, signOut, loadMe]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Ctx {
  const c = useContext(AuthContext);
  if (!c) throw new Error('useAuth outside AuthProvider');
  return c;
}
