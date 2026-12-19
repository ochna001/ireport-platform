import {
    AlertTriangle,
    Bell,
    Bug,
    CheckCircle,
    Database,
    Download,
    FileJson,
    FileSpreadsheet,
    Key,
    Lock,
    LogOut,
    Monitor,
    Moon,
    RefreshCw,
    RotateCcw,
    Save,
    Shield,
    Sun,
    Volume2,
    VolumeX,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { getRoleLabel, getSessionScope } from '../utils/sessionScope';
import AccountMaintenanceSettings from '../components/AccountMaintenanceSettings';
import DemoDatasetSettings from '../components/DemoDatasetSettings';
import { version as appVersion } from '../../../package.json';

const SETTINGS_KEY = 'ireport_admin_settings';

interface AppSettings {
  notifications: {
    enabled: boolean;
    sound: boolean;
    desktop: boolean;
  };
  display: {
    theme: 'light' | 'dark';
    compactMode: boolean;
  };
  security: {
    debugMode: boolean;
  };
  session: {
    role?: string;
    agencyId?: number;
    agencyShortName?: string;
    stationId?: number;
    stationName?: string;
    userId?: string;
  };
}

interface AgencyOption {
  id: number;
  name: string;
  short_name: string;
}

interface StationOption {
  id: number;
  name: string;
  agency_id: number;
  agencies?: { short_name?: string; name?: string };
}

function SessionInfo() {
  const scope = useMemo(() => getSessionScope(), []);
  return (
    <>
      <p><span className="font-semibold">Role:</span> {getRoleLabel(scope.role)}</p>
      <p><span className="font-semibold">Agency:</span> {scope.agencyShortName || '—'}</p>
      <p><span className="font-semibold">Station:</span> {scope.stationName || scope.stationId || '—'}</p>
    </>
  );
}

function Settings({ mode = 'preferences' }: { mode?: 'preferences' | 'maintenance' }) {
  const maintenance = mode === 'maintenance';
  const { role } = useMemo(() => getSessionScope(), []);
  const isAdmin = role === 'Admin';
  const [settings, setSettings] = useState<AppSettings>({
    notifications: { enabled: true, sound: true, desktop: true },
    display: { theme: 'light', compactMode: false },
    security: { debugMode: false },
    session: {},
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [exportFormat, setExportFormat] = useState<'csv' | 'json'>('csv');
  const [exporting, setExporting] = useState(false);
  const [showPinChange, setShowPinChange] = useState(false);
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [pinError, setPinError] = useState('');
  const [pinSuccess, setPinSuccess] = useState(false);
  const [agencies, setAgencies] = useState<AgencyOption[]>([]);
  const [stations, setStations] = useState<StationOption[]>([]);
  const navigate = useNavigate();

  // Load settings from localStorage on mount
  useEffect(() => {
    loadSettings();
  }, []);

  useEffect(() => {
    const loadOptions = async () => {
      try {
        const [agencyList, stationList] = await Promise.all([
          window.api.getAgencies(),
          window.api.getAgencyStations(),
        ]);
        setAgencies(agencyList || []);
        setStations(stationList || []);
      } catch (error) {
        console.error('Failed to load agency/station options:', error);
      }
    };

    loadOptions();
  }, []);

  // Auto-save settings when they change
  useEffect(() => {
    if (!loading) {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      
      // Apply theme
      if (settings.display.theme === 'dark') {
        document.documentElement.classList.add('dark');
      } else {
        document.documentElement.classList.remove('dark');
      }
    }
  }, [settings, loading]);

  const loadSettings = async () => {
    try {
      // First try localStorage
      const saved = localStorage.getItem(SETTINGS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        // Merge with defaults to handle missing properties from old saved settings
        const scopedSession = getSessionScope();
        setSettings({
          notifications: { 
            enabled: true, 
            sound: true, 
            desktop: true,
            ...parsed.notifications 
          },
          display: { theme: parsed.display?.theme === 'dark' ? 'dark' : 'light', compactMode: parsed.display?.compactMode === true },
          security: { 
            debugMode: false,
            ...parsed.security 
          },
          session: { ...(scopedSession || {}) },
        });
      } else {
        // Fallback to API defaults
        const data = await window.api.getSettings();
        const scopedSession = getSessionScope();
        setSettings({
          notifications: { enabled: true, sound: true, desktop: true, ...data?.notifications },
          display: { theme: data?.display?.theme === 'dark' ? 'dark' : 'light', compactMode: data?.display?.compactMode === true },
          security: { debugMode: false, ...data?.security },
          session: { ...(scopedSession || {}) },
        });
      }
    } catch (error) {
      console.error('Failed to load settings:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await window.api.updateSettings(settings);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (error) {
      console.error('Failed to save settings:', error);
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const scope = getSessionScope();
      const filters: any = {};
      if (scope.role === 'Chief' && scope.stationId) {
        filters.stationId = scope.stationId;
        if (scope.agencyShortName) {
          filters.agency = scope.agencyShortName.toLowerCase();
        }
      }

      const data = await window.api.exportIncidents({ format: exportFormat, filters });
      
      // Create download
      const blob = new Blob([data], { 
        type: exportFormat === 'csv' ? 'text/csv' : 'application/json' 
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `incidents_export_${new Date().toISOString().split('T')[0]}.${exportFormat}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('Failed to export:', error);
    } finally {
      setExporting(false);
    }
  };

  const handleReset = () => {
    setSettings(current => maintenance ? { ...current,
      security: { debugMode: false },
    } : { ...current,
      notifications: { enabled: true, sound: true, desktop: true },
      display: { theme: 'light', compactMode: false },
    });
    if (maintenance) window.api.setDebugMode(false).catch(() => {});
  };

  // Helper to handle numeric PIN input
  const handlePinInput = (setter: (val: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    if (val === '' || /^\d+$/.test(val)) {
      setter(val);
    }
  };

  const handlePinChange = () => {
    setPinError('');
    setPinSuccess(false);
    
    // Get stored PIN (default is '1234')
    const storedPin = localStorage.getItem('ireport_admin_pin') || '1234';
    
    if (currentPin !== storedPin) {
      setPinError('Current PIN is incorrect');
      return;
    }
    
    if (newPin.length < 4) {
      setPinError('New PIN must be at least 4 digits');
      return;
    }
    
    if (newPin !== confirmPin) {
      setPinError('New PINs do not match');
      return;
    }
    
    // Save new PIN
    localStorage.setItem('ireport_admin_pin', newPin);
    setPinSuccess(true);
    setCurrentPin('');
    setNewPin('');
    setConfirmPin('');
    setShowPinChange(false);
    
    setTimeout(() => setPinSuccess(false), 3000);
  };

  const handleLogout = () => {
    window.api.logout().catch(() => {});
    localStorage.removeItem('ireport_admin_auth');
    localStorage.removeItem('ireport_admin_current_user');
    navigate('/login');
  };

  const filteredStations = settings.session?.agencyId
    ? stations.filter((s) => s.agency_id === settings.session?.agencyId)
    : stations;

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  return (
    <div className="p-6 w-full max-w-4xl mx-auto dark:bg-slate-950">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-800 dark:text-white">{maintenance ? 'Maintenance' : 'Settings'}</h1>
          <p className="text-slate-500 dark:text-slate-400 text-sm mt-1">{maintenance ? 'Technical settings, AI review and exceptional account actions' : 'Alerts, display and account access'}</p>
        </div>
        <div className="flex gap-3">
          <button
            onClick={handleReset}
            className="flex items-center gap-2 px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors dark:text-slate-300"
          >
            <RotateCcw className="w-4 h-4" />
            Reset
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50"
          >
            {saved ? (
              <>
                <CheckCircle className="w-4 h-4" />
                Saved!
              </>
            ) : saving ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                Saving...
              </>
            ) : (
              <>
                <Save className="w-4 h-4" />
                Save Changes
              </>
            )}
          </button>
        </div>
      </div>

      <div className="space-y-6">
        {maintenance && isAdmin && <DemoDatasetSettings />}
        {maintenance && <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
          <h2 className="font-semibold text-slate-900 dark:text-white">AI review</h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Open analysis records, manual reanalysis, and pipeline diagnostics.</p>
          <Link to="/ai-analysis" className="mt-3 inline-flex min-h-10 items-center rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white">Open AI review</Link>
        </section>}
        {!maintenance && <>
        {/* Session Scope Section (read-only, driven by login) */}
        <section className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-slate-100 dark:border-slate-700 overflow-hidden">
          <div className="p-4 border-b border-slate-100 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Shield className="w-5 h-5 text-purple-600" />
              <div>
                <h2 className="font-semibold text-slate-800 dark:text-white">Session Scope</h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">Your account determines which agencies and stations you can access.</p>
              </div>
            </div>
          </div>
          <div className="p-4 space-y-2 text-sm text-slate-700 dark:text-slate-300">
            <SessionInfo />
            <p className="text-slate-500 dark:text-slate-400">To change scope, log out and sign in with a different account.</p>
          </div>
        </section>

        {/* Notifications Section */}
        <section className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-slate-100 dark:border-slate-700 overflow-hidden">
          <div className="p-4 border-b border-slate-100 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
            <div className="flex items-center gap-3">
              <Bell className="w-5 h-5 text-blue-600" />
              <h2 className="font-semibold text-slate-800 dark:text-white">Notifications</h2>
            </div>
          </div>
          <div className="p-4 space-y-4">
            <ToggleSetting
              label="Enable Notifications"
              description="Receive notifications for new incidents and updates"
              enabled={settings.notifications.enabled}
              onChange={(enabled) => setSettings({
                ...settings,
                notifications: { ...settings.notifications, enabled }
              })}
            />
            <ToggleSetting
              label="Sound Alerts"
              description="Play a sound for new unread notifications"
              enabled={settings.notifications.sound}
              onChange={(sound) => setSettings({
                ...settings,
                notifications: { ...settings.notifications, sound }
              })}
              icon={settings.notifications.sound ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            />
            <button type="button" onClick={() => void window.api.playNotificationSound().catch(console.error)}
              className="ml-8 min-h-9 rounded-lg border border-border-token px-3 text-sm font-medium text-fg-default hover:bg-surface-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">
              Test sound
            </button>
            <ToggleSetting
              label="Desktop Notifications"
              description="Show system notifications on desktop"
              enabled={settings.notifications.desktop}
              onChange={(desktop) => setSettings({
                ...settings,
                notifications: { ...settings.notifications, desktop }
              })}
            />
          </div>
        </section>

        {/* Display Section */}
        <section className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-slate-100 dark:border-slate-700 overflow-hidden">
          <div className="p-4 border-b border-slate-100 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
            <div className="flex items-center gap-3">
              <Monitor className="w-5 h-5 text-purple-600" />
              <h2 className="font-semibold text-slate-800 dark:text-white">Display</h2>
            </div>
          </div>
          <div className="p-4 space-y-4">
            <div className="flex items-center justify-between py-2">
              <div>
                <p className="font-medium text-slate-800 dark:text-white">Theme</p>
                <p className="text-sm text-slate-500 dark:text-slate-400">Choose your preferred color scheme</p>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setSettings({
                    ...settings,
                    display: { ...settings.display, theme: 'light' }
                  })}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg border transition-colors ${
                    settings.display.theme === 'light'
                      ? 'bg-blue-50 border-blue-200 text-blue-700 dark:bg-blue-900/30 dark:border-blue-700 dark:text-blue-400'
                      : 'border-slate-200 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 dark:text-slate-300'
                  }`}
                >
                  <Sun className="w-4 h-4" />
                  Light
                </button>
                <button
                  onClick={() => setSettings({
                    ...settings,
                    display: { ...settings.display, theme: 'dark' }
                  })}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg border transition-colors ${
                    settings.display.theme === 'dark'
                      ? 'bg-blue-50 border-blue-200 text-blue-700 dark:bg-blue-900/30 dark:border-blue-700 dark:text-blue-400'
                      : 'border-slate-200 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 dark:text-slate-300'
                  }`}
                >
                  <Moon className="w-4 h-4" />
                  Dark
                </button>
              </div>
            </div>
            <ToggleSetting
              label="Compact Mode"
              description="Use smaller spacing and fonts for more content"
              enabled={settings.display.compactMode}
              onChange={(compactMode) => setSettings({
                ...settings,
                display: { ...settings.display, compactMode }
              })}
            />
          </div>
        </section>

        </>}
        {maintenance && <>
        {/* Sync Section */}
        <section className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-slate-100 dark:border-slate-700 overflow-hidden">
          <div className="p-4 border-b border-slate-100 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
            <div className="flex items-center gap-3">
              <Database className="w-5 h-5 text-green-600" />
              <h2 className="font-semibold text-slate-800 dark:text-white">Data Sync</h2>
            </div>
          </div>
          <p className="p-4 text-sm text-slate-600 dark:text-slate-300">Admin syncs with the server every 30 seconds.</p>
        </section>

        {/* Export Section */}
        <section className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-slate-100 dark:border-slate-700 overflow-hidden">
          <div className="p-4 border-b border-slate-100 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
            <div className="flex items-center gap-3">
              <Download className="w-5 h-5 text-orange-600" />
              <h2 className="font-semibold text-slate-800 dark:text-white">Export Data</h2>
            </div>
          </div>
          <div className="p-4">
            <p className="text-sm text-slate-600 dark:text-slate-400 mb-4">
              Export all incident data for reporting or backup purposes.
            </p>
            <div className="flex items-center gap-4">
              <div className="flex gap-2">
                <button
                  onClick={() => setExportFormat('csv')}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg border transition-colors ${
                    exportFormat === 'csv'
                      ? 'bg-orange-50 border-orange-200 text-orange-700 dark:bg-orange-900/30 dark:border-orange-700 dark:text-orange-400'
                      : 'border-slate-200 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 dark:text-slate-300'
                  }`}
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  CSV
                </button>
                <button
                  onClick={() => setExportFormat('json')}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg border transition-colors ${
                    exportFormat === 'json'
                      ? 'bg-orange-50 border-orange-200 text-orange-700 dark:bg-orange-900/30 dark:border-orange-700 dark:text-orange-400'
                      : 'border-slate-200 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 dark:text-slate-300'
                  }`}
                >
                  <FileJson className="w-4 h-4" />
                  JSON
                </button>
              </div>
              <button
                onClick={handleExport}
                disabled={exporting}
                className="flex items-center gap-2 px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 transition-colors disabled:opacity-50"
              >
                {exporting ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    Exporting...
                  </>
                ) : (
                  <>
                    <Download className="w-4 h-4" />
                    Export Incidents
                  </>
                )}
              </button>
            </div>
          </div>
        </section>

        </>}
        {/* Security Section */}
        {maintenance && isAdmin && <AccountMaintenanceSettings />}
        {isAdmin && (
        <section className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-slate-100 dark:border-slate-700 overflow-hidden">
          <div className="p-4 border-b border-slate-100 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
            <div className="flex items-center gap-3">
              <Lock className="w-5 h-5 text-red-600" />
              <h2 className="font-semibold text-slate-800 dark:text-white">Security</h2>
            </div>
          </div>
          <div className="p-4 space-y-4">
            {!maintenance && <>
            {pinSuccess && (
              <div className="p-3 bg-green-50 dark:bg-green-900/30 border border-green-200 dark:border-green-800 rounded-lg">
                <p className="text-green-700 dark:text-green-400 text-sm">PIN changed successfully!</p>
              </div>
            )}
            
            {!showPinChange ? (
              <div className="flex items-center justify-between py-2">
                <div>
                  <p className="font-medium text-slate-800 dark:text-white">Access PIN</p>
                  <p className="text-sm text-slate-500 dark:text-slate-400">Change your Admin access PIN</p>
                </div>
                <button
                  onClick={() => setShowPinChange(true)}
                  className="flex items-center gap-2 px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300"
                >
                  <Key className="w-4 h-4" />
                  Change PIN
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Current PIN</label>
                  <input
                    type="password"
                    value={currentPin}
                    onChange={handlePinInput(setCurrentPin)}
                    maxLength={6}
                    className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white"
                    placeholder="Enter current PIN"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">New PIN</label>
                  <input
                    type="password"
                    value={newPin}
                    onChange={handlePinInput(setNewPin)}
                    maxLength={6}
                    className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white"
                    placeholder="Enter new PIN (4-6 digits)"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Confirm New PIN</label>
                  <input
                    type="password"
                    value={confirmPin}
                    onChange={handlePinInput(setConfirmPin)}
                    maxLength={6}
                    className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white"
                    placeholder="Confirm new PIN"
                  />
                </div>
                {pinError && (
                  <p className="text-red-500 text-sm">{pinError}</p>
                )}
                <div className="flex gap-2">
                  <button
                    onClick={handlePinChange}
                    className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
                  >
                    <CheckCircle className="w-4 h-4" />
                    Save PIN
                  </button>
                  <button
                    onClick={() => {
                      setShowPinChange(false);
                      setCurrentPin('');
                      setNewPin('');
                      setConfirmPin('');
                      setPinError('');
                    }}
                    className="px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            </>}
            {maintenance && <>
            <div className="border-t border-slate-100 dark:border-slate-700 pt-4">
              <div className="flex items-center justify-between py-2">
                <div className="flex items-center gap-3">
                  <Bug className="w-4 h-4 text-orange-500" />
                  <div>
                    <p className="font-medium text-slate-800 dark:text-white">Debug Mode</p>
                    <p className="text-sm text-slate-500 dark:text-slate-400">Enable developer tools for troubleshooting</p>
                  </div>
                </div>
                <button
                  onClick={async () => {
                    const newDebugMode = !settings.security.debugMode;
                    setSettings({
                      ...settings,
                      security: { ...settings.security, debugMode: newDebugMode }
                    });
                    // Notify main process to toggle DevTools
                    try {
                      await window.api.setDebugMode(newDebugMode);
                    } catch (err) {
                      console.error('Failed to set debug mode:', err);
                    }
                  }}
                  className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                    settings.security.debugMode ? 'bg-blue-600' : 'bg-slate-200 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                      settings.security.debugMode ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
              {settings.security.debugMode && (
                <div className="mt-2 p-3 bg-orange-50 dark:bg-orange-900/20 border border-orange-200 dark:border-orange-800 rounded-lg">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-orange-600 mt-0.5 flex-shrink-0" />
                    <div className="text-sm">
                      <p className="text-orange-800 dark:text-orange-300 font-medium">Debug mode is enabled</p>
                      <p className="text-orange-600 dark:text-orange-400 text-xs mt-1">
                        Press F12 or Ctrl+Shift+I to open Developer Tools. Disable this in production.
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>

            </>}
            {!maintenance && <>
            <div className="border-t border-slate-100 dark:border-slate-700 pt-4">
              <div className="flex items-center justify-between py-2">
                <div>
                  <p className="font-medium text-slate-800 dark:text-white">Logout</p>
                  <p className="text-sm text-slate-500 dark:text-slate-400">Sign out of the dispatch dashboard</p>
                </div>
                <button
                  onClick={handleLogout}
                  className="flex items-center gap-2 px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700"
                >
                  <LogOut className="w-4 h-4" />
                  Logout
                </button>
              </div>
            </div>
            </>}
          </div>
        </section>
        )}

        {/* About Section */}
        {maintenance && <section className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-slate-100 dark:border-slate-700 overflow-hidden">
          <div className="p-4 border-b border-slate-100 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
            <div className="flex items-center gap-3">
              <Shield className="w-5 h-5 text-slate-600 dark:text-slate-400" />
              <h2 className="font-semibold text-slate-800 dark:text-white">About</h2>
            </div>
          </div>
          <div className="p-6">
            <div className="space-y-4">
              <div>
                <h3 className="text-lg font-semibold text-slate-800 dark:text-white">iReport Dispatch Dashboard</h3>
                <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Version {appVersion}</p>
              </div>
              
              <div className="border-t border-slate-200 dark:border-slate-700 pt-4">
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  Incident reporting and management system for Camarines Norte LGU
                </p>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-700">
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Built with Electron + React</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Multi-agency incident coordination platform
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-slate-400">© 2025</p>
                  <p className="text-xs text-slate-400">Camarines Norte LGU</p>
                </div>
              </div>
            </div>
          </div>
        </section>}
      </div>
    </div>
  );
}

// Toggle Setting Component
function ToggleSetting({
  label,
  description,
  enabled,
  onChange,
  icon,
}: {
  label: string;
  description: string;
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  icon?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between py-2">
      <div className="flex items-center gap-3">
        {icon && <span className="text-slate-400 dark:text-slate-500">{icon}</span>}
        <div>
          <p className="font-medium text-slate-800 dark:text-white">{label}</p>
          <p className="text-sm text-slate-500 dark:text-slate-400">{description}</p>
        </div>
      </div>
      <button
        onClick={() => onChange(!enabled)}
        className={`relative w-12 h-6 rounded-full transition-colors ${
          enabled ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-600'
        }`}
      >
        <span
          className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
            enabled ? 'left-7' : 'left-1'
          }`}
        />
      </button>
    </div>
  );
}

export default Settings;
