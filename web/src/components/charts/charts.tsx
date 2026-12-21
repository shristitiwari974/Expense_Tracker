/**
 * Chart set (lazy-loaded: recharts is the heaviest dependency). Styling is deliberately quiet:
 * hairline grid, no chart borders, ink for spending, violet for income, lime only for emphasis.
 */
import { useId, useMemo, useState } from 'react';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { motion } from 'motion/react';
import type { DayPoint, MonthPoint, Slice } from '@/lib/analytics';
import { shortDay } from '@/lib/period';
import { useMoney, useReducedMotion } from '@/hooks/use-app';
import { cn } from '@/lib/utils';

const PALETTE = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-6)', 'var(--chart-4)', 'var(--chart-5)'];
export const sliceColor = (i: number) => PALETTE[i % PALETTE.length];

/** The subset of recharts' tooltip props we read. */
type TipProps = { active?: boolean; payload?: ReadonlyArray<{ payload?: unknown }>; label?: unknown };

function TipBox({ title, rows }: { title: string; rows: { label: string; value: string; color: string }[] }) {
  return (
    <div className="min-w-40 rounded-lg border bg-popover px-3 py-2.5 text-xs shadow-soft">
      <p className="mb-1.5 font-medium">{title}</p>
      {rows.map((r) => (
        <div key={r.label} className="flex items-center gap-2 py-0.5">
          <span className="size-2 rounded-[2px]" style={{ background: r.color }} />
          <span className="text-muted-foreground">{r.label}</span>
          <span className="num ml-auto font-medium">{r.value}</span>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- daily trend

export function TrendChart({ data, mode, height = 260, showIncome = true }: {
  data: DayPoint[]; mode: 'daily' | 'cumulative'; height?: number; showIncome?: boolean;
}) {
  const money = useMoney();
  const reduced = useReducedMotion();
  const gid = useId().replace(/:/g, '');
  const tick = (d: string) => shortDay(d);
  const interval = data.length > 20 ? Math.ceil(data.length / 6) : data.length > 10 ? 2 : 0;
  const tooltip = ({ active, payload, label }: TipProps) => {
    if (!active || !payload?.length) return null;
    const p = payload[0].payload as DayPoint;
    const rows = [{ label: mode === 'cumulative' ? 'Spent to date' : 'Spent', value: money(mode === 'cumulative' ? p.cumulative : p.spending), color: 'var(--chart-1)' }];
    if (showIncome && p.income) rows.push({ label: 'Income', value: money(p.income), color: 'var(--chart-2)' });
    return <TipBox title={shortDay(String(label))} rows={rows} />;
  };
  return (
    <div style={{ height }} className="w-full" role="img" aria-label={`${mode === 'cumulative' ? 'Cumulative' : 'Daily'} spending chart`}>
      <ResponsiveContainer width="100%" height="100%">
        {mode === 'cumulative' ? (
          <AreaChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id={`g${gid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.16} />
                <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey="day" tickFormatter={tick} interval={interval} tickLine={false} axisLine={false} tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }} dy={6} />
            <YAxis width={52} tickFormatter={(v) => money(v, { compact: true })} tickLine={false} axisLine={false} tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }} />
            <Tooltip content={tooltip} cursor={{ stroke: 'var(--foreground)', strokeOpacity: 0.2 }} />
            <Area type="monotone" dataKey="cumulative" stroke="var(--chart-1)" strokeWidth={1.75} fill={`url(#g${gid})`} isAnimationActive={!reduced} animationDuration={700} />
          </AreaChart>
        ) : (
          <BarChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }} barGap={2}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey="day" tickFormatter={tick} interval={interval} tickLine={false} axisLine={false} tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }} dy={6} />
            <YAxis width={52} tickFormatter={(v) => money(v, { compact: true })} tickLine={false} axisLine={false} tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }} />
            <Tooltip content={tooltip} cursor={{ fill: 'var(--secondary)' }} />
            <Bar dataKey="spending" fill="var(--chart-1)" radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={!reduced} animationDuration={600} />
            {showIncome && <Bar dataKey="income" fill="var(--chart-2)" radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={!reduced} animationDuration={600} />}
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}

// ---------------------------------------------------------------- monthly bars (year view)

export function MonthlyChart({ data, height = 260 }: { data: MonthPoint[]; height?: number }) {
  const money = useMoney();
  const reduced = useReducedMotion();
  return (
    <div style={{ height }} className="w-full" role="img" aria-label="Income and spending by month">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }} barGap={3}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }} dy={6} />
          <YAxis width={52} tickFormatter={(v) => money(v, { compact: true })} tickLine={false} axisLine={false} tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }} />
          <Tooltip
            cursor={{ fill: 'var(--secondary)' }}
            content={({ active, payload, label }: TipProps) => active && payload?.length ? (
              <TipBox title={String(label)} rows={[
                { label: 'Spent', value: money((payload[0].payload as MonthPoint).spending), color: 'var(--chart-1)' },
                { label: 'Income', value: money((payload[0].payload as MonthPoint).income), color: 'var(--chart-2)' },
              ]} />
            ) : null}
          />
          <Bar dataKey="spending" fill="var(--chart-1)" radius={[3, 3, 0, 0]} maxBarSize={22} isAnimationActive={!reduced} />
          <Bar dataKey="income" fill="var(--chart-2)" radius={[3, 3, 0, 0]} maxBarSize={22} isAnimationActive={!reduced} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// ---------------------------------------------------------------- donut

export function Donut({ slices, total, size = 200, onSelect, centerLabel = 'Spent' }: {
  slices: Slice[]; total: number; size?: number; onSelect?: (s: Slice) => void; centerLabel?: string;
}) {
  const money = useMoney();
  const reduced = useReducedMotion();
  const [hover, setHover] = useState<number | null>(null);
  const focus = hover !== null ? slices[hover] : null;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={slices} dataKey="minor" nameKey="name" innerRadius="72%" outerRadius="100%" paddingAngle={1.5} stroke="none"
            startAngle={90} endAngle={-270} isAnimationActive={!reduced} animationDuration={700}
            onMouseEnter={(_, i) => setHover(i)} onMouseLeave={() => setHover(null)}
            onClick={(_, i) => onSelect?.(slices[i])} style={{ cursor: onSelect ? 'pointer' : undefined, outline: 'none' }}
          >
            {slices.map((s, i) => (
              <Cell key={s.key} fill={sliceColor(i)} opacity={hover === null || hover === i ? 1 : 0.35} />
            ))}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
        <div>
          <p className="eyebrow">{focus ? focus.name : centerLabel}</p>
          <p className="num mt-1 font-display text-[28px] leading-none">{money(focus ? focus.minor : total, { compact: true })}</p>
          {focus && <p className="num mt-1 text-xs text-muted-foreground">{Math.round(focus.share * 100)}%</p>}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- bar list

/** Horizontal ranking with tabular amounts; each row is a button when `onSelect` is given. */
export function BarList({ slices, onSelect, colored, max = 8 }: { slices: Slice[]; onSelect?: (s: Slice) => void; colored?: boolean; max?: number }) {
  const money = useMoney();
  const top = slices[0]?.minor ?? 0;
  const rows = useMemo(() => slices.slice(0, max), [slices, max]);
  return (
    <ul className="space-y-1">
      {rows.map((s, i) => {
        const body = (
          <>
            <div className="flex items-baseline gap-3">
              {colored && <span className="size-2 shrink-0 translate-y-[-1px] rounded-[2px]" style={{ background: sliceColor(i) }} />}
              <span className="min-w-0 flex-1 truncate text-[14px]">{s.name}</span>
              <span className="num text-[13px] text-muted-foreground">{Math.round(s.share * 100)}%</span>
              <span className="num w-24 text-right text-[14px] font-medium">{money(s.minor)}</span>
            </div>
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-secondary">
              <motion.div
                className="h-full rounded-full" style={{ background: colored ? sliceColor(i) : 'var(--foreground)' }}
                initial={{ width: 0 }} animate={{ width: `${top ? (s.minor / top) * 100 : 0}%` }}
                transition={{ duration: 0.7, delay: i * 0.04, ease: [0.22, 1, 0.36, 1] }}
              />
            </div>
          </>
        );
        return (
          <li key={s.key}>
            {onSelect ? (
              <button
                type="button" onClick={() => onSelect(s)} aria-label={`${s.name}: ${money(s.minor)}, ${Math.round(s.share * 100)} percent. Show transactions`}
                className={cn('-mx-2 block w-[calc(100%+1rem)] rounded-lg px-2 py-2 text-left transition-colors hover:bg-secondary/70 focus-visible:bg-secondary focus-visible:outline-none')}
              >
                {body}
              </button>
            ) : <div className="py-2">{body}</div>}
          </li>
        );
      })}
    </ul>
  );
}

/** Tiny inline sparkline for AI cards. */
export function Sparkline({ values, height = 40 }: { values: number[]; height?: number }) {
  const reduced = useReducedMotion();
  const data = values.map((v, i) => ({ i, v }));
  return (
    <div style={{ height }} className="w-full" aria-hidden>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
          <Area type="monotone" dataKey="v" stroke="var(--chart-1)" strokeWidth={1.5} fill="var(--chart-1)" fillOpacity={0.06} isAnimationActive={!reduced} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export default TrendChart;
