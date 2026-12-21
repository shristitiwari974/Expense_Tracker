/**
 * Browser session storage. The phone app keeps tokens in the OS keychain; a website has no keychain,
 * so they live in localStorage. Anything that can run script on this origin could read them, which is
 * why the site loads no third-party scripts. Signing out (or a rejected refresh) removes them.
 */
export type Tokens = {
  access_token: string;
  refresh_token: string;
  session_id: string;
  access_expires_at: string;
  refresh_expires_at: string;
};

const KEY = 'et.session.v1';
let cache: Tokens | null | undefined;

export async function loadTokens(): Promise<Tokens | null> {
  if (cache !== undefined) return cache;
  try {
    const raw = localStorage.getItem(KEY);
    cache = raw ? (JSON.parse(raw) as Tokens) : null;
  } catch {
    cache = null;
  }
  return cache;
}

export async function saveTokens(t: Tokens): Promise<void> {
  cache = t;
  localStorage.setItem(KEY, JSON.stringify(t));
}

export async function clearTokens(): Promise<void> {
  cache = null;
  localStorage.removeItem(KEY);
}

// Another tab signed in or out: forget the in-memory copy so the next request reads the new value.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) cache = undefined;
  });
}
