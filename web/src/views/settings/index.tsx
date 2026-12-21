import { useMemo, useState } from 'react';
import { NavLink, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, LogOut } from 'lucide-react';
import { toast } from 'sonner';
import { auth, users } from '@/api/endpoints';
import type { Preferences } from '@/api/types';
import { useAuth } from '@/auth/AuthProvider';
import { qk } from '@/data';
import { errorMessage } from '@/format';
import { CURRENCIES } from '@/money';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ConfirmDialog, FormField, Notice } from '@/components/app/overlay';
import { ErrorState, PageHeading, RowsSkeleton } from '@/components/app/primitives';
import { cn } from '@/lib/utils';
import { clearChat } from '../assistant/store';
import { AccountsPanel, CategoriesPanel, PaymentMethodsPanel, RecurringPanel } from './money-setup';
import { ItemRow, Panel, SettingRow, SimpleSelect, ToggleRow } from './parts';

const SECTIONS = [
  { id: '', label: 'Profile' },
  { id: 'preferences', label: 'Preferences' },
  { id: 'money', label: 'Accounts & labels' },
  { id: 'notifications', label: 'Notifications & AI' },
  { id: 'security', label: 'Security' },
  { id: 'privacy', label: 'Privacy & data' },
];

function usePrefsPatch() {
  const { prefs, setPrefs } = useAuth();
  return async (body: Record<string, unknown>) => {
    if (!prefs) return;
    try {
      setPrefs(await users.updatePreferences(body));
      toast.success('Saved');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
}

// ---------------------------------------------------------------- profile

function ProfileSection() {
  const { profile, prefs, setProfile } = useAuth();
  const [name, setName] = useState(profile?.display_name ?? '');
  const [full, setFull] = useState(profile?.full_name ?? '');
  const [busy, setBusy] = useState(false);
  const dirty = name.trim() !== (profile?.display_name ?? '') || (full.trim() || null) !== (profile?.full_name ?? null);
  async function save() {
    if (!name.trim()) return toast.error('Display name is required.');
    setBusy(true);
    try {
      setProfile(await users.updateMe({ display_name: name.trim(), full_name: full.trim() || null }));
      toast.success('Profile updated');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const initials = (profile?.display_name ?? '?').split(/\s+/).map((s) => s[0]).join('').slice(0, 2).toUpperCase();
  return (
    <>
      <Panel title="Personal profile" description="How the app greets you.">
        <div className="mb-6 flex items-center gap-4">
          <span className="grid size-16 place-items-center rounded-full bg-violet/40 font-display text-3xl text-violet-ink">{initials}</span>
          <div className="min-w-0">
            <p className="truncate text-lg font-medium">{profile?.display_name}</p>
            <p className="truncate text-sm text-muted-foreground">{profile?.email}</p>
            <p className="mt-1 text-xs text-muted-foreground">Member since {profile ? new Date(profile.created_at).toLocaleDateString() : '—'} · {prefs?.currency}</p>
          </div>
        </div>
        <div className="grid max-w-lg gap-4 sm:grid-cols-2">
          <FormField id="p-name" label="Display name"><Input id="p-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></FormField>
          <FormField id="p-full" label="Full name (optional)"><Input id="p-full" value={full} maxLength={120} onChange={(e) => setFull(e.target.value)} /></FormField>
          <FormField id="p-email" label="Email" hint="Used to sign in." className="sm:col-span-2"><Input id="p-email" value={profile?.email ?? ''} disabled /></FormField>
        </div>
        <Button className="mt-5" onClick={save} disabled={!dirty || busy}>{busy && <Loader2 className="animate-spin" />} Save profile</Button>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- preferences

function PreferencesSection() {
  const { prefs } = useAuth();
  const patch = usePrefsPatch();
  const zones = useMemo(() => {
    try {
      return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone');
    } catch {
      return ['Asia/Kolkata', 'UTC'];
    }
  }, []);
  if (!prefs) return <RowsSkeleton />;
  const tzOptions = (zones.includes(prefs.timezone) ? zones : [prefs.timezone, ...zones]).map((z) => ({ value: z, label: z.replace(/_/g, ' ') }));
  return (
    <>
      <Panel title="Money" description="Used for new entries, totals and reports.">
        <SettingRow label="Default currency" htmlFor="pf-cur"><SimpleSelect id="pf-cur" value={prefs.currency} onChange={(v) => patch({ currency: v })} options={CURRENCIES.map((c) => ({ value: c, label: c }))} /></SettingRow>
        <SettingRow label="Number format" htmlFor="pf-num"><SimpleSelect id="pf-num" value={prefs.number_format} onChange={(v) => patch({ number_format: v })}
          options={[{ value: 'indian', label: 'Indian · 1,00,000.00' }, { value: 'international', label: 'International · 100,000.00' }]} /></SettingRow>
      </Panel>
      <Panel title="Language & region">
        <SettingRow label="Language" htmlFor="pf-lang" hint="Interface language"><SimpleSelect id="pf-lang" value={prefs.ui_language} onChange={(v) => patch({ ui_language: v })}
          options={[{ value: 'en', label: 'English' }, { value: 'hi', label: 'हिन्दी (Hindi)' }]} /></SettingRow>
        <SettingRow label="Timezone" htmlFor="pf-tz" hint="Decides which day an entry belongs to"><SimpleSelect id="pf-tz" value={prefs.timezone} onChange={(v) => patch({ timezone: v })} options={tzOptions} /></SettingRow>
        <SettingRow label="Date format" htmlFor="pf-date"><SimpleSelect id="pf-date" value={prefs.date_format} onChange={(v) => patch({ date_format: v })}
          options={['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'DD MMM YYYY'].map((f) => ({ value: f, label: f }))} /></SettingRow>
        <SettingRow label="Week starts on" htmlFor="pf-week"><SimpleSelect id="pf-week" value={prefs.week_start} onChange={(v) => patch({ week_start: v })}
          options={[{ value: 'monday', label: 'Monday' }, { value: 'sunday', label: 'Sunday' }]} /></SettingRow>
      </Panel>
      <Panel title="Appearance">
        <SettingRow label="Theme" htmlFor="pf-theme"><SimpleSelect id="pf-theme" value={prefs.theme} onChange={(v) => patch({ theme: v as Preferences['theme'] })}
          options={[{ value: 'system', label: 'Match device' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} /></SettingRow>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- notifications & AI

function NotificationsSection() {
  const { prefs } = useAuth();
  const patch = usePrefsPatch();
  if (!prefs) return <RowsSkeleton />;
  const n = prefs.notifications;
  const langs = prefs.input_languages;
  const toggleLang = (l: 'en' | 'hi' | 'hinglish') => {
    const next = langs.includes(l) ? langs.filter((x) => x !== l) : [...langs, l];
    if (next.length) void patch({ input_languages: next });
  };
  return (
    <>
      <Panel title="Notifications" description="Budget alerts always appear in the bell at the top of the app.">
        <Notice className="mb-2">Email is turned off for this app, so email notifications are not sent.</Notice>
        <ToggleRow id="n-week" label="Weekly summary email" checked={!!n.weekly_summary_email} onChange={(v) => patch({ notifications: { weekly_summary_email: v } })} disabled />
        <ToggleRow id="n-prod" label="Product updates email" checked={!!n.product_updates_email} onChange={(v) => patch({ notifications: { product_updates_email: v } })} disabled />
        <ToggleRow id="n-push" label="Reminders on the mobile app" hint="Applies to the phone app" checked={!!n.push_reminders} onChange={(v) => patch({ notifications: { push_reminders: v } })} />
      </Panel>
      <Panel title="AI assistant" description="What the assistant may use when it answers you.">
        <ToggleRow id="ai-pers" label="Personalised answers" hint="Let the assistant consider your past patterns when suggesting categories"
          checked={!!prefs.privacy.ai_personalization_opt_in} onChange={(v) => patch({ privacy: { ai_personalization_opt_in: v } })} />
        <div className="border-b py-3.5 last:border-b-0">
          <p className="text-sm">Languages you type in</p>
          <p className="mt-0.5 text-xs text-muted-foreground">The assistant understands these (at least one).</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {([['en', 'English'], ['hi', 'Hindi'], ['hinglish', 'Hinglish']] as const).map(([v, l]) => (
              <button key={v} type="button" aria-pressed={langs.includes(v)} onClick={() => toggleLang(v)}
                className={cn('h-8 rounded-full border px-3.5 text-[13px] transition-colors', langs.includes(v) ? 'border-foreground bg-foreground text-background' : 'bg-card hover:border-foreground/30')}>{l}</button>
            ))}
          </div>
        </div>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- security

function SecuritySection() {
  const qc = useQueryClient();
  const sessions = useQuery({ queryKey: qk.sessions, queryFn: auth.sessions });
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  async function change() {
    if (!current || next.length < 10) return toast.error('Enter your current password and a new one of 10+ characters.');
    setBusy(true);
    try {
      const r = await auth.changePassword(current, next);
      setCurrent('');
      setNext('');
      toast.success(r.message);
      await qc.invalidateQueries({ queryKey: qk.sessions });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      toast.success('Signed out');
      await qc.invalidateQueries({ queryKey: qk.sessions });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <>
      <Panel title="Password" description="10 or more characters. Other devices are signed out when it changes.">
        <form className="grid max-w-lg gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void change(); }}>
          <FormField id="s-cur" label="Current password"><Input id="s-cur" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></FormField>
          <FormField id="s-new" label="New password"><Input id="s-new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></FormField>
          <div><Button type="submit" disabled={busy}>{busy && <Loader2 className="animate-spin" />} Change password</Button></div>
        </form>
      </Panel>
      <Panel title="Signed-in devices" action={<Button size="sm" variant="outline" onClick={() => run(auth.revokeOthers)}>Sign out others</Button>}>
        {sessions.isLoading ? <RowsSkeleton rows={2} /> : sessions.error ? <ErrorState error={sessions.error} onRetry={() => sessions.refetch()} /> : (
          <div className="divide-y">
            {(sessions.data ?? []).map((s) => (
              <ItemRow key={s.id} title={s.device_name ?? s.platform ?? 'Device'}
                meta={`Signed in ${new Date(s.created_at).toLocaleDateString()}${s.last_seen_at ? ` · active ${new Date(s.last_seen_at).toLocaleDateString()}` : ''}`}
                trailing={s.current ? <Badge variant="secondary">This browser</Badge> : <Button size="sm" variant="ghost" onClick={() => run(() => auth.revokeSession(s.id))}>Sign out</Button>} />
            ))}
          </div>
        )}
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- privacy

function PrivacySection() {
  const { prefs, signOut } = useAuth();
  const patch = usePrefsPatch();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'export' | 'delete' | 'confirm' | null>(null);
  const [deletion, setDeletion] = useState<{ token: string; phrase: string; scope: string[]; notice: string } | null>(null);
  const [typed, setTyped] = useState('');
  async function exportData() {
    if (!password) return toast.error('Enter your password to confirm it is you.');
    setBusy('export');
    try {
      await auth.reauthenticate(password);
      const json = await users.exportData();
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `expense-tracker-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      toast.success('Export downloaded', { description: 'It contains your full financial history — keep it safe.' });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }
  async function startDeletion() {
    if (!password) return toast.error('Enter your password first.');
    setBusy('delete');
    try {
      const r = await users.requestDeletion(password);
      setDeletion({ token: r.confirmation_token, phrase: r.confirm_phrase, scope: r.scope, notice: r.retention_notice });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }
  async function confirmDeletion() {
    if (!deletion || typed !== deletion.phrase) return;
    setBusy('confirm');
    try {
      await users.confirmDeletion(deletion.token, typed);
      clearChat();
      await signOut({ remote: false, notice: 'Your account was deleted.' });
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(null);
    }
  }
  return (
    <>
      {prefs && (
        <Panel title="Privacy">
          <ToggleRow id="pv-an" label="Share anonymous usage analytics" checked={!!prefs.privacy.analytics_opt_in} onChange={(v) => patch({ privacy: { analytics_opt_in: v } })} />
          <ToggleRow id="pv-hide" label="Hide amounts on Home (mobile app)" checked={!!prefs.privacy.hide_amounts_on_home} onChange={(v) => patch({ privacy: { hide_amounts_on_home: v } })} />
        </Panel>
      )}
      <Panel title="Your data" description="Export everything we store, or delete your account. Both need your password.">
        <div className="max-w-sm space-y-4">
          <FormField id="pv-pw" label="Password"><Input id="pv-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></FormField>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={exportData} disabled={!!busy}>{busy === 'export' && <Loader2 className="animate-spin" />} Export my data</Button>
            <Button variant="destructive" onClick={startDeletion} disabled={!!busy}>{busy === 'delete' && <Loader2 className="animate-spin" />} Delete account…</Button>
          </div>
        </div>
      </Panel>
      <ConfirmDialog open={!!deletion} onOpenChange={(v) => { if (!v) { setDeletion(null); setTyped(''); } }} title="Delete your account?" danger busy={busy === 'confirm'}
        confirmLabel="Permanently delete" onConfirm={confirmDeletion} body={deletion ? `This permanently deletes: ${deletion.scope.join(', ')}.` : ''}>
        {deletion && (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">{deletion.notice}</p>
            <FormField id="pv-phrase" label={<>Type <strong className="text-foreground">{deletion.phrase}</strong> to confirm</>}>
              <Input id="pv-phrase" value={typed} onChange={(e) => setTyped(e.target.value)} />
            </FormField>
          </div>
        )}
      </ConfirmDialog>
    </>
  );
}

// ---------------------------------------------------------------- layout

export default function SettingsView() {
  const { section = '' } = useParams();
  const { signOut } = useAuth();
  const [confirm, setConfirm] = useState(false);
  const current = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];
  return (
    <div className="space-y-10">
      <PageHeading eyebrow="Settings" title={current.label}>
        <Button variant="ghost" onClick={() => setConfirm(true)}><LogOut /> Sign out</Button>
      </PageHeading>
      <div className="grid gap-8 lg:grid-cols-[200px_1fr] lg:gap-12">
        <nav aria-label="Settings sections" className="scrollbar-none -mx-4 flex gap-1 overflow-x-auto px-4 lg:mx-0 lg:flex-col lg:px-0">
          {SECTIONS.map((s) => (
            <NavLink key={s.id} to={`/settings${s.id ? `/${s.id}` : ''}`} end
              className={({ isActive }) => cn('shrink-0 rounded-full px-3.5 py-1.5 text-[13.5px] whitespace-nowrap transition-colors lg:rounded-lg lg:px-3 lg:py-2',
                isActive ? 'bg-foreground text-background lg:bg-secondary lg:font-medium lg:text-foreground' : 'text-muted-foreground hover:text-foreground')}>
              {s.label}
            </NavLink>
          ))}
        </nav>
        <div className="min-w-0">
          {section === '' && <ProfileSection />}
          {section === 'preferences' && <PreferencesSection />}
          {section === 'money' && <><AccountsPanel /><CategoriesPanel /><PaymentMethodsPanel /><RecurringPanel /></>}
          {section === 'notifications' && <NotificationsSection />}
          {section === 'security' && <SecuritySection />}
          {section === 'privacy' && <PrivacySection />}
        </div>
      </div>
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title="Sign out?" body="You can sign back in any time." confirmLabel="Sign out"
        onConfirm={() => { setConfirm(false); clearChat(); void signOut(); }} />
    </div>
  );
}
