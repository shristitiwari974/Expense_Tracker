/**
 * Conversation state lives outside React so it survives switching sections (the view unmounts).
 * Persisted to sessionStorage: closing the tab ends the chat; nothing financial is cached here beyond
 * what the server already returned to this tab.
 */
import { useSyncExternalStore } from 'react';
import type { AiAction, Extraction, Transaction } from '@/api/types';

export type Stage =
  | 'preparing' | 'uploading' | 'reading' | 'transcribing' | 'extracting' | 'checking' | 'saving' | 'done' | 'failed';

export interface Attachment {
  id: string; name: string; kind: 'image' | 'pdf'; mime: string; size: number;
  /** Small data-URL thumbnail for images (kept, so the preview survives a reload). */
  thumb?: string;
}

export type Msg =
  | { id: string; role: 'user'; text: string; key: string; failed?: string | null; attachment?: Attachment; voice?: boolean }
  | { id: string; role: 'assistant'; text: string; actions: AiAction[]; degraded?: boolean; followUps?: string[] }
  | { id: string; role: 'status'; label: string; stages: Stage[]; current: Stage; error?: string | null }
  | {
      id: string; role: 'extraction'; attachment: Attachment; extraction: Extraction;
      saved?: Transaction | null; dismissed?: boolean;
    }
  | { id: string; role: 'error'; text: string };

interface State { messages: Msg[]; conversationId: string | null; deletes: Record<string, { state: 'idle' | 'working' | 'deleted' | 'kept'; error?: string | null }> }

const KEY = 'et.chat.v1';
let state: State = load();
const listeners = new Set<() => void>();

function load(): State {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) {
      const s = JSON.parse(raw) as State;
      // A status line left mid-way by a reload is no longer running.
      s.messages = s.messages.filter((m) => m.role !== 'status' || m.current === 'done' || m.current === 'failed');
      return s;
    }
  } catch { /* ignore */ }
  return { messages: [], conversationId: null, deletes: {} };
}

function emit() {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(state));
  } catch { /* storage full: keep in memory only */ }
  for (const l of listeners) l();
}

export const chat = {
  get: () => state,
  set(fn: (s: State) => State) {
    state = fn(state);
    emit();
  },
  push(...m: Msg[]) {
    chat.set((s) => ({ ...s, messages: [...s.messages, ...m] }));
  },
  patch<T extends Msg>(id: string, p: Partial<T>) {
    chat.set((s) => ({ ...s, messages: s.messages.map((m) => (m.id === id ? ({ ...m, ...p } as Msg) : m)) }));
  },
  remove(id: string) {
    chat.set((s) => ({ ...s, messages: s.messages.filter((m) => m.id !== id) }));
  },
  reset() {
    state = { messages: [], conversationId: null, deletes: {} };
    emit();
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

export function useChat(): State {
  return useSyncExternalStore(chat.subscribe, chat.get, chat.get);
}

/** Drop everything on sign-out so the next person on this browser never sees it. */
export function clearChat() {
  try {
    sessionStorage.removeItem(KEY);
  } catch { /* ignore */ }
  state = { messages: [], conversationId: null, deletes: {} };
  for (const l of listeners) l();
}
