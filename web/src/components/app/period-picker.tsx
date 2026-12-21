import { useState } from 'react';
import { CalendarRange, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useAuth } from '@/auth/AuthProvider';
import { daysBetween, label, periodFor, shift, type Period, type PeriodKind } from '@/lib/period';
import { Segments } from './overlay';

/**
 * Week / Month / Year / Custom with previous-next stepping. Never steps past the period containing today.
 */
export function PeriodPicker({ value, onChange, today, kinds = ['week', 'month', 'year', 'custom'] }: {
  value: Period; onChange: (p: Period) => void; today: string; kinds?: PeriodKind[];
}) {
  const { prefs } = useAuth();
  const weekStart = prefs?.week_start === 'sunday' ? 'sunday' : 'monday';
  const [custom, setCustom] = useState({ from: value.from, to: value.to });
  const [open, setOpen] = useState(false);
  const atLatest = value.to >= today;
  const customValid = custom.from <= custom.to && daysBetween(custom.from, custom.to) <= 366;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Segments
        size="sm" label="Reporting period" value={value.kind}
        onChange={(k) => {
          if (k === 'custom') {
            setCustom({ from: value.from, to: value.to });
            setOpen(true);
            return;
          }
          onChange(periodFor(k, today, weekStart));
        }}
        options={kinds.map((k) => ({ value: k, label: k[0].toUpperCase() + k.slice(1) }))}
      />
      <div className="flex items-center rounded-full border bg-card">
        <Button variant="ghost" size="icon" className="size-8 rounded-full" aria-label="Previous period" onClick={() => onChange(shift(value, -1))}>
          <ChevronLeft className="size-4" />
        </Button>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button type="button" className="num inline-flex h-8 min-w-28 items-center justify-center gap-1.5 px-1 text-[13px] font-medium" aria-label={`Selected period: ${label(value)}. Choose custom dates`}>
              <CalendarRange className="size-3.5 text-muted-foreground" /> {label(value)}
            </button>
          </PopoverTrigger>
          <PopoverContent align="center" className="w-72">
            <p className="mb-3 text-sm font-medium">Custom range</p>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1 text-xs text-muted-foreground">From
                <Input type="date" value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
              </label>
              <label className="space-y-1 text-xs text-muted-foreground">To
                <Input type="date" value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
              </label>
            </div>
            {!customValid && <p className="mt-2 text-xs text-danger">Pick a range of up to one year.</p>}
            <Button size="sm" className="mt-3 w-full" disabled={!customValid} onClick={() => { onChange({ kind: 'custom', ...custom }); setOpen(false); }}>
              Apply
            </Button>
          </PopoverContent>
        </Popover>
        <Button variant="ghost" size="icon" className="size-8 rounded-full" aria-label="Next period" disabled={atLatest} onClick={() => onChange(shift(value, 1))}>
          <ChevronRight className="size-4" />
        </Button>
      </div>
    </div>
  );
}
