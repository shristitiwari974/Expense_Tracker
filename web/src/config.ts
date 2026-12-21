/** API origin. Set VITE_API_BASE_URL at build time; defaults to the live backend on Render. */
export const API_BASE_URL: string =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') ||
  'https://expense-tracker-api-ljhu.onrender.com';

export const API_PREFIX = '/api/v1';
/** Render's free plan sleeps when idle; the first request after a nap can take close to a minute. */
export const REQUEST_TIMEOUT_MS = 70_000;

/** The assistant may call several tools per message; allow longer than normal requests. */
export const AI_REQUEST_TIMEOUT_MS = 90_000;
