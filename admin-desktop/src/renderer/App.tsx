import LocalRoleSwitcher from './pages/LocalRoleSwitcher';
import { useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import Layout from './components/Layout';
import { ToastProvider } from './components/ui';
import Agencies from './pages/Agencies';
import Dashboard from './pages/Dashboard';
import IncidentDetail from './pages/IncidentDetail';
import Incidents from './pages/Incidents';
import Login from './pages/Login';
import Reports from './pages/Reports';
import Settings from './pages/Settings';
import Users from './pages/Users';

import NotificationsPage from './pages/NotificationsPage';
import LogsPage from './pages/LogsPage';
import AIAnalysis from './pages/AIAnalysis';
import Calls from './pages/Calls';
import MainDispatcherOnly from './components/MainDispatcherOnly';
import { CallSessionProvider } from './contexts/CallSessionContext';

function App() {
  const location = useLocation();
  const [roleToolEnabled, setRoleToolEnabled] = useState(false);
  const [roleToolReady, setRoleToolReady] = useState(false);
  useEffect(() => { window.api.localRoleSwitcherAvailable().then(setRoleToolEnabled).catch(() => setRoleToolEnabled(false)).finally(() => setRoleToolReady(true)); }, []);
  const [localToolError, setLocalToolError] = useState('');
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Check auth
    const auth = localStorage.getItem('ireport_admin_auth');
    // Renderer storage survives a restart; in-memory Auth sessions do not.
    if (auth) {
      window.api.hasAuthSession().then(valid => {
        setIsAuthenticated(valid);
        if (!valid) {
          localStorage.removeItem('ireport_admin_auth');
          localStorage.removeItem('ireport_admin_current_user');
        }
      }).catch(() => setIsAuthenticated(false)).finally(() => setLoading(false));
    } else {
      setLoading(false);
    }

    // Apply theme
    const settingsStr = localStorage.getItem('ireport_admin_settings');
    if (settingsStr) {
      const settings = JSON.parse(settingsStr);
      if (settings.display?.theme === 'dark') {
        document.documentElement.classList.add('dark');
      } else {
        document.documentElement.classList.remove('dark');
      }
    }

  }, []);

  useEffect(() => {
    if (!roleToolEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const zero = event.code === 'Digit0' || event.code === 'Numpad0' || event.key === '0' || event.key === ')';
      if (event.repeat || !event.ctrlKey || !zero || (!event.altKey && !event.shiftKey)) return;
      event.preventDefault();
      void window.api.openLocalRoleSwitcher().catch(() => {});
    };
    window.addEventListener('keydown', onKeyDown, true);
    const unsubscribe = window.api.onLocalRoleChanged((profile) => {
      localStorage.setItem('ireport_admin_current_user', JSON.stringify(profile));
      localStorage.setItem('ireport_admin_auth', 'true');
      window.location.hash = '/dashboard';
      window.location.reload();
    });
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      unsubscribe();
    };
  }, [roleToolEnabled]);

  if (loading || !roleToolReady) return null;

  return (
    <ToastProvider>
      {import.meta.env.DEV && roleToolEnabled && location.pathname !== '/local-role-switcher' && <div className="fixed bottom-4 right-4 z-50 text-right">
        {localToolError && <p role="alert" className="mb-2 max-w-xs rounded-lg bg-red-50 p-2 text-xs text-red-800">{localToolError}</p>}
        <button type="button" onClick={() => { setLocalToolError(''); window.api.openLocalRoleSwitcher().catch((error) => setLocalToolError(error.message || 'Restart npm run dev to open local tools.')); }} className="min-h-10 rounded-lg border border-blue-300 bg-white px-4 py-2 text-sm font-semibold text-blue-700 shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300">Switch test role</button>
      </div>}
      <Routes>
        {roleToolEnabled && <Route path="/local-role-switcher" element={<LocalRoleSwitcher />} />}
        <Route path="/login" element={<Login onLogin={() => setIsAuthenticated(true)} />} />

        <Route path="/" element={isAuthenticated ? <CallSessionProvider><Layout onLogout={() => setIsAuthenticated(false)} /></CallSessionProvider> : <Navigate to="/login" replace />}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="dashboard" element={<Dashboard />} />
          <Route path="incidents" element={<Incidents />} />
          <Route path="incidents/:id" element={<IncidentDetail />} />
          <Route path="agencies" element={<Agencies />} />
          <Route path="reports" element={<Reports />} />
          <Route path="users" element={<Users />} />
          <Route path="settings" element={<Settings />} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route path="logs" element={<MainDispatcherOnly><LogsPage /></MainDispatcherOnly>} />
          <Route path="maintenance" element={<MainDispatcherOnly><Settings mode="maintenance" /></MainDispatcherOnly>} />
          <Route path="ai-analysis" element={<AIAnalysis />} />
          <Route path="calls" element={<Calls />} />
        </Route>
      </Routes>
    </ToastProvider>
  );
}

export default App;
