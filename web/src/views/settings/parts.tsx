import type { ReactNode } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

export function Panel({ title, description, children, action }: { title: string; description?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="grid gap-5 border-t py-8 first:border-t-0 first:pt-0 lg:grid-cols-[240px_1fr] lg:gap-10">
      <div>
        <h2 className="text-[15px] font-medium">{title}</h2>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
        {action && <div className="mt-3">{action}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

/** A settings row: label on the left, control on the right. */
export function SettingRow({ label, hint, children, htmlFor }: { label: ReactNode; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="flex flex-col gap-2 border-b py-3.5 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <label htmlFor={htmlFor} className="text-sm">{label}</label>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div className="shrink-0 sm:w-64 sm:text-right">{children}</div>
    </div>
  );
}

export function SimpleSelect({ id, value, onChange, options, className }: {
  id?: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; className?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className={cn('h-9 w-full bg-card', className)}><SelectValue /></SelectTrigger>
      <SelectContent>{options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
    </Select>
  );
}

export function ToggleRow({ id, label, hint, checked, onChange, disabled }: {
  id: string; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-6 border-b py-3.5 last:border-b-0">
      <div>
        <label htmlFor={id} className="text-sm">{label}</label>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  );
}

/** List row used by accounts, categories, payment methods and recurring rules. */
export function ItemRow({ leading, title, meta, trailing, onClick, muted }: {
  leading?: ReactNode; title: ReactNode; meta?: ReactNode; trailing?: ReactNode; onClick?: () => void; muted?: boolean;
}) {
  const body = (
    <>
      {leading}
      <div className="min-w-0 flex-1">
        <p className={cn('truncate text-[14.5px] font-medium', muted && 'text-muted-foreground')}>{title}</p>
        {meta && <p className="mt-0.5 truncate text-xs text-muted-foreground">{meta}</p>}
      </div>
      {trailing}
    </>
  );
  const cls = 'flex w-full items-center gap-3 py-3 text-left';
  return onClick ? (
    <button type="button" onClick={onClick} className={cn(cls, '-mx-2 w-[calc(100%+1rem)] rounded-lg px-2 hover:bg-secondary/60')}>{body}</button>
  ) : <div className={cls}>{body}</div>;
}
