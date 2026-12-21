import { useQueryClient } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import { router } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { ApiError } from '../../src/api/client';
import { ai } from '../../src/api/endpoints';
import type { AiAction, AiSummaryAction, Transaction } from '../../src/api/types';
import { useDisplayPrefs } from '../../src/data';
import { errorMessage, formatDate } from '../../src/format';
import { formatMinor, type NumberFormat } from '../../src/money';
import { TransactionRow } from '../../src/screens/TransactionRow';
import { Banner, Button, Chip, Screen, Text } from '../../src/ui/components';
import { MIN_TOUCH, radius, space, useColors } from '../../src/ui/theme';

export const SUGGESTIONS = [
  'How much did I spend this month?',
  'Add ₹200 for lunch.',
  'Show my biggest expenses.',
  'How much did I spend on travel?',
];

type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  actions?: AiAction[];
  degraded?: boolean;
  /** user messages only: the Idempotency-Key, reused on Retry so the server never handles it twice */
  key?: string;
  failed?: string | null;
};

type DeleteState = { state: 'idle' | 'working' | 'deleted' | 'kept'; error?: string | null };

const WRITE_TYPES = new Set(['transaction_created', 'transaction_updated']);

export default function Ask() {
  const c = useColors();
  const qc = useQueryClient();
  const prefs = useDisplayPrefs();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [deletes, setDeletes] = useState<Record<string, DeleteState>>({});
  const inFlight = useRef(false);
  const listRef = useRef<FlatList<ChatMessage>>(null);

  const refreshLedger = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['transactions'] });
    void qc.invalidateQueries({ queryKey: ['summary'] });
    void qc.invalidateQueries({ queryKey: ['transaction'] });
    void qc.invalidateQueries({ queryKey: ['audit'] });
  }, [qc]);

  const deliver = useCallback(async (msg: ChatMessage) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      const res = await ai.chat(msg.text, conversationId, msg.key!);
      setConversationId(res.conversation_id);
      setMessages((m) => [
        ...m.map((x) => (x.id === msg.id ? { ...x, failed: null } : x)),
        { id: Crypto.randomUUID(), role: 'assistant', text: res.reply, actions: res.actions, degraded: res.degraded },
      ]);
      if (res.actions.some((a) => WRITE_TYPES.has(a.type))) refreshLedger();
    } catch (e) {
      const why = e instanceof ApiError && e.network
        ? 'Not sent: no connection to the server. Nothing was saved.'
        : e instanceof ApiError && e.code === 'ai_unavailable' ? errorMessage(e)
          : `Couldn't get an answer: ${errorMessage(e)}`;
      setMessages((m) => m.map((x) => (x.id === msg.id ? { ...x, failed: why } : x)));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }, [conversationId, refreshLedger]);

  const send = useCallback((raw: string) => {
    const text = raw.trim();
    if (!text || inFlight.current) return;
    const msg: ChatMessage = { id: Crypto.randomUUID(), role: 'user', text, key: Crypto.randomUUID(), failed: null };
    setMessages((m) => [...m, msg]);
    setInput('');
    void deliver(msg);
  }, [deliver]);

  const decide = useCallback(async (actionId: string, confirm: boolean) => {
    setDeletes((d) => ({ ...d, [actionId]: { state: 'working' } }));
    try {
      if (confirm) {
        await ai.confirm(actionId);
        setDeletes((d) => ({ ...d, [actionId]: { state: 'deleted' } }));
        refreshLedger();
      } else {
        await ai.cancel(actionId);
        setDeletes((d) => ({ ...d, [actionId]: { state: 'kept' } }));
      }
    } catch (e) {
      const msg = e instanceof ApiError && e.code === 'version_conflict'
        ? 'It was changed since the assistant found it, so it was not deleted. Ask again to see the latest.'
        : e instanceof ApiError && e.code === 'action_expired'
          ? 'This confirmation expired. Nothing was deleted — ask again.' : errorMessage(e);
      setDeletes((d) => ({ ...d, [actionId]: { state: 'idle', error: msg } }));
    }
  }, [refreshLedger]);

  const newChat = () => {
    setMessages([]);
    setConversationId(null);
    setDeletes({});
  };

  return (
    <Screen scroll={false} padded={false}>
      {messages.length === 0 ? (
        <View style={{ flex: 1, padding: space.lg }}>
          <Text v="title" accessibilityRole="header">Ask about your money</Text>
          <Text muted style={{ marginTop: space.sm }}>
            Add expenses, find, change or remove entries, and ask about your spending. Everything is saved through
            the same checks as the rest of the app, and deleting always needs your tap.
          </Text>
          <Text v="label" muted style={{ marginTop: space.xl, marginBottom: space.sm }}>TRY ASKING</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            {SUGGESTIONS.map((s) => <Chip key={s} label={s} onPress={() => send(s)} />)}
          </View>
        </View>
      ) : (
        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(m) => m.id}
          contentContainerStyle={{ padding: space.lg, gap: space.md }}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={<View style={{ alignItems: 'flex-end' }}>
            <Button title="New chat" kind="ghost" onPress={newChat} disabled={sending} />
          </View>}
          ListFooterComponent={sending ? (
            <View style={[styles.bubble, { backgroundColor: c.surface, alignSelf: 'flex-start', flexDirection: 'row', gap: space.sm }]}
              accessibilityLabel="Assistant is working" accessibilityRole="progressbar">
              <ActivityIndicator color={c.primary} /><Text muted>Working on it…</Text>
            </View>) : undefined}
          renderItem={({ item }) => item.role === 'user'
            ? <UserBubble m={item} onRetry={() => void deliver(item)} retryDisabled={sending} />
            : <AssistantBubble m={item} format={prefs.format} dateFormat={prefs.dateFormat} deletes={deletes}
              onDecide={decide} onPick={(t) => send(`I mean "${t.display_title}" on ${t.occurred_on_local} for ${t.amount} (transaction_id ${t.id}).`)} />}
        />
      )}
      <View style={[styles.composer, { borderTopColor: c.border, backgroundColor: c.bg }]}>
        <TextInput
          value={input} onChangeText={setInput} placeholder="e.g. I spent 500 on groceries today"
          placeholderTextColor={c.textMuted} accessibilityLabel="Message the assistant" multiline maxLength={2000}
          style={[styles.input, { color: c.text, backgroundColor: c.surface }]} />
        <Pressable accessibilityRole="button" accessibilityLabel="Send" disabled={sending || !input.trim()}
          onPress={() => send(input)}
          style={[styles.send, { backgroundColor: c.primary, opacity: sending || !input.trim() ? 0.5 : 1 }]}>
          <Text v="heading" color={c.primaryText}>↑</Text>
        </Pressable>
      </View>
    </Screen>
  );
}

function UserBubble({ m, onRetry, retryDisabled }: { m: ChatMessage; onRetry: () => void; retryDisabled: boolean }) {
  const c = useColors();
  return (
    <View style={{ alignSelf: 'flex-end', maxWidth: '85%' }}>
      <View style={[styles.bubble, { backgroundColor: c.primary }]}><Text color={c.primaryText}>{m.text}</Text></View>
      {m.failed ? (
        <View style={{ marginTop: space.xs, alignItems: 'flex-end' }}>
          <Text v="small" color={c.danger}>{m.failed}</Text>
          <Button title="Retry" kind="ghost" onPress={onRetry} disabled={retryDisabled}
            accessibilityHint="Sends the same message again; it will not be handled twice" />
        </View>
      ) : null}
    </View>
  );
}

function AssistantBubble({ m, format, dateFormat, deletes, onDecide, onPick }:
  { m: ChatMessage; format: NumberFormat; dateFormat: string; deletes: Record<string, DeleteState>;
    onDecide: (id: string, confirm: boolean) => void; onPick: (t: Transaction) => void }) {
  const c = useColors();
  return (
    <View style={{ alignSelf: 'flex-start', maxWidth: '95%', gap: space.sm }}>
      <View style={[styles.bubble, { backgroundColor: c.surface }]}><Text>{m.text}</Text></View>
      {m.degraded ? <Banner tone="warning" text="The assistant couldn't finish its answer. The cards below show what was actually done." /> : null}
      {(m.actions ?? []).map((a, i) => (
        <ActionCard key={`${m.id}-${i}`} a={a} format={format} dateFormat={dateFormat} deletes={deletes}
          onDecide={onDecide} onPick={onPick} />
      ))}
    </View>
  );
}

function Card({ title, tone, children }: { title: string; tone?: 'success' | 'warning' | 'danger'; children: React.ReactNode }) {
  const c = useColors();
  const color = tone === 'success' ? c.income : tone === 'warning' ? c.warning : tone === 'danger' ? c.danger : c.textMuted;
  return (
    <View style={[styles.card, { borderColor: c.border, backgroundColor: c.bg }]}>
      <Text v="label" color={color} style={{ marginBottom: space.xs }}>{title.toUpperCase()}</Text>
      {children}
    </View>
  );
}

export function ActionCard({ a, format, dateFormat, deletes, onDecide, onPick }:
  { a: AiAction; format: NumberFormat; dateFormat: string; deletes: Record<string, DeleteState>;
    onDecide: (id: string, confirm: boolean) => void; onPick: (t: Transaction) => void }) {
  const c = useColors();
  switch (a.type) {
    case 'transaction_created':
      return (
        <Card title={a.idempotent_replay ? 'Already saved' : 'Saved to your ledger'} tone="success">
          <TransactionRow t={a.transaction} format={format} />
          {a.possible_duplicates.length > 0
            ? <Text v="small" color={c.warning}>Possible duplicate of {a.possible_duplicates.length} similar entr{a.possible_duplicates.length === 1 ? 'y' : 'ies'} — tap to review.</Text>
            : null}
        </Card>
      );
    case 'transaction_updated':
      return (
        <Card title="Updated" tone="success">
          <TransactionRow t={a.transaction} format={format} />
          <Text v="small" muted>Was {formatMinor(a.previous.amount_minor, a.previous.currency, format)} · {a.previous.display_title}</Text>
        </Card>
      );
    case 'transactions_found':
      return (
        <Card title={a.items.length ? `Found ${a.items.length}${a.has_more ? '+' : ''}` : 'Nothing found'}>
          {a.items.map((t) => <TransactionRow key={t.id} t={t} format={format} />)}
        </Card>
      );
    case 'choose_transaction':
      return (
        <Card title={`Which one should I ${a.purpose}?`} tone="warning">
          {a.items.map((t) => (
            <Pressable key={t.id} accessibilityRole="button"
              accessibilityLabel={`Choose ${t.display_title}, ${formatMinor(t.amount_minor, t.currency, format)}, ${formatDate(t.occurred_on_local, dateFormat)}`}
              onPress={() => onPick(t)} style={({ pressed }) => [styles.pick, { borderColor: c.border, opacity: pressed ? 0.7 : 1 }]}>
              <View style={{ flex: 1 }}>
                <Text numberOfLines={1}>{t.display_title}</Text>
                <Text v="small" muted>{formatDate(t.occurred_on_local, dateFormat)}{t.category ? ` · ${t.category.name}` : ''}</Text>
              </View>
              <Text>{formatMinor(t.amount_minor, t.currency, format)}</Text>
            </Pressable>
          ))}
        </Card>
      );
    case 'confirm_delete': {
      const st = deletes[a.action_id] ?? { state: 'idle' };
      if (st.state === 'deleted') {
        return <Card title="Deleted" tone="success"><Text muted>{a.transaction.display_title} was removed from your ledger.</Text></Card>;
      }
      if (st.state === 'kept') {
        return <Card title="Kept"><Text muted>Nothing was deleted.</Text></Card>;
      }
      return (
        <Card title="Delete this entry?" tone="danger">
          <TransactionRow t={a.transaction} format={format} />
          <Text v="small" muted>Nothing is deleted until you tap Delete.</Text>
          {st.error ? <Text v="small" color={c.danger}>{st.error}</Text> : null}
          <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.sm }}>
            <Button title="Keep" kind="secondary" style={{ flex: 1 }} disabled={st.state === 'working'}
              onPress={() => onDecide(a.action_id, false)} />
            <Button title="Delete" kind="danger" style={{ flex: 1 }} loading={st.state === 'working'}
              onPress={() => onDecide(a.action_id, true)} />
          </View>
        </Card>
      );
    }
    case 'spending_summary':
      return <SummaryCard s={a} format={format} dateFormat={dateFormat} />;
    default:
      return null;
  }
}

function SummaryCard({ s, format, dateFormat }: { s: AiSummaryAction; format: NumberFormat; dateFormat: string }) {
  const c = useColors();
  const money = (m: number) => formatMinor(m, s.currency, format);
  const headline = s.category ? s.category.net_spending_minor : s.net_spending_minor;
  const cmp = s.comparison;
  return (
    <Card title={`${s.label}${s.category ? ` · ${s.category.name}` : ''}`}>
      <Text v="small" muted>{formatDate(s.date_from, dateFormat)} – {formatDate(s.date_to, dateFormat)}</Text>
      <Text v="title" style={{ marginVertical: space.xs, fontVariant: ['tabular-nums'] }}>{money(headline)}</Text>
      <Text v="small" muted>spent (expenses minus refunds)</Text>
      {cmp ? (
        <Text v="small" style={{ marginTop: space.xs }}
          color={cmp.change_minor > 0 ? c.expense : cmp.change_minor < 0 ? c.income : c.textMuted}>
          {cmp.change_minor === 0 ? 'Same as' : `${money(Math.abs(cmp.change_minor))} ${cmp.change_minor > 0 ? 'more' : 'less'} than`}{' '}
          {formatDate(cmp.date_from, dateFormat)} – {formatDate(cmp.date_to, dateFormat)} ({money(cmp.net_spending_minor)}
          {cmp.change_percent ? `, ${cmp.change_minor > 0 ? '+' : ''}${cmp.change_percent}%` : ''})
        </Text>
      ) : null}
      {!s.category ? (
        <View style={{ marginTop: space.sm, gap: 2 }}>
          <Line label="Income" value={money(s.income_total_minor)} />
          <Line label="Net cash flow" value={money(s.net_cash_flow_minor)} />
          {s.by_category.slice(0, 5).map((b) => <Line key={b.name} label={b.name} value={money(b.net_spending_minor)} muted />)}
        </View>
      ) : null}
      {s.biggest_expenses.length ? (
        <View style={{ marginTop: space.sm }}>
          <Text v="label" muted>BIGGEST EXPENSES</Text>
          {s.biggest_expenses.map((t) => <TransactionRow key={t.id} t={t} format={format} />)}
        </View>
      ) : null}
    </Card>
  );
}

function Line({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      <Text v="small" muted={muted}>{label}</Text>
      <Text v="small" style={{ fontVariant: ['tabular-nums'] }}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  bubble: { paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.lg },
  card: { borderWidth: 1, borderRadius: radius.md, padding: space.md, gap: space.xs },
  pick: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: radius.sm, padding: space.sm,
    marginTop: space.xs, minHeight: MIN_TOUCH, gap: space.sm },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: space.sm, padding: space.md, borderTopWidth: 1 },
  input: { flex: 1, minHeight: MIN_TOUCH, maxHeight: 120, borderRadius: radius.md, paddingHorizontal: space.md,
    paddingTop: space.sm, paddingBottom: space.sm, fontSize: 16 },
  send: { width: MIN_TOUCH, height: MIN_TOUCH, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
});
