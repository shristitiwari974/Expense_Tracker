import { useEffect, useState } from 'react';
import { Navigate, NavLink, Outlet, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthProvider';
import Activity from './pages/Activity';
import Ask from './pages/Ask';
import { Register, SignIn } from './pages/AuthPages';
import Home from './pages/Home';
import { AccountsPage, CategoriesPage, PaymentMethodsPage, RecurringPage } from './pages/Manage';
import Reports from './pages/Reports';
import { PreferencesPage, PrivacyPage, ProfilePage, SecurityPage } from './pages/Settings';
import TransactionDetail from './pages/TransactionDetail';
import TransactionEdit from './pages/TransactionEdit';
import TransactionNew from './pages/TransactionNew';
import { Button, Loading } from './ui/components';

const NAV = [
  { to: '/', label: 'Home', icon: '⌂', end: true },
  { to: '/activity', label: 'Activity', icon: '☰' },
  { to: '/ask', label: 'Ask AI', icon: '✦' },
  { to: '/reports', label: 'Reports', icon: '◔' },
  { to: '/profile', label: 'Profile', icon: '◉' },
];
const SECONDARY = [
  { to: '/manage/accounts', label: 'Accounts', icon: '▤' },
  { to: '/manage/categories', label: 'Categories', icon: '◇' },
  { to: '/manage/recurring', label: 'Recurring', icon: '↻' },
];

/** Applies the theme preference (or the device setting) to <html data-theme>. */
function useTheme() {
  const { prefs } = useAuth();
  const pref = prefs?.theme ?? 'system';
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const on = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const dark = pref === 'dark' || (pref === 'system' && systemDark);
  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; }, [dark]);
}

function Shell() {
  return (
    <div className="app">
      <nav className="sidebar" aria-label="Main">
        <div className="brand">Expense Tracker</div>
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
            <span className="nav-icon" aria-hidden>{n.icon}</span>{n.label}
          </NavLink>
        ))}
        <div className="spacer" />
        {SECONDARY.map((n) => (
          <NavLink key={n.to} to={n.to} className={({ isActive }) => `nav-link secondary ${isActive ? 'active' : ''}`}>
            <span className="nav-icon" aria-hidden>{n.icon}</span>{n.label}
          </NavLink>
        ))}
      </nav>
      <main className="main"><Outlet /></main>
    </div>
  );
}

export default function App() {
  const { status, retry } = useAuth();
  useTheme();

  if (status === 'loading') return <Loading label="Opening your ledger…" />;
  if (status === 'unreachable') {
    return (
      <div className="auth-page center">
        <h2>Can't reach the server</h2>
        <p className="muted">It may be waking up after a quiet spell, which can take up to a minute. Your session is kept.</p>
        <Button onClick={retry}>Try again</Button>
      </div>
    );
  }
  if (status === 'signedOut') {
    return (
      <Routes>
        <Route path="/register" element={<Register />} />
        <Route path="*" element={<SignIn />} />
      </Routes>
    );
  }
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Home />} />
        <Route path="activity" element={<Activity />} />
        <Route path="ask" element={<Ask />} />
        <Route path="reports" element={<Reports />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="transactions/new" element={<TransactionNew />} />
        <Route path="transactions/:id" element={<TransactionDetail />} />
        <Route path="transactions/:id/edit" element={<TransactionEdit />} />
        <Route path="manage/accounts" element={<AccountsPage />} />
        <Route path="manage/categories" element={<CategoriesPage />} />
        <Route path="manage/payment-methods" element={<PaymentMethodsPage />} />
        <Route path="manage/recurring" element={<RecurringPage />} />
        <Route path="settings/preferences" element={<PreferencesPage />} />
        <Route path="settings/security" element={<SecurityPage />} />
        <Route path="settings/privacy" element={<PrivacyPage />} />
        <Route path="register" element={<Navigate to="/" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
