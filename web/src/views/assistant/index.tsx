import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowUp, Camera, FileText, Image as ImageIcon, Mic, Pause, Paperclip, Play, Plus, X, Loader2,
} from 'lucide-react';
import { ApiError } from '@/api/client';
import { ai } from '@/api/endpoints';
import type { AiAction, Transaction } from '@/api/types';
import { useAuth } from '@/auth/AuthProvider';
import { errorMessage } from '@/format';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useOverlay, useReducedMotion } from '@/hooks/use-app';
import { cn } from '@/lib/utils';
import { FileProblem, prepareFile, useVoice } from './media';
import {
  Actions, AssistantText, AttachmentChip, ErrorBubble, ExtractionCard, RetryLink, StatusLine, Thinking,
} from './messages';
import { chat, useChat, type Attachment, type Msg, type Stage } from './store';

const STARTERS = [
  'Where did my money go this month?',
  "Add today's expenses",
  'Compare this month with last month',
  'How much can I spend this week?',
  'Show my biggest expenses',
];
const WRITE_TYPES = new Set(['transaction_created', 'transaction_updated']);

function followUpsFor(actions: AiAction[]): string[] {
  const types = new Set(actions.map((a) => a.type));
  if (types.has('transaction_created')) return ['How much have I spent today?', 'Change the category of that', 'Show this week'];
  if (types.has('spending_summary')) return ['Compare with last month', 'Which category grew the most?', 'Show my biggest expenses'];
  if (types.has('transactions_found')) return ['Total these up', 'Show only this month'];
  return [];
}

// ---------------------------------------------------------------- waveform

function Waveform({ levels, paused }: { levels: number[]; paused: boolean }) {
  return (
    <div className="flex h-8 flex-1 items-center gap-[3px]" aria-hidden>
      {levels.map((v, i) => (
        <span
          key={i}
          className={cn('w-[3px] flex-1 rounded-full transition-[height] duration-75', paused ? 'bg-muted-foreground/30' : 'bg-foreground')}
          style={{ height: `${Math.max(10, Math.min(100, v * 140))}%` }}
        />
      ))}
    </div>
  );
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

// ---------------------------------------------------------------- composer

function Composer({ onSend, onFile, busy, autoFocus }: { onSend: (text: string, voice?: boolean) => void; onFile: (f: File) => void; busy: boolean; autoFocus?: boolean }) {
  const [text, setText] = useState('');
  const ta = useRef<HTMLTextAreaElement>(null);
  const photo = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const pdf = useRef<HTMLInputElement>(null);
  const any = useRef<HTMLInputElement>(null);
  const transcribe = useCallback(async (b64: string) => (await ai.transcribe(b64)).text, []);
  const voice = useVoice(transcribe);
  const recording = voice.state === 'recording' || voice.state === 'paused' || voice.state === 'starting' || voice.state === 'transcribing';
  const transcribing = voice.state === 'transcribing';
  const sendVoice = async (again = false) => {
    const t = again ? await voice.retry() : await voice.finish();
    if (t) onSend(t, true);
  };

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const submit = () => {
    const t = text.trim();
    if (!t || busy) return;
    onSend(t);
    setText('');
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) onFile(f);
  };

  return (
    <div className="relative">
      <AnimatePresence>
        {voice.error && (
          <motion.div role="alert" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }}
            className="mb-2 flex items-start gap-2 rounded-xl bg-danger-soft px-3.5 py-2.5 text-[13px] leading-snug text-danger">
            <span className="flex-1 pt-0.5">{voice.error}</span>
            {voice.canRetry && voice.state === 'error' && (
              <button type="button" className="shrink-0 rounded-full bg-danger px-3 py-1 text-xs font-medium text-white" onClick={() => void sendVoice(true)}>Try again</button>
            )}
            <button type="button" className="-mr-1 grid size-7 shrink-0 place-items-center rounded-full" aria-label="Dismiss" onClick={voice.dismissError}><X className="size-4" /></button>
          </motion.div>
        )}
      </AnimatePresence>
      <div className="rounded-[22px] border bg-card p-2 shadow-soft transition-[box-shadow,border-color] duration-300 focus-within:border-foreground/25 focus-within:shadow-[0_0_0_4px_color-mix(in_oklab,var(--lime)_35%,transparent),var(--shadow-soft)]">
        <AnimatePresence mode="wait" initial={false}>
          {recording ? (
            <motion.div key="rec" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="px-2 pt-2">
              <div className="flex items-center gap-3">
                <span className="relative flex size-2.5 shrink-0" aria-hidden>
                  {voice.state === 'recording' && <span className="absolute inline-flex size-full animate-ping rounded-full bg-danger opacity-60" />}
                  <span className={cn('relative inline-flex size-2.5 rounded-full', transcribing ? 'bg-muted-foreground' : 'bg-danger')} />
                </span>
                <span className="num w-10 shrink-0 text-sm font-medium" aria-live="off">{mmss(voice.seconds)}</span>
                <Waveform levels={voice.levels} paused={voice.state !== 'recording'} />
              </div>
              <p className="mt-2 flex min-h-5 items-center gap-2 text-[14.5px] leading-snug text-muted-foreground" aria-live="polite">
                {transcribing ? <><Loader2 className="size-4 shrink-0 animate-spin" /> Turning your voice note into text…</>
                  : voice.state === 'starting' ? 'Starting the microphone…'
                    : voice.state === 'paused' ? 'Paused. Resume, or send what you have.'
                      : 'Recording… say something like “₹450 on dinner and ₹200 on a cab”'}
              </p>
            </motion.div>
          ) : (
            <motion.textarea
              key="text" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              ref={ta} rows={1} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} autoFocus={autoFocus}
              aria-label="Message the assistant" placeholder="Ask anything, or tell me what you spent…"
              className="block max-h-[200px] w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[16px] leading-relaxed outline-none placeholder:text-muted-foreground/70"
            />
          )}
        </AnimatePresence>

        <div className="mt-1 flex items-center gap-1">
          {recording ? (
            <>
              <Button variant="ghost" className="h-10 rounded-full px-3" onClick={voice.cancel}><X /> Cancel</Button>
              <Button variant="ghost" size="icon" className="size-10 rounded-full" aria-label={voice.state === 'paused' ? 'Resume recording' : 'Pause recording'}
                onClick={voice.state === 'paused' ? voice.resume : voice.pause} disabled={voice.state === 'starting' || transcribing}>
                {voice.state === 'paused' ? <Play /> : <Pause />}
              </Button>
              <Button className="ml-auto h-10 rounded-full px-4" disabled={voice.seconds < 1 || busy || transcribing || voice.state === 'starting'}
                onClick={() => void sendVoice()}>
                {transcribing ? <Loader2 className="animate-spin" /> : <ArrowUp />} {transcribing ? 'Sending' : 'Send'}
              </Button>
            </>
          ) : (
            <>
              <DropdownMenu>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" className="size-10 rounded-full" aria-label="Attach a receipt or invoice"><Plus /></Button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent>Attach</TooltipContent>
                </Tooltip>
                <DropdownMenuContent align="start" side="top" className="w-56">
                  <DropdownMenuItem onSelect={() => photo.current?.click()}><ImageIcon /> Receipt photo</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => camera.current?.click()}><Camera /> Take a photo</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => pdf.current?.click()}><FileText /> PDF invoice</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => any.current?.click()}><Paperclip /> Choose a file</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="icon" className="hidden rounded-full sm:inline-flex" aria-label="Scan with camera" onClick={() => camera.current?.click()}><Camera /></Button>
                </TooltipTrigger>
                <TooltipContent>Camera</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-10 rounded-full" aria-label="Record a voice message" disabled={busy} onClick={() => void voice.start()}><Mic /></Button>
                </TooltipTrigger>
                <TooltipContent>Voice note</TooltipContent>
              </Tooltip>
              <span className="ml-auto hidden pr-2 text-[11px] text-muted-foreground md:inline">Enter to send · Shift+Enter for a new line</span>
              <Button size="icon" className="ml-auto size-10 rounded-full md:ml-0" aria-label="Send" disabled={!text.trim() || busy} onClick={submit}>
                <ArrowUp />
              </Button>
            </>
          )}
        </div>
      </div>
      <input ref={photo} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={pick} />
      <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" onChange={pick} />
      <input ref={pdf} type="file" accept="application/pdf" className="hidden" onChange={pick} />
      <input ref={any} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" className="hidden" onChange={pick} />
    </div>
  );
}

// ---------------------------------------------------------------- workspace

export default function AssistantView() {
  const { messages, deletes } = useChat();
  const qc = useQueryClient();
  const { profile } = useAuth();
  const { open } = useOverlay();
  const location = useLocation();
  const navigate = useNavigate();
  const reduced = useReducedMotion();
  const [busy, setBusy] = useState(false);
  const [since, setSince] = useState(0);
  const inFlight = useRef(false);
  const endRef = useRef<HTMLDivElement>(null);
  const [, force] = useState(0);

  useEffect(() => { document.title = 'Ask AI · Expense Tracker'; }, []);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'end' });
  }, [messages.length, busy, reduced]);
  useEffect(() => {
    if (!busy) return;
    const t = window.setInterval(() => force((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [busy]);

  const refreshLedger = useCallback(() => {
    for (const key of ['transactions', 'summary', 'transaction', 'audit', 'budgets']) void qc.invalidateQueries({ queryKey: [key] });
  }, [qc]);

  const deliver = useCallback(async (msg: Extract<Msg, { role: 'user' }>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setSince(Date.now());
    try {
      const res = await ai.chat(msg.text, chat.get().conversationId, msg.key);
      chat.set((s) => ({
        ...s, conversationId: res.conversation_id,
        messages: [...s.messages.map((x) => (x.id === msg.id ? { ...x, failed: null } : x)),
          { id: crypto.randomUUID(), role: 'assistant', text: res.reply, actions: res.actions, degraded: res.degraded, followUps: followUpsFor(res.actions) }],
      }));
      if (res.actions.some((a) => WRITE_TYPES.has(a.type))) refreshLedger();
    } catch (e) {
      const why = e instanceof ApiError && e.network ? 'Not sent — no connection to the server. Nothing was saved.'
        : e instanceof ApiError && e.code === 'ai_unavailable' ? errorMessage(e) : `Couldn't get an answer: ${errorMessage(e)}`;
      chat.patch(msg.id, { failed: why });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [refreshLedger]);

  const send = useCallback((raw: string, voice = false) => {
    const text = raw.trim();
    if (!text || inFlight.current) return;
    const msg = { id: crypto.randomUUID(), role: 'user' as const, text, key: crypto.randomUUID(), failed: null, voice };
    chat.push(msg);
    void deliver(msg);
  }, [deliver]);

  // "Ask AI about this report" and similar entry points.
  useEffect(() => {
    const prompt = (location.state as { prompt?: string } | null)?.prompt;
    if (prompt) {
      navigate('.', { replace: true, state: null });
      send(prompt);
    }
  }, [location.state, navigate, send]);

  const onFile = useCallback(async (file: File) => {
    if (inFlight.current) return;
    const att: Attachment = { id: crypto.randomUUID(), name: file.name || 'Photo', kind: /pdf/i.test(file.type) || /\.pdf$/i.test(file.name) ? 'pdf' : 'image', mime: file.type, size: file.size };
    // Two honest steps: local preparation, then one request that uploads and reads the document.
    const stages: Stage[] = ['preparing', 'reading'];
    const statusId = crypto.randomUUID();
    chat.push(
      { id: crypto.randomUUID(), role: 'user', text: att.kind === 'pdf' ? 'Read this invoice' : 'Read this receipt', key: crypto.randomUUID(), attachment: att },
      { id: statusId, role: 'status', label: att.kind === 'pdf' ? 'Reading your invoice' : 'Reading your receipt', stages, current: 'preparing' },
    );
    inFlight.current = true;
    setBusy(true);
    try {
      const prepared = await prepareFile(file);
      const withThumb = { ...att, thumb: prepared.thumb, size: prepared.bytes };
      chat.set((s) => ({ ...s, messages: s.messages.map((m) => (m.role === 'user' && m.attachment?.id === att.id ? { ...m, attachment: withThumb } : m)) }));
      chat.patch(statusId, { current: 'reading' });
      const extraction = await ai.extract({ kind: prepared.kind, mime_type: prepared.mime, data_base64: prepared.base64, filename: file.name || undefined });
      chat.patch(statusId, { current: 'done' });
      chat.push({ id: crypto.randomUUID(), role: 'extraction', attachment: withThumb, extraction });
    } catch (e) {
      const why = e instanceof FileProblem ? e.message
        : e instanceof ApiError && e.code === 'unreadable_document' ? e.message
          : e instanceof ApiError && e.code === 'ai_unavailable' ? 'Document reading is unavailable right now. Try again in a little while, or type the amount instead.'
            : e instanceof ApiError && e.status === 413 ? 'That file is too large. PDFs can be up to 6 MB.'
              : errorMessage(e);
      chat.patch(statusId, { current: 'failed', error: why });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  const decide = useCallback(async (actionId: string, confirm: boolean) => {
    const setD = (v: { state: 'idle' | 'working' | 'deleted' | 'kept'; error?: string | null }) => chat.set((s) => ({ ...s, deletes: { ...s.deletes, [actionId]: v } }));
    setD({ state: 'working' });
    try {
      if (confirm) {
        await ai.confirm(actionId);
        setD({ state: 'deleted' });
        refreshLedger();
      } else {
        await ai.cancel(actionId);
        setD({ state: 'kept' });
      }
    } catch (e) {
      setD({
        state: 'idle',
        error: e instanceof ApiError && e.code === 'version_conflict' ? 'It changed since the assistant found it, so it was not deleted. Ask again to see the latest.'
          : e instanceof ApiError && e.code === 'action_expired' ? 'This confirmation expired. Nothing was deleted — ask again.' : errorMessage(e),
      });
    }
  }, [refreshLedger]);

  const pick = (t: Transaction) => send(`I mean "${t.display_title}" on ${t.occurred_on_local} for ${t.amount} (transaction_id ${t.id}).`);
  const openTxn = (t: Transaction) => open('txn', t.id);
  const empty = messages.length === 0;
  const last = messages[messages.length - 1];
  const first = (profile?.display_name ?? '').split(/\s+/)[0];

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* Ambient field: one soft lime bloom, one violet — the only decorative element in the app. */}
      <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <div className="absolute top-[-10%] left-[30%] size-[520px] rounded-full bg-lime/25 blur-[120px]" />
        <div className="absolute top-[20%] right-[-5%] size-[420px] rounded-full bg-violet/25 blur-[120px]" />
      </div>

      <div className={cn('mx-auto flex w-full max-w-[780px] flex-1 flex-col', empty ? 'justify-center' : 'pt-6')}>
        {empty ? (
          <div className="py-10 md:py-16">
            <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="eyebrow">Your assistant{first ? ` · for ${first}` : ''}</motion.p>
            <motion.h1
              initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
              className="mt-4 font-display text-[60px] leading-[0.88] tracking-[-0.03em] sm:text-[88px] md:text-[112px]"
            >
              Your money,<br /><em className="relative">understood<span className="text-lime-ink">.</span></em>
            </motion.h1>
            <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.2 }} className="mt-6 max-w-md text-[16px] text-muted-foreground">
              Track less. Understand more. Tell me what you spent, snap a receipt, or ask anything about your history.
            </motion.p>
            <ul className="mt-10 divide-y border-y" aria-label="Suggested questions">
              {STARTERS.map((s, i) => (
                <motion.li key={s} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.25 + i * 0.05 }}>
                  <button type="button" onClick={() => send(s)} className="group relative flex w-full items-center gap-4 overflow-hidden py-4 text-left text-[16px] md:text-[18px]">
                    <span aria-hidden className="absolute inset-0 origin-left scale-x-0 bg-lime/35 transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-x-100 group-focus-visible:scale-x-100" />
                    <span className="num relative w-6 pl-1 text-xs text-muted-foreground transition-colors group-hover:text-foreground">0{i + 1}</span>
                    <span className="relative flex-1 transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-2">{s}</span>
                    <ArrowUp className="relative mr-2 size-4 rotate-45 opacity-0 transition-all duration-300 group-hover:rotate-90 group-hover:opacity-100" />
                  </button>
                </motion.li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="flex-1 space-y-7 pb-6" aria-live="polite">
            <div className="flex justify-end">
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => chat.reset()}>New conversation</Button>
            </div>
            {messages.map((m) => (
              <motion.div key={m.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}>
                {m.role === 'user' ? (
                  <div className="flex flex-col items-end gap-1.5">
                    {m.attachment && <AttachmentChip a={m.attachment} />}
                    {!m.attachment && (
                      <div className="max-w-[85%] rounded-[20px] rounded-br-md bg-foreground px-4 py-2.5 text-[15.5px] text-background">
                        {m.voice && <Mic className="mr-1.5 inline size-3.5 -translate-y-px opacity-60" />}{m.text}
                      </div>
                    )}
                    {m.failed && (
                      <div className="flex items-center gap-3 text-xs text-danger">{m.failed}{!m.attachment && <RetryLink disabled={busy} onClick={() => void deliver(m)} />}</div>
                    )}
                  </div>
                ) : m.role === 'assistant' ? (
                  <div className="space-y-4">
                    {m.text && <AssistantText text={m.text} degraded={m.degraded} />}
                    {m.actions.length > 0 && <Actions actions={m.actions} deletes={deletes} onDecide={decide} onPick={pick} onOpen={openTxn} />}
                    {m === last && !!m.followUps?.length && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {m.followUps.map((f) => (
                          <button key={f} type="button" disabled={busy} onClick={() => send(f)} className="rounded-full border bg-card px-3.5 py-1.5 text-[13px] transition-colors hover:border-foreground/30 disabled:opacity-50">{f}</button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : m.role === 'status' ? <StatusLine m={m} />
                  : m.role === 'extraction' ? <ExtractionCard m={m} onOpen={openTxn} />
                    : <ErrorBubble text={m.text} />}
              </motion.div>
            ))}
            {busy && last?.role === 'user' && !last.attachment && <Thinking since={since} />}
            <div ref={endRef} />
          </div>
        )}

        <div className="sticky bottom-[calc(4.9rem+env(safe-area-inset-bottom))] z-10 -mx-4 bg-gradient-to-t from-background via-background/95 to-transparent px-4 pt-5 pb-2 after:absolute after:inset-x-0 after:top-full after:h-28 after:bg-background md:bottom-0 md:-mx-0 md:px-0 md:pt-6 md:pb-6 md:after:hidden">
          <Composer onSend={send} onFile={onFile} busy={busy} autoFocus={!('ontouchstart' in window)} />
          <p className="mt-2 hidden text-center text-[11px] text-muted-foreground md:block">
            The assistant saves through the same checks as manual entries. Deleting always needs your click.
          </p>
        </div>
      </div>
    </div>
  );
}
