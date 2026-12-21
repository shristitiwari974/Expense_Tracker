import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity, BarChart3, Bell, ChevronsUpDown, Home, LogOut, Moon, Plus, Search, Settings, Sparkles, Sun, Target, UserRound,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { users } from '@/api/endpoints';
import { useAuth } from '@/auth/AuthProvider';
import { useDisplayPrefs } from '@/data';
import { useBudgets } from '@/hooks/use-ledger';
import { useOverlay, useToday } from '@/hooks/use-app';
import { label as periodLabel, monthOf } from '@/lib/period';
import { cn } from '@/lib/utils';
import { Glyph, StatusDot } from './primitives';

const NAV = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/activity', label: 'Activity', icon: Activity },
  { to: '/ask', label: 'Ask AI', icon: Sparkles, ai: true },
  { to: '/reports', label: 'Reports', icon: BarChart3 },
  { to: '/budgets', label: 'Budgets', icon: Target, desktopOnly: true },
  { to: '/settings', label: 'Settings', icon: Settings, desktopOnly: true },
];
const MOBILE_NAV = [NAV[0], NAV[1], NAV[2], NAV[3], { to: '/settings', label: 'Profile', icon: UserRound }];

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <span className="relative grid size-7 place-items-center rounded-[7px] bg-foreground text-background" aria-hidden>
        <span className="font-display text-[19px] leading-none">e</span>
        <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-lime ring-2 ring-background" />
      </span>
      <span className="text-[15px] font-semibold tracking-tight">Expense Tracker</span>
    </span>
  );
}

function useTheme() {
  const { prefs, setPrefs } = useAuth();
  const pref = prefs?.theme ?? 'system';
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const m = window.matchMedia('(prefers-color-scheme: dark)');
    const fn = () => setSystemDark(m.matches);
    m.addEventListener('change', fn);
    return () => m.removeEventListener('change', fn);
  }, []);
  const dark = pref === 'dark' || (pref === 'system' && systemDark);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0e0f10' : '#f7f7f2');
  }, [dark]);
  async function toggle() {
    if (!prefs) return;
    const next = dark ? 'light' : 'dark';
    setPrefs({ ...prefs, theme: next });
    try {
      setPrefs(await users.updatePreferences({ theme: next }));
    } catch {
      setPrefs(prefs);
    }
  }
  return { dark, toggle };
}

export function useResolvedTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function AccountMenu({ collapsed }: { collapsed?: boolean }) {
  const { profile, signOut } = useAuth();
  const { currency } = useDisplayPrefs();
  const navigate = useNavigate();
  const initials = (profile?.display_name ?? '?').split(/\s+/).map((s) => s[0]).join('').slice(0, 2).toUpperCase();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button" aria-label="Account menu"
          className="flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left transition-colors hover:bg-background/70 focus-visible:ring-2 focus-visible:ring-ring/30 focus-visible:outline-none"
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-violet/40 text-[12px] font-semibold text-violet-ink">{initials}</span>
          {!collapsed && (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{profile?.display_name}</span>
                <span className="block truncate text-[11px] text-muted-foreground">{currency} · {profile?.email}</span>
              </span>
              <ChevronsUpDown className="size-3.5 text-muted-foreground" />
            </>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-60">
        <DropdownMenuLabel className="font-normal">
          <p className="text-sm font-medium">{profile?.display_name}</p>
          <p className="truncate text-xs text-muted-foreground">{profile?.email}</p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => navigate('/settings')}><UserRound /> Profile</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate('/settings/preferences')}><Settings /> Currency & preferences</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => signOut()}><LogOut /> Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Sidebar() {
  return (
    <aside className="no-print sticky top-0 hidden h-dvh w-[232px] shrink-0 flex-col border-r bg-sidebar px-3 py-5 md:flex">
      <div className="px-2.5 pb-7"><Logo /></div>
      <nav aria-label="Main" className="flex flex-col gap-0.5">
        {NAV.map((n) => (
          <NavLink
            key={n.to} to={n.to} end={n.end}
            className={({ isActive }) => cn(
              'group relative flex h-9 items-center gap-3 rounded-lg px-2.5 text-[13.5px] transition-colors duration-200 focus-visible:outline-none',
              isActive ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {({ isActive }) => (
              <>
                {isActive && (
                  <motion.span layoutId="nav-pill" className="absolute inset-0 rounded-lg bg-background shadow-soft"
                    transition={{ type: 'spring', stiffness: 420, damping: 34 }} />
                )}
                <n.icon className="relative size-[17px] transition-transform duration-300 group-hover:scale-110" strokeWidth={isActive ? 2 : 1.6} />
                <span className="relative transition-transform duration-300 group-hover:translate-x-0.5">{n.label}</span>
                {n.ai && <span className="relative ml-auto rounded-full bg-lime px-1.5 py-px text-[10px] font-semibold text-[#17191c]">AI</span>}
              </>
            )}
          </NavLink>
        ))}
      </nav>
      <div className="mt-auto space-y-3">
        <AskCard />
        <AccountMenu />
      </div>
    </aside>
  );
}

function AskCard() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  if (pathname.startsWith('/ask')) return null;
  return (
    <button
      type="button" onClick={() => navigate('/ask')}
      className="lift group relative w-full overflow-hidden rounded-xl border bg-card p-3.5 text-left"
    >
      <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground"><Sparkles className="size-3.5" /> Assistant</span>
      <span className="mt-1.5 block font-display text-[22px] leading-[1.05]">“How much can I spend this week?”</span>
      <span className="mt-2 inline-flex items-center gap-1 text-[12px] text-muted-foreground transition-colors group-hover:text-foreground">Ask it <span className="transition-transform duration-300 group-hover:translate-x-1">→</span></span>
      <span aria-hidden className="pointer-events-none absolute -right-8 -bottom-8 size-24 rounded-full bg-lime/0 blur-2xl transition-colors duration-500 group-hover:bg-lime/50" />
    </button>
  );
}

function Notifications() {
  const today = useToday();
  const budgets = useBudgets(today.slice(0, 7));
  const alerts = [
    ...(budgets.data?.overall && budgets.data.overall.status !== 'ok' ? [budgets.data.overall] : []),
    ...(budgets.data?.categories.filter((b) => b.status !== 'ok') ?? []),
  ];
  const navigate = useNavigate();
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={`Notifications${alerts.length ? `, ${alerts.length} new` : ''}`} className="relative rounded-full">
              <Bell className="size-[18px]" strokeWidth={1.6} />
              {alerts.length > 0 && <span className="absolute top-2 right-2 size-1.5 rounded-full bg-danger" />}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Notifications</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="border-b px-4 py-3"><p className="text-sm font-medium">Notifications</p></div>
        {alerts.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">You're all caught up. Budget alerts appear here.</p>
        ) : (
          <ul className="max-h-80 divide-y overflow-auto">
            {alerts.map((b) => (
              <li key={b.id}>
                <button type="button" onClick={() => navigate('/budgets')} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-secondary/60">
                  <span className="mt-1.5"><StatusDot tone={b.status} /></span>
                  <span className="text-sm">
                    <span className="font-medium">{b.category?.name ?? 'Monthly budget'}</span>{' '}
                    {b.status === 'over' ? 'is over budget.' : `has used ${Math.round(Number(b.percent_used))}%.`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}

function useScrolled(px = 8) {
  const [s, set] = useState(false);
  useEffect(() => {
    const on = () => set(window.scrollY > px);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, [px]);
  return s;
}

function TopBar({ onSearch }: { onSearch: () => void }) {
  const scrolled = useScrolled();
  const today = useToday();
  const { dark, toggle } = useTheme();
  const { open } = useOverlay();
  const { pathname } = useLocation();
  const section = pathname === '/' ? 'Overview' : pathname.split('/')[1].replace(/^\w/, (c) => c.toUpperCase());
  return (
    <header className={cn('no-print sticky top-0 z-30 border-b transition-[background-color,border-color,box-shadow] duration-300',
      scrolled ? 'border-border bg-background/75 shadow-[0_1px_0_rgb(0_0_0/0.02)] backdrop-blur-xl' : 'border-transparent bg-background')}>
      <div className="mx-auto flex h-14 max-w-[1240px] items-center gap-2 px-4 md:h-16 md:px-8">
        <span className="md:hidden"><Logo /></span>
        <div className="hidden min-w-0 items-baseline gap-3 md:flex">
          <span className="text-[13px] font-medium">{section === 'Ask' ? 'Assistant' : section}</span>
          <span className="text-[13px] text-muted-foreground">{periodLabel(monthOf(today))}</span>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button" onClick={onSearch} aria-label="Search transactions"
            className="group hidden h-9 w-60 items-center gap-2 rounded-full border bg-card px-3.5 text-[13px] text-muted-foreground transition-all duration-300 hover:w-72 hover:border-foreground/20 hover:text-foreground lg:flex"
          >
            <Search className="size-4" /> Search transactions
            <kbd className="ml-auto rounded border bg-secondary px-1.5 font-sans text-[10px]">/</kbd>
          </button>
          <Button variant="ghost" size="icon" className="rounded-full lg:hidden" aria-label="Search transactions" onClick={onSearch}>
            <Search className="size-[18px]" strokeWidth={1.6} />
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="rounded-full" aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'} onClick={toggle}>
                {dark ? <Sun className="size-[18px]" strokeWidth={1.6} /> : <Moon className="size-[18px]" strokeWidth={1.6} />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{dark ? 'Light theme' : 'Dark theme'}</TooltipContent>
          </Tooltip>
          <Notifications />
          <Button size="sm" className="ml-1 hidden h-9 rounded-full px-4 sm:inline-flex" onClick={() => open('new', 'expense')}>
            <Plus /> New entry
          </Button>
        </div>
      </div>
    </header>
  );
}

function BottomNav() {
  return (
    <nav aria-label="Main" className="no-print fixed inset-x-0 bottom-0 z-40 border-t bg-background/90 pb-safe backdrop-blur-xl md:hidden">
      <ul className="mx-auto grid h-16 max-w-md grid-cols-5 items-center">
        {MOBILE_NAV.map((n) => (
          <li key={n.to} className="flex justify-center">
            <NavLink
              to={n.to} end={'end' in n ? n.end : false}
              className={({ isActive }) => cn('relative flex min-w-14 flex-col items-center gap-1 rounded-lg py-1 text-[10.5px] font-medium',
                isActive ? 'text-foreground' : 'text-muted-foreground')}
            >
              {({ isActive }) => 'ai' in n && n.ai ? (
                <>
                  <span className={cn('-mt-5 grid size-12 place-items-center rounded-2xl shadow-soft ring-4 ring-background transition-transform active:scale-95',
                    isActive ? 'bg-lime text-[#17191c]' : 'bg-foreground text-background')}>
                    <Sparkles className="size-5" strokeWidth={1.8} />
                  </span>
                  {n.label}
                </>
              ) : (
                <>
                  <n.icon className="size-[21px]" strokeWidth={isActive ? 2 : 1.6} />
                  {n.label}
                  {isActive && <motion.span layoutId="tab-dot" className="absolute -bottom-1 size-1 rounded-full bg-foreground" />}
                </>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Floating "+" on phones (the AI tab is the main way in; this is the quick manual path). */
function MobileAdd() {
  const { open } = useOverlay();
  const { pathname } = useLocation();
  if (pathname.startsWith('/ask')) return null;
  return (
    <button
      type="button" aria-label="New entry" onClick={() => open('new', 'expense')}
      className="no-print fixed right-4 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] z-30 grid size-12 place-items-center rounded-full border bg-card shadow-soft transition-transform active:scale-95 md:hidden"
    >
      <Plus className="size-5" />
    </button>
  );
}

function PageSkeleton() {
  return (
    <div className="space-y-8 pt-2" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-3 w-24" />
      <Skeleton className="h-16 w-3/5 max-w-xl" />
      <div className="grid gap-4 md:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28" />)}</div>
      <Skeleton className="h-64" />
    </div>
  );
}

export function Shell({ children, overlays }: { children: ReactNode; overlays: ReactNode }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const goSearch = () => navigate('/activity?focus=search');
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !/INPUT|TEXTAREA|SELECT/.test(el.tagName) && !el.isContentEditable) {
        e.preventDefault();
        navigate('/activity?focus=search');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate]);
  const isAsk = pathname.startsWith('/ask');
  return (
    <div className="flex min-h-dvh">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-foreground focus:px-3 focus:py-2 focus:text-background">Skip to content</a>
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onSearch={goSearch} />
        <AnimatePresence mode="wait" initial={false}>
          <motion.main
            id="main" key={pathname.split('/')[1]}
            initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
            transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
            className={cn('mx-auto w-full max-w-[1240px] flex-1 px-4 md:px-8', isAsk ? 'flex flex-col pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-0' : 'pt-4 pb-32 md:pt-6 md:pb-16')}
          >
            <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
          </motion.main>
        </AnimatePresence>
      </div>
      <MobileAdd />
      <BottomNav />
      {overlays}
    </div>
  );
}

export { Glyph };
