import { useEffect, useId, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../api/client';
import { errorMessage } from '../format';
import { formatMinor, type NumberFormat } from '../money';

type BtnKind = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({ children, kind = 'primary', loading, block, small, className = '', ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { kind?: BtnKind; loading?: boolean; block?: boolean; small?: boolean }) {
  const cls = ['btn', kind !== 'primary' ? kind : '', block ? 'block' : '', small ? 'small' : '', className].filter(Boolean).join(' ');
  return (
    <button type="button" className={cls} disabled={loading || rest.disabled} aria-busy={loading || undefined} {...rest}>
      {loading ? <span className="spinner" aria-hidden /> : null}
      {children}
    </button>
  );
}

export function ButtonLink({ to, children, kind = 'primary', small }: { to: string; children: ReactNode; kind?: BtnKind; small?: boolean }) {
  return <Link to={to} className={['btn', kind !== 'primary' ? kind : '', small ? 'small' : ''].filter(Boolean).join(' ')}>{children}</Link>;
}

type FieldProps = {
  label: string; value: string; onChange: (v: string) => void; error?: string; hint?: string; multiline?: boolean;
  type?: string; placeholder?: string; autoComplete?: string; maxLength?: number; autoFocus?: boolean;
  inputMode?: 'text' | 'decimal' | 'numeric' | 'email'; onBlur?: () => void; className?: string;
};

export function Field({ label, value, onChange, error, hint, multiline, className = '', ...rest }: FieldProps) {
  const id = useId();
  const cls = `input ${error ? 'error' : ''} ${className}`;
  const describedBy = error ? `${id}-err` : hint ? `${id}-hint` : undefined;
  const common = { id, className: cls, value, 'aria-invalid': !!error, 'aria-describedby': describedBy };
  return (
    <div className="field">
      <label className="label" htmlFor={id}>{label}</label>
      {multiline
        ? <textarea {...common} placeholder={rest.placeholder} maxLength={rest.maxLength} onBlur={rest.onBlur}
            onChange={(e) => onChange(e.target.value)} />
        : <input {...common} {...rest} onChange={(e) => onChange(e.target.value)} />}
      {error ? <div id={`${id}-err`} className="err">{error}</div> : hint ? <div id={`${id}-hint`} className="hint small muted">{hint}</div> : null}
    </div>
  );
}

export type Option<T extends string> = { value: T; label: string };

export function Select<T extends string>({ label, value, options, onChange, allowNone, placeholder, error }:
  { label: string; value: T | null; options: Option<T>[]; onChange: (v: T | null) => void; allowNone?: boolean;
    placeholder?: string; error?: string }) {
  const id = useId();
  return (
    <div className="field">
      <label className="label" htmlFor={id}>{label}</label>
      <select id={id} className={`input ${error ? 'error' : ''}`} value={value ?? ''} aria-invalid={!!error}
        onChange={(e) => onChange(e.target.value ? (e.target.value as T) : null)}>
        {allowNone || value === null ? <option value="">{placeholder ?? 'None'}</option> : null}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {error ? <div className="err">{error}</div> : null}
    </div>
  );
}

export function Toggle({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="check">
      <span>{label}</span>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function Segmented<T extends string>({ options, value, onChange, label }:
  { options: Option<T>[]; value: T; onChange: (v: T) => void; label?: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? 'on' : ''}
          onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

export function Chip({ label, selected, onClick, tone }: { label: string; selected?: boolean; onClick?: () => void; tone?: 'warning' | 'info' }) {
  if (!onClick) return <span className={`chip static ${tone ?? ''}`}>{label}</span>;
  return <button type="button" className={`chip ${selected ? 'selected' : ''}`} aria-pressed={selected} onClick={onClick}>{label}</button>;
}

export function Banner({ text, tone = 'info', action }: { text: string; tone?: 'info' | 'warning' | 'danger'; action?: ReactNode }) {
  return <div className={`banner ${tone}`} role={tone === 'danger' ? 'alert' : 'status'}><span>{text}</span>{action}</div>;
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <div className="center muted" role="status"><span className="spinner" aria-hidden />{label}</div>;
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const waking = error instanceof ApiError && error.network;
  return (
    <div className="center">
      <div className="danger-text">{errorMessage(error)}</div>
      {waking ? <div className="small muted">The server may be waking up after a quiet spell. This can take up to a minute.</div> : null}
      {onRetry ? <Button kind="secondary" small onClick={onRetry}>Try again</Button> : null}
    </div>
  );
}

export function EmptyState({ title, message }: { title: string; message?: string }) {
  return <div className="center"><h2>{title}</h2>{message ? <div className="muted">{message}</div> : null}</div>;
}

export function Money({ minor, currency, format, typeHint, signed, className = '' }:
  { minor: number; currency: string; format: NumberFormat; typeHint?: string; signed?: boolean; className?: string }) {
  const sign = signed && typeHint === 'expense' ? '−' : signed && (typeHint === 'income' || typeHint === 'refund') ? '+' : '';
  return <span className={`tabular ${typeHint ?? ''} ${className}`}>{sign}{formatMinor(minor, currency, format)}</span>;
}

export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      <div className="section-head"><h2>{title}</h2>{action}</div>
      {children}
    </section>
  );
}

export function Row({ title, subtitle, left, right, onClick, to }:
  { title: ReactNode; subtitle?: ReactNode; left?: ReactNode; right?: ReactNode; onClick?: () => void; to?: string }) {
  const inner = (
    <>
      {left}
      <div className="grow">
        <div className="title">{title}</div>
        {subtitle ? <div className="small muted">{subtitle}</div> : null}
      </div>
      {right ? <div className="right">{right}</div> : null}
    </>
  );
  if (to) return <Link to={to} className="row clickable">{inner}</Link>;
  if (onClick) return <button type="button" className="row clickable" onClick={onClick}>{inner}</button>;
  return <div className="row">{inner}</div>;
}

export function Modal({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head"><h2>{title}</h2><Button kind="ghost" small onClick={onClose} aria-label="Close">✕</Button></div>
        {children}
      </div>
    </div>
  );
}

export function ConfirmModal({ open, title, message, confirmLabel, danger, loading, onConfirm, onCancel, children }:
  { open: boolean; title: string; message: string; confirmLabel: string; danger?: boolean; loading?: boolean;
    onConfirm: () => void; onCancel: () => void; children?: ReactNode }) {
  return (
    <Modal open={open} title={title} onClose={onCancel}>
      <p className="muted">{message}</p>
      {children}
      <div className="modal-actions">
        <Button kind="secondary" onClick={onCancel} disabled={loading}>Cancel</Button>
        <Button kind={danger ? 'danger' : 'primary'} onClick={onConfirm} loading={loading}>{confirmLabel}</Button>
      </div>
    </Modal>
  );
}

export function PageHead({ title, children }: { title: string; children?: ReactNode }) {
  useEffect(() => { document.title = `${title} · Expense Tracker`; }, [title]);
  return <div className="page-head"><h1>{title}</h1>{children}</div>;
}
