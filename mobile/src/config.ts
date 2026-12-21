import Constants from 'expo-constants';

/** API origin. Override with EXPO_PUBLIC_API_BASE_URL; defaults to app.json `extra.apiBaseUrl`. */
export const API_BASE_URL: string =
  process.env.EXPO_PUBLIC_API_BASE_URL ??
  (Constants.expoConfig?.extra as { apiBaseUrl?: string } | undefined)?.apiBaseUrl ??
  'http://localhost:8000';

export const API_PREFIX = '/api/v1';
export const REQUEST_TIMEOUT_MS = 15_000;

/** The assistant may call several tools per message; allow longer than normal requests. */
export const AI_REQUEST_TIMEOUT_MS = 90_000;
