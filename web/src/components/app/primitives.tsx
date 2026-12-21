import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { animate, motion } from 'motion/react';
import { useReducedMotion } from '@/hooks/use-app';
import {
  AlertTriangle, ArrowDownLeft, ArrowLeftRight, Banknote, Bus, Car, Coffee, CreditCard, Film, Fuel, Gift, GraduationCap,
  HeartPulse, Home, Landmark, Lightbulb, Plane, Receipt, RotateCcw, ShoppingBag, ShoppingCart, Smartphone, Sparkles,
  Tag, Utensils, Wifi, type LucideProps,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { ApiError } from '@/api/client';
import { errorMessage } from '@/format';
import type { Ref, TxnType } from '@/api/types';

// ---------------------------------------------------------------- headings

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn('eyebrow', className)}>{children}</p>;
}

export function SectionTitle({ title, action, className, id }: { title: ReactNode; action?: ReactNode; className?: string; id?: string }) {
  return (
    <div className={cn('flex items-end justify-between gap-4', className)}>
      <h2 id={id} className="text-[15px] font-medium tracking-tight">{title}</h2>
      {action}
    </div>
  );
}

/** Large editorial page heading. `children` render to the right on desktop, below on mobile. */
export function PageHeading({ eyebrow, title, sub, children }: { eyebrow?: ReactNode; title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
      <div className="min-w-0">
        {eyebrow && <motion.p className="eyebrow mb-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.5 }}>{eyebrow}</motion.p>}
        <h1 className="font-display text-[46px] leading-[0.92] md:text-[72px]"><MaskLine>{title}</MaskLine></h1>
        {sub && <motion.p className="mt-4 max-w-xl text-[15px] text-muted-foreground" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.25, duration: 0.6 }}>{sub}</motion.p>}
      </div>
      {children && <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>}
    </header>
  );
}

// ---------------------------------------------------------------- money

/**
 * An amount with an accessible label. Pass the formatted string; `tone` colours income/refunds as
 * positive and leaves expenses neutral (expenses are the norm, they shouldn't shout).
 */
export function Amount({ value, tone = 'neutral', className, label }: {
  value: string; tone?: 'neutral' | 'positive' | 'negative' | 'muted'; className?: string; label?: string;
}) {
  return (
    <span
      aria-label={label}
      className={cn('num', tone === 'positive' && 'text-positive', tone === 'negative' && 'text-danger',
        tone === 'muted' && 'text-muted-foreground', className)}
    >
      {value}
    </span>
  );
}

export const txnTone = (t: TxnType): 'neutral' | 'positive' | 'muted' =>
  t === 'income' || t === 'refund' ? 'positive' : t === 'transfer' ? 'muted' : 'neutral';
export const txnSign = (t: TxnType) => (t === 'income' || t === 'refund' ? '+' : t === 'transfer' ? '' : '−');

// ---------------------------------------------------------------- category glyphs

const ICONS: [RegExp, ComponentType<LucideProps>][] = [
  [/food|dining|restaurant|meal|dinner|lunch/i, Utensils],
  [/coffee|cafe|tea/i, Coffee],
  [/grocer|supermarket/i, ShoppingCart],
  [/shop|cloth|fashion|amazon/i, ShoppingBag],
  [/fuel|petrol|diesel/i, Fuel],
  [/cab|taxi|uber|ola|car/i, Car],
  [/travel|flight|trip|holiday/i, Plane],
  [/transport|bus|metro|train/i, Bus],
  [/bill|utilit|electric/i, Lightbulb],
  [/internet|wifi|broadband/i, Wifi],
  [/phone|mobile|recharge/i, Smartphone],
  [/rent|home|house/i, Home],
  [/entertain|movie|film|stream/i, Film],
  [/health|medic|pharma|doctor/i, HeartPulse],
  [/educat|course|school|book/i, GraduationCap],
  [/gift|donat/i, Gift],
  [/salary|income|wage/i, Banknote],
  [/bank|interest|invest/i, Landmark],
  [/card/i, CreditCard],
];

export function iconFor(name?: string | null): ComponentType<LucideProps> {
  if (!name) return Tag;
  for (const [re, Icon] of ICONS) if (re.test(name)) return Icon;
  return Tag;
}

/** Category glyph: a tinted square. Transfers and refunds get their own marks. */
export function Glyph({ category, type, size = 'md', className }: { category?: Ref | null; type?: TxnType; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const Icon = type === 'transfer' ? ArrowLeftRight : type === 'refund' ? RotateCcw : type === 'income' && !category ? ArrowDownLeft
    : iconFor(category?.name);
  const tint = category?.color ?? undefined;
  const dims = size === 'sm' ? 'size-8 rounded-md' : size === 'lg' ? 'size-12 rounded-xl' : 'size-10 rounded-lg';
  return (
    <span
      aria-hidden
      className={cn('relative grid shrink-0 place-items-center overflow-hidden border bg-card text-foreground', dims, className)}
    >
      {tint && <span className="absolute inset-0 opacity-[0.14]" style={{ background: tint }} />}
      <Icon className={cn('relative', size === 'lg' ? 'size-5' : 'size-[17px]')} strokeWidth={1.6} />
    </span>
  );
}

// ---------------------------------------------------------------- states

export function EmptyState({ icon: Icon = Sparkles, title, body, action, className }: {
  icon?: ComponentType<LucideProps>; title: string; body?: ReactNode; action?: ReactNode; className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center px-6 py-12 text-center', className)}>
      <div className="relative mb-5">
        <div className="absolute -inset-3 rounded-full bg-lime/40 blur-xl" aria-hidden />
        <div className="relative grid size-12 place-items-center rounded-full border bg-card">
          <Icon className="size-5" strokeWidth={1.5} />
        </div>
      </div>
      <p className="font-display text-2xl">{title}</p>
      {body && <p className="mt-2 max-w-sm text-sm text-muted-foreground">{body}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  const waking = error instanceof ApiError && (error.network || error.status >= 500);
  return (
    <div role="alert" className={cn('flex flex-col items-center px-6 py-10 text-center', className)}>
      <div className="mb-4 grid size-11 place-items-center rounded-full bg-danger-soft text-danger">
        <AlertTriangle className="size-5" strokeWidth={1.6} />
      </div>
      <p className="font-medium">Couldn't load this</p>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground">
        {waking ? 'The server may be waking up after a quiet spell — this can take up to a minute.' : errorMessage(error)}
      </p>
      {onRetry && <Button variant="outline" size="sm" className="mt-4" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

export function RowsSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="divide-y" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 py-3.5">
          <Skeleton className="size-10 rounded-lg" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-1/4" />
          </div>
          <Skeleton className="h-4 w-16" />
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- motion

export const fadeUp = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.45, ease: [0.22, 1, 0.36, 1] as const },
};

/** Fades and rises into place the first time it scrolls into view. */
export function Reveal({ children, delay = 0, className, as = 'div', ...rest }: {
  children: ReactNode; delay?: number; className?: string; as?: 'div' | 'section' | 'li'; 'aria-labelledby'?: string; 'aria-label'?: string;
}) {
  const M = as === 'section' ? motion.section : as === 'li' ? motion.li : motion.div;
  return (
    <M
      initial={{ opacity: 0, y: 18 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: '0px 0px -8% 0px' }}
      transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1], delay }} className={className} {...rest}
    >
      {children}
    </M>
  );
}

/** One line of a headline that slides up from behind a mask. */
export function MaskLine({ children, delay = 0 }: { children: ReactNode; delay?: number }) {
  return (
    <span className="block overflow-hidden pb-[0.08em]">
      <motion.span className="block" initial={{ y: '105%' }} animate={{ y: 0 }} transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1], delay }}>
        {children}
      </motion.span>
    </span>
  );
}

/**
 * Counts up to `value` (integer minor units) and eases between values when it changes. The accessible
 * label is always the exact final amount; only the visual digits animate.
 */
export function AnimatedMoney({ value, format, className }: { value: number; format: (minor: number) => string; className?: string }) {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(reduced ? value : 0);
  const from = useRef(reduced ? value : 0);
  useEffect(() => {
    if (reduced) {
      setShown(value);
      from.current = value;
      return;
    }
    const controls = animate(from.current, value, {
      duration: 1.1, ease: [0.22, 1, 0.36, 1],
      onUpdate: (v) => setShown(Math.round(v)),
    });
    from.current = value;
    return () => controls.stop();
  }, [value, reduced]);
  return <span className={cn('num', className)} aria-label={format(value)}><span aria-hidden>{format(shown)}</span></span>;
}

/** Thin progress meter; `tone` follows budget status. */
export function Meter({ value, tone = 'ok', className, label }: { value: number; tone?: 'ok' | 'warning' | 'over'; className?: string; label?: string }) {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div
      role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)} aria-label={label}
      className={cn('relative h-1.5 w-full overflow-hidden rounded-full bg-secondary', className)}
    >
      <motion.div
        className={cn('absolute inset-y-0 left-0 rounded-full',
          tone === 'over' ? 'bg-danger' : tone === 'warning' ? 'bg-warning' : 'bg-foreground')}
        initial={{ width: 0 }} animate={{ width: `${pct}%` }} transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
      />
    </div>
  );
}

export function StatusDot({ tone }: { tone: 'ok' | 'warning' | 'over' }) {
  return <span aria-hidden className={cn('inline-block size-1.5 rounded-full', tone === 'over' ? 'bg-danger' : tone === 'warning' ? 'bg-warning' : 'bg-positive')} />;
}

export { Receipt };
