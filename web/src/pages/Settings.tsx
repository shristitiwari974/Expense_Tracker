import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { auth, users } from '../api/endpoints';
import type { Preferences } from '../api/types';
import { useAuth } from '../auth/AuthProvider';
import { qk } from '../data';
import { errorMessage } from '../format';
import { CURRENCIES } from '../money';
import { Banner, Button, Chip, ConfirmModal, ErrorState, Field, Loading, PageHead, Row, Section, Select, Toggle } from '../ui/components';

/* ---------------------------------------------------------------- Profile hub */

export function ProfilePage() {
  const { profile, prefs, signOut } = useAuth();
  const [confirm, setConfirm] = useState(false);
  const chevron = <span className="muted">›</span>;
  return (
    <div className="page">
      <PageHead title={profile?.display_name ?? 'Profile'} />
      <div className="muted">{profile?.email}</div>
      <div className="small muted">{prefs?.currency} · {prefs?.timezone}</div>

      <Section title="Money setup">
        <Row title="Accounts" subtitle="Bank, cards, cash, wallets, UPI" to="/manage/accounts" right={chevron} />
        <Row title="Categories" to="/manage/categories" right={chevron} />
        <Row title="Payment methods" to="/manage/payment-methods" right={chevron} />
        <Row title="Recurring" subtitle="Rent, salary, subscriptions" to="/manage/recurring" right={chevron} />
      </Section>
      <Section title="Account">
        <Row title="Preferences" subtitle="Currency, timezone, date format, theme" to="/settings/preferences" right={chevron} />
        <Row title="Security" subtitle="Password and signed-in devices" to="/settings/security" right={chevron} />
        <Row title="Privacy & data" subtitle="Export or delete your data" to="/settings/privacy" right={chevron} />
        <Row title={<span className="danger-text">Sign out</span>} onClick={() => setConfirm(true)} />
      </Section>

      <ConfirmModal open={confirm} title="Sign out?" confirmLabel="Sign out" danger message="You can sign back in any time."
        onCancel={() => setConfirm(false)} onConfirm={() => { setConfirm(false); void signOut(); }} />
    </div>
  );
}

/* ---------------------------------------------------------------- Preferences */

export function PreferencesPage() {
  const { prefs, setPrefs } = useAuth();
  const [err, setErr] = useState<string | null>(null);
  const [tz, setTz] = useState(prefs?.timezone ?? '');
  if (!prefs) return <div className="page"><Loading /></div>;

  async function patch(body: Record<string, unknown>) {
    setErr(null);
    try {
      setPrefs(await users.updatePreferences(body));
    } catch (e) {
      setErr(errorMessage(e));
    }
  }

  const toggle = (group: 'notifications' | 'privacy', key: string, label: string, locked?: boolean) => (
    <Toggle key={key} label={label} checked={!!(prefs[group] as Record<string, boolean>)[key]} disabled={locked}
      onChange={(v) => patch({ [group]: { [key]: v } })} />
  );

  return (
    <div className="page">
      <PageHead title="Preferences" />
      {err ? <Banner text={err} tone="danger" /> : null}
      <Section title="Money">
        <Select label="Default currency" value={prefs.currency} options={CURRENCIES.map((c) => ({ value: c, label: c }))}
          onChange={(v) => v && patch({ currency: v })} />
        <Select label="Number format" value={prefs.number_format} onChange={(v) => v && patch({ number_format: v })}
          options={[{ value: 'indian', label: 'Indian (1,00,000.00)' }, { value: 'international', label: 'International (100,000.00)' }]} />
      </Section>
      <Section title="Date & time">
        <Field label="Timezone" value={tz} onChange={setTz} onBlur={() => tz.trim() && tz.trim() !== prefs.timezone && patch({ timezone: tz.trim() })}
          hint="IANA name, e.g. Asia/Kolkata" />
        <Select label="Date format" value={prefs.date_format} onChange={(v) => v && patch({ date_format: v })}
          options={['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'DD MMM YYYY'].map((f) => ({ value: f, label: f }))} />
        <Select label="Week starts on" value={prefs.week_start} onChange={(v) => v && patch({ week_start: v })}
          options={[{ value: 'monday', label: 'Monday' }, { value: 'sunday', label: 'Sunday' }]} />
      </Section>
      <Section title="Look">
        <Select label="Theme" value={prefs.theme} onChange={(v) => v && patch({ theme: v as Preferences['theme'] })}
          options={[{ value: 'system', label: 'Match device' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
      </Section>
      <Section title="Privacy">
        {toggle('privacy', 'analytics_opt_in', 'Share anonymous usage analytics')}
        {toggle('privacy', 'hide_amounts_on_home', 'Hide amounts on Home')}
      </Section>
    </div>
  );
}

/* ---------------------------------------------------------------- Security */

export function SecurityPage() {
  const qc = useQueryClient();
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

  async function run(fn: () => Promise<{ message: string } | void>) {
    try {
      const r = await fn();
      if (r) setMsg({ text: r.message, tone: 'info' });
      await qc.invalidateQueries({ queryKey: qk.sessions });
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'danger' });
    }
  }

  return (
    <div className="page">
      <PageHead title="Security" />
      {msg ? <Banner text={msg.text} tone={msg.tone} /> : null}
      <Section title="Change password">
        <Field label="Current password" type="password" value={current} onChange={setCurrent} autoComplete="current-password" />
        <Field label="New password" type="password" value={next} onChange={setNext} autoComplete="new-password"
          hint="10+ characters. Other devices will be signed out." />
        <Button onClick={changePassword} loading={busy}>Change password</Button>
      </Section>
      <Section title="Signed-in devices">
        {sessions.isLoading ? <Loading /> : sessions.error ? <ErrorState error={sessions.error} onRetry={() => sessions.refetch()} /> : (
          <>
            {(sessions.data ?? []).map((s) => (
              <Row key={s.id} title={s.device_name ?? s.platform ?? 'Device'}
                subtitle={`Signed in ${new Date(s.created_at).toLocaleDateString()}${s.last_seen_at ? ` · active ${new Date(s.last_seen_at).toLocaleDateString()}` : ''}`}
                right={s.current ? <Chip label="This browser" tone="info" />
                  : <Button kind="ghost" small onClick={() => run(() => auth.revokeSession(s.id))}>Sign out</Button>} />
            ))}
            <div style={{ marginTop: 12 }}>
              <Button kind="secondary" onClick={() => run(auth.revokeOthers)}>Sign out all other devices</Button>
            </div>
          </>
        )}
      </Section>
    </div>
  );
}

/* ---------------------------------------------------------------- Privacy */

export function PrivacyPage() {
  const { signOut } = useAuth();
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState<{ text: string; tone: 'info' | 'danger' } | null>(null);
  const [busy, setBusy] = useState<'export' | 'delete' | 'confirm' | null>(null);
  const [deletion, setDeletion] = useState<{ token: string; phrase: string; scope: string[]; notice: string } | null>(null);
  const [typed, setTyped] = useState('');

  async function exportData() {
    if (!password) return setMsg({ text: 'Enter your password to confirm it is you.', tone: 'danger' });
    setBusy('export');
    setMsg(null);
    try {
      await auth.reauthenticate(password);
      const json = await users.exportData();
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `expense-tracker-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setMsg({ text: 'Export downloaded. Keep the file somewhere safe — it contains your full financial history.', tone: 'info' });
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  }

  async function startDeletion() {
    if (!password) return setMsg({ text: 'Enter your password first.', tone: 'danger' });
    setBusy('delete');
    setMsg(null);
    try {
      const r = await users.requestDeletion(password);
      setDeletion({ token: r.confirmation_token, phrase: r.confirm_phrase, scope: r.scope, notice: r.retention_notice });
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  }

  async function confirmDeletion() {
    if (!deletion || typed !== deletion.phrase) return;
    setBusy('confirm');
    try {
      await users.confirmDeletion(deletion.token, typed);
      await signOut({ remote: false, notice: 'Your account was deleted.' });
    } catch (e) {
      setMsg({ text: errorMessage(e), tone: 'danger' });
      setBusy(null);
    }
  }

  return (
    <div className="page">
      <PageHead title="Privacy & data" />
      {msg ? <Banner text={msg.text} tone={msg.tone} /> : null}
      <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password"
        hint="Required for export and deletion." />
      <Section title="Export">
        <p className="muted">Download everything we store about you as a JSON file.</p>
        <Button kind="secondary" onClick={exportData} loading={busy === 'export'}>Export my data</Button>
      </Section>
      <Section title="Delete account">
        {!deletion ? (
          <>
            <p className="muted">Permanently deletes your account and all financial records. This cannot be undone.</p>
            <Button kind="danger" onClick={startDeletion} loading={busy === 'delete'}>Delete my account…</Button>
          </>
        ) : (
          <>
            <Banner tone="danger" text={`This will permanently delete: ${deletion.scope.join(', ')}.`} />
            <p className="small muted">{deletion.notice}</p>
            <Field label={`Type “${deletion.phrase}” to confirm`} value={typed} onChange={setTyped} />
            <div className="modal-actions">
              <Button kind="secondary" onClick={() => { setDeletion(null); setTyped(''); }}>Cancel</Button>
              <Button kind="danger" onClick={confirmDeletion} disabled={typed !== deletion.phrase} loading={busy === 'confirm'}>Permanently delete</Button>
            </div>
          </>
        )}
      </Section>
    </div>
  );
}
