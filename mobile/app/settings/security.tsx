import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { auth } from '../../src/api/endpoints';
import { useAuth } from '../../src/auth/AuthProvider';
import { qk } from '../../src/data';
import { errorMessage } from '../../src/format';
import { Banner, Button, Chip, Divider, ErrorState, Field, Loading, Row, Screen, Section } from '../../src/ui/components';
import { space } from '../../src/ui/theme';

export default function Security() {
  const qc = useQueryClient();
  const { signOut } = useAuth();
  const sessions = useQuery({ queryKey: qk.sessions, queryFn: auth.sessions });
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [msg, setMsg] = useState<{ text: string; tone: 'info' | 'danger' } | null>(null);
  const [busy, setBusy] = useState(false);

  async function changePassword() {
    if (!current || next.length < 10) return setMsg({ text: 'Enter your current password and a new one of 10+ characters.', tone: 'danger' });
    setBusy(true);
    try {
      const r = await auth.changePassword(current, next);
      setCurrent('');
      setNext('');
      setMsg({ text: r.message, tone: 'info' });
      await qc.invalidateQueries({ queryKey: qk.sessions });
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string, isCurrent: boolean) {
    try {
      if (isCurrent) return void signOut();
      await auth.revokeSession(id);
      await qc.invalidateQueries({ queryKey: qk.sessions });
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'danger' });
    }
  }

  async function revokeOthers() {
    try {
      const r = await auth.revokeOthers();
      setMsg({ text: r.message, tone: 'info' });
      await qc.invalidateQueries({ queryKey: qk.sessions });
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'danger' });
    }
  }

  return (
    <Screen>
      {msg ? <Banner text={msg.text} tone={msg.tone} /> : null}
      <Section title="Change password">
        <Field label="Current password" value={current} onChangeText={setCurrent} secureTextEntry autoComplete="current-password" />
        <Field label="New password" value={next} onChangeText={setNext} secureTextEntry autoComplete="new-password" hint="10+ characters. Other devices will be signed out." />
        <Button title="Change password" onPress={changePassword} loading={busy} />
      </Section>
      <Section title="Signed-in devices">
        {sessions.isLoading ? <Loading /> : sessions.error ? <ErrorState error={sessions.error} onRetry={() => sessions.refetch()} /> : (
          <>
            {(sessions.data ?? []).map((s) => (
              <React.Fragment key={s.id}>
                <Row title={s.device_name ?? s.platform ?? 'Device'}
                  subtitle={`Signed in ${new Date(s.created_at).toLocaleDateString()}${s.last_seen_at ? ` · active ${new Date(s.last_seen_at).toLocaleDateString()}` : ''}`}
                  right={s.current ? <Chip label="This device" tone="info" /> : <Button title="Sign out" kind="ghost" onPress={() => revoke(s.id, false)} />} />
                <Divider />
              </React.Fragment>
            ))}
            <Button title="Sign out all other devices" kind="secondary" onPress={revokeOthers} style={{ marginTop: space.md }} />
          </>
        )}
      </Section>
    </Screen>
  );
}
