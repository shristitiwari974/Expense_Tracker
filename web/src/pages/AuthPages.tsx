import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../api/client';
import { auth } from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { errorMessage } from '../format';
import { Banner, Button, Field } from '../ui/components';

function slowServerHint(e: unknown): string {
  return e instanceof ApiError && e.network
    ? `${errorMessage(e)} The server may be waking up after a quiet spell. Wait a moment and try again.`
    : errorMessage(e);
}

export function SignIn() {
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
      setError(err instanceof ApiError && err.code === 'email_not_verified'
        ? 'This account has not verified its email address yet, so it cannot sign in.' : slowServerHint(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <h1 className="display">Expense Tracker</h1>
      <p className="muted" style={{ marginBottom: 28 }}>Sign in to your ledger.</p>
      {notice ? <Banner text={notice} tone="warning" /> : null}
      {error ? <Banner text={error} tone="danger" /> : null}
      <form onSubmit={submit} noValidate>
        <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" inputMode="email" autoFocus />
        <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" />
        <Button type="submit" block loading={busy}>Sign in</Button>
      </form>
      <p style={{ marginTop: 24, textAlign: 'center' }}>No account yet? <Link to="/register">Create one</Link></p>
    </div>
  );
}

function deviceTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
  } catch {
    return 'Asia/Kolkata';
  }
}

export function Register() {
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
      if (err instanceof ApiError && err.status === 422) {
        setErrors(Object.fromEntries(Object.entries(err.fieldErrors()).map(([k, v]) => [k, v[0]])));
      }
      setError(slowServerHint(err));
      setBusy(false);
      return;
    }
    // The server verifies new accounts at sign-up when email is turned off, so sign straight in.
    try {
      await signIn(email.trim(), password);
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'email_not_verified'
        ? 'Account created. Check your email to verify it, then sign in.' : slowServerHint(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <h1>Create your account</h1>
      <p className="muted" style={{ marginBottom: 24 }}>Your data stays private to your account. You can export or delete it at any time.</p>
      {error ? <Banner text={error} tone="danger" /> : null}
      <form onSubmit={submit} noValidate>
        <Field label="Name" value={name} onChange={setName} autoComplete="name" error={errors.display_name} maxLength={60} autoFocus />
        <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" inputMode="email" error={errors.email} />
        <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="new-password"
          error={errors.password} hint="10+ characters. Avoid common passwords." />
        <Button type="submit" block loading={busy}>Create account</Button>
      </form>
      <p style={{ marginTop: 24, textAlign: 'center' }}>Already have an account? <Link to="/">Sign in</Link></p>
    </div>
  );
}
