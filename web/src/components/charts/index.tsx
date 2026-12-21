import { lazy, Suspense, type ComponentProps } from 'react';
import { Skeleton } from '@/components/ui/skeleton';

const mod = () => import('./charts');
const LTrend = lazy(() => mod().then((m) => ({ default: m.TrendChart })));
const LMonthly = lazy(() => mod().then((m) => ({ default: m.MonthlyChart })));
const LDonut = lazy(() => mod().then((m) => ({ default: m.Donut })));
const LBarList = lazy(() => mod().then((m) => ({ default: m.BarList })));
const LSpark = lazy(() => mod().then((m) => ({ default: m.Sparkline })));

type Charts = typeof import('./charts');
type C<K extends 'TrendChart' | 'MonthlyChart' | 'Donut' | 'BarList' | 'Sparkline'> = ComponentProps<Charts[K]>;

export function TrendChart(p: C<'TrendChart'>) {
  return <Suspense fallback={<Skeleton className="w-full rounded-lg" style={{ height: p.height ?? 260 }} />}><LTrend {...p} /></Suspense>;
}
export function MonthlyChart(p: C<'MonthlyChart'>) {
  return <Suspense fallback={<Skeleton className="w-full rounded-lg" style={{ height: p.height ?? 260 }} />}><LMonthly {...p} /></Suspense>;
}
export function Donut(p: C<'Donut'>) {
  const s = p.size ?? 200;
  return <Suspense fallback={<Skeleton className="rounded-full" style={{ width: s, height: s }} />}><LDonut {...p} /></Suspense>;
}
export function BarList(p: C<'BarList'>) {
  return <Suspense fallback={<Skeleton className="h-40 w-full rounded-lg" />}><LBarList {...p} /></Suspense>;
}
export function Sparkline(p: C<'Sparkline'>) {
  return <Suspense fallback={<div style={{ height: p.height ?? 40 }} />}><LSpark {...p} /></Suspense>;
}

export const sliceColor = (i: number) => ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-6)', 'var(--chart-4)', 'var(--chart-5)'][i % 6];
