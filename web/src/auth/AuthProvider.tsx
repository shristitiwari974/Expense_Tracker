import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, onAuthLost } from '../api/client';
import { auth as authApi, users } from '../api/endpoints';
import type { Preferences, Profile } from '../api/types';
import { clearTokens, loadTokens, saveTokens } from './tokenStore';

/** `unreachable`: a saved session exists but the server could not be reached (e.g. it is waking up). */
type Status = 'loading' | 'signedOut' | 'signedIn' | 'unreachable';
type Ctx = {
  status: Status;
  profile: Profile | null;
  prefs: Preferences | null;
  notice: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: (opts?: { remote?: boolean; notice?: string }) => Promise<void>;
  reload: () => Promise<void>;
  retry: () => void;
  setPrefs: (p: Preferences) => void;
  setProfile: (p: Profile) => void;
  clearNotice: () => void;
};

const AuthContext = createContext<Ctx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<Status>('loading');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const loadMe = useCallback(async () => {
    const [p, pr] = await Promise.all([users.me(), users.preferences()]);
    setProfile(p);
    setPrefs(pr);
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
    qc.clear();
    setProfile(null);
    setPrefs(null);
    setNotice(opts.notice ?? null);
    setStatus('signedOut');
  }, [qc]);

  useEffect(() => {
    onAuthLost(() => {
      void signOut({ remote: false, notice: 'Your session ended (signed out elsewhere or expired). Please sign in again.' });
    });
    return () => onAuthLost(null);
  }, [signOut]);

  // Restore a saved session when the site opens.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setStatus('loading');
      const tokens = await loadTokens();
      if (!tokens) {
        if (!cancelled) setStatus('signedOut');
        return;
      }
      try {
        await loadMe();
        if (!cancelled) setStatus('signedIn');
      } catch (e) {
        if (cancelled) return;
        if (e instanceof ApiError && (e.network || e.status >= 500)) {
          setStatus('unreachable'); // keep the session; the user can retry
          return;
        }
        await clearTokens();
        setStatus('signedOut');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadMe, attempt]);

  const signIn = useCallback(async (email: string, password: string) => {
    const tokens = await authApi.login({ email, password, platform: 'web', device_name: browserName() });
    await saveTokens(tokens);
    await loadMe();
    setNotice(null);
    setStatus('signedIn');
  }, [loadMe]);

  const value = useMemo<Ctx>(() => ({
    status, profile, prefs, notice, signIn, signOut, reload: loadMe, retry: () => setAttempt((n) => n + 1),
    setPrefs, setProfile, clearNotice: () => setNotice(null),
  }), [status, profile, prefs, notice, signIn, signOut, loadMe]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Ctx {
  const c = useContext(AuthContext);
  if (!c) throw new Error('useAuth outside AuthProvider');
  return c;
}

function browserName(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS'
    : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return `${browser}${os ? ` on ${os}` : ''} (web)`;
}
