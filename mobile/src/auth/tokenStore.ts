import * as SecureStore from 'expo-secure-store';

/**
 * Session tokens live ONLY in the platform keystore (iOS Keychain / Android Keystore via
 * expo-secure-store) — never in AsyncStorage, SQLite or logs.
 */
export type Tokens = {
  access_token: string;
  refresh_token: string;
  session_id: string;
  access_expires_at: string;
  refresh_expires_at: string;
};

const KEY = 'et.session.v1';
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

let cache: Tokens | null | undefined;

export async function loadTokens(): Promise<Tokens | null> {
  if (cache !== undefined) return cache;
  const raw = await SecureStore.getItemAsync(KEY, OPTS);
  try {
    cache = raw ? (JSON.parse(raw) as Tokens) : null;
  } catch {
    cache = null;
  }
  return cache;
}

export async function saveTokens(t: Tokens): Promise<void> {
  cache = t;
  await SecureStore.setItemAsync(KEY, JSON.stringify(t), OPTS);
}

export async function clearTokens(): Promise<void> {
  cache = null;
  await SecureStore.deleteItemAsync(KEY, OPTS);
}

/** Test hook: forget the in-memory copy so the next load reads secure storage. */
export function _resetTokenCache(): void {
  cache = undefined;
}
