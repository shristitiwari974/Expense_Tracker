import { useContext } from 'react';
import type { Preferences } from '../api/types';

// Lets UI primitives read the theme preference without requiring an AuthProvider (e.g. in tests).
// AuthProvider registers its context here at import time.
type PrefsHolder = { prefs: Preferences | null };
let ctx: React.Context<PrefsHolder | null> | null = null;

export function registerAuthContext(c: React.Context<PrefsHolder | null>): void {
  ctx = c;
}

export function useAuthOptional(): PrefsHolder | null {
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return ctx ? useContext(ctx) : null;
}
