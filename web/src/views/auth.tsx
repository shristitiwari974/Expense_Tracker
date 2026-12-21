import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'motion/react';
import { Loader2 } from 'lucide-react';
import { ApiError } from '@/api/client';
import { auth } from '@/api/endpoints';
import { useAuth } from '@/auth/AuthProvider';
import { errorMessage } from '@/format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField, Notice } from '@/components/app/overlay';
import { Logo } from '@/components/app/shell';

const slowHint = (e: unknown) => (e instanceof ApiError && e.network
  ? `${errorMessage(e)} The server may be waking up after a quiet spell — wait a moment and try again.` : errorMessage(e));

/** Split layout: an editorial panel (desktop) and the form. */
function AuthLayout({ title, sub, children, foot }: { title: ReactNode; sub: string; children: ReactNode; foot: ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.1fr_1fr]">
      <aside className="relative hidden overflow-hidden bg-foreground p-12 text-background lg:flex lg:flex-col">
        <div aria-hidden className="absolute -right-32 -bottom-32 size-[520px] rounded-full bg-lime opacity-30 blur-[100px]" />
        <div aria-hidden className="absolute top-24 -left-24 size-[360px] rounded-full bg-violet opacity-30 blur-[100px]" />
        <span className="relative"><Logo className="[&>span:first-child]:bg-background [&>span:first-child]:text-foreground" /></span>
        <div className="relative mt-auto">
          <motion.p initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
            className="font-display text-[88px] leading-[0.88] tracking-[-0.03em]">
            Track less.<br /><em className="opacity-70">Understand more.</em>
          </motion.p>
          <div className="mt-10 max-w-md space-y-3 text-[15px] opacity-70">
            <p>“I spent ₹450 on dinner and ₹200 on a cab.”</p>
            <p className="pl-6">→ Two entries, filed under Food & Dining and Travel.</p>
          </div>
        </div>
      </aside>
      <main className="flex flex-col px-6 py-8 sm:px-12">
        <span className="lg:hidden"><Logo /></span>
        <div className="mx-auto my-auto w-full max-w-sm py-12">
          <h1 className="font-display text-[52px] leading-[0.95]">{title}</h1>
          <p className="mt-3 text-muted-foreground">{sub}</p>
          <div className="mt-8">{children}</div>
          <p className="mt-8 text-center text-sm text-muted-foreground">{foot}</p>
        </div>
      </main>
    </div>
  );
}

export function SignInView() {
  const { signIn, notice, clearNotice } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) return setError('Enter your email and password.');
    setBusy(true);
    setError(null);
    clearNotice();
    try {
      await signIn(email.trim(), password);
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'email_not_verified' ? 'This account has not verified its email address yet, so it cannot sign in.' : slowHint(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout title="Welcome back." sub="Sign in to your ledger." foot={<>No account yet? <Link to="/register" className="font-medium text-foreground underline-offset-4 hover:underline">Create one</Link></>}>
      <form onSubmit={submit} noValidate className="space-y-4">
        {notice && <Notice tone="warning">{notice}</Notice>}
        {error && <Notice tone="danger">{error}</Notice>}
        <FormField id="email" label="Email"><Input id="email" type="email" autoComplete="email" inputMode="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} className="h-11 bg-card" /></FormField>
        <FormField id="password" label="Password"><Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className="h-11 bg-card" /></FormField>
        <Button type="submit" className="h-11 w-full text-[15px]" disabled={busy}>{busy && <Loader2 className="animate-spin" />} Sign in</Button>
      </form>
    </AuthLayout>
  );
}

function deviceTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
  } catch {
    return 'Asia/Kolkata';
  }
}

export function RegisterView() {
  const { signIn } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const fe: Record<string, string> = {};
    if (!name.trim()) fe.display_name = 'Enter your name';
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) fe.email = 'Enter a valid email';
    if (password.length < 10) fe.password = 'Use at least 10 characters';
    setErrors(fe);
    if (Object.keys(fe).length) return;
    setBusy(true);
    setError(null);
    try {
      await auth.register({ email: email.trim(), password, display_name: name.trim(), timezone: deviceTimezone() });
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) setErrors(Object.fromEntries(Object.entries(err.fieldErrors()).map(([k, v]) => [k, v[0]])));
      setError(slowHint(err));
      setBusy(false);
      return;
    }
    try {
      await signIn(email.trim(), password);
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'email_not_verified' ? 'Account created. Check your email to verify it, then sign in.' : slowHint(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout title="Start fresh." sub="Your data stays private to your account. Export or delete it any time."
      foot={<>Already have an account? <Link to="/" className="font-medium text-foreground underline-offset-4 hover:underline">Sign in</Link></>}>
      <form onSubmit={submit} noValidate className="space-y-4">
        {error && <Notice tone="danger">{error}</Notice>}
        <FormField id="name" label="Name" error={errors.display_name}><Input id="name" autoComplete="name" maxLength={60} autoFocus value={name} onChange={(e) => setName(e.target.value)} className="h-11 bg-card" /></FormField>
        <FormField id="email" label="Email" error={errors.email}><Input id="email" type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} className="h-11 bg-card" /></FormField>
        <FormField id="password" label="Password" error={errors.password} hint="10+ characters. Avoid common passwords.">
          <Input id="password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className="h-11 bg-card" />
        </FormField>
        <Button type="submit" className="h-11 w-full text-[15px]" disabled={busy}>{busy && <Loader2 className="animate-spin" />} Create account</Button>
      </form>
    </AuthLayout>
  );
}
