import { lazy, useEffect } from 'react';
import { Navigate, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'motion/react';
import { useAuth } from './auth/AuthProvider';
import { Button } from './components/ui/button';
import { Toaster } from './components/ui/sonner';
import { TooltipProvider } from './components/ui/tooltip';
import { EntrySheet } from './components/app/entry-sheet';
import { Logo, Shell } from './components/app/shell';
import { TransactionDrawer } from './components/app/transaction-drawer';
import type { EntryKind } from './forms';
import { useOverlay } from './hooks/use-app';
import HomeView from './views/home';
import { RegisterView, SignInView } from './views/auth';
import { clearChat } from './views/assistant/store';

// Heavier sections load on first visit.
const ActivityView = lazy(() => import('./views/activity'));
const AssistantView = lazy(() => import('./views/assistant'));
const ReportsView = lazy(() => import('./views/reports'));
const BudgetsView = lazy(() => import('./views/budgets'));
const SettingsView = lazy(() => import('./views/settings'));

const KINDS: EntryKind[] = ['expense', 'income', 'transfer', 'refund'];

/** Drawers driven by the URL (?txn=, ?new=, ?edit=), available from every section. */
function Overlays() {
  const { params, open, close } = useOverlay();
  const txn = params.get('txn');
  const newKind = params.get('new') as EntryKind | null;
  const edit = params.get('edit');
  const refundOf = params.get('refundOf');
  return (
    <>
      <TransactionDrawer
        id={txn} onClose={() => close('txn')} onEdit={(id) => open('edit', id)} onOpen={(t) => open('txn', t.id)}
        onRefund={(id) => open('new', 'refund', { refundOf: id })}
      />
      <EntrySheet
        open={!!(newKind && KINDS.includes(newKind)) || !!edit}
        onOpenChange={(o) => !o && close('new', 'edit', 'refundOf')}
        editId={edit}
        prefill={{ kind: newKind ?? undefined, refundOf }}
      />
    </>
  );
}

function Legacy() {
  // Old deep links (/transactions/:id, /transactions/new, /profile, /manage/*) map to the new overlays and sections.
  const navigate = useNavigate();
  const [params] = useSearchParams();
  useEffect(() => {
    const p = window.location.pathname;
    const m = /^\/transactions\/([^/]+)(\/edit)?$/.exec(p);
    if (p === '/transactions/new') navigate(`/?new=${params.get('kind') ?? 'expense'}${params.get('refundOf') ? `&refundOf=${params.get('refundOf')}` : ''}`, { replace: true });
    else if (m) navigate(`/activity?${m[2] ? 'edit' : 'txn'}=${m[1]}`, { replace: true });
    else if (p.startsWith('/manage')) navigate('/settings/money', { replace: true });
    else if (p === '/profile') navigate('/settings', { replace: true });
    else navigate('/', { replace: true });
  }, [navigate, params]);
  return null;
}

function Splash({ children }: { children?: React.ReactNode }) {
  return (
    <div className="grid min-h-dvh place-items-center px-6 text-center">
      <motion.div className="flex flex-col items-center gap-6" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}>
        <Logo />
        {children ?? (
          <div role="progressbar" aria-label="Opening your ledger" className="h-px w-40 overflow-hidden bg-border">
            <motion.div className="h-full w-1/3 bg-foreground" animate={{ x: ['-100%', '300%'] }} transition={{ duration: 1.3, repeat: Infinity, ease: [0.65, 0, 0.35, 1] }} />
          </div>
        )}
      </motion.div>
    </div>
  );
}

export default function App() {
  const { status, retry } = useAuth();
  useEffect(() => {
    if (status === 'signedOut') clearChat();
  }, [status]);

  let body: React.ReactNode;
  if (status === 'loading') body = <Splash />;
  else if (status === 'unreachable') {
    body = (
      <Splash>
        <div className="max-w-sm">
          <p className="font-display text-3xl">Waking the server…</p>
          <p className="mt-2 text-sm text-muted-foreground">It sleeps when nobody has used it for a while and can take up to a minute to start. Your session is safe.</p>
          <Button className="mt-5" onClick={retry}>Try again</Button>
        </div>
      </Splash>
    );
  } else if (status === 'signedOut') {
    body = (
      <Routes>
        <Route path="/register" element={<RegisterView />} />
        <Route path="*" element={<SignInView />} />
      </Routes>
    );
  } else {
    body = (
      <Shell overlays={<Overlays />}>
        <Routes>
          <Route path="/" element={<HomeView />} />
          <Route path="/activity" element={<ActivityView />} />
          <Route path="/ask" element={<AssistantView />} />
          <Route path="/reports" element={<ReportsView />} />
          <Route path="/budgets" element={<BudgetsView />} />
          <Route path="/settings/:section?" element={<SettingsView />} />
          <Route path="/register" element={<Navigate to="/" replace />} />
          <Route path="*" element={<Legacy />} />
        </Routes>
      </Shell>
    );
  }
  return (
    <TooltipProvider delayDuration={300}>
      {body}
      <Toaster position="bottom-center" theme={document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'} offset={88} mobileOffset={96} />
    </TooltipProvider>
  );
}
