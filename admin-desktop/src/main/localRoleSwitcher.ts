import { app, BrowserWindow, globalShortcut, ipcMain, type Input, type IpcMainInvokeEvent } from 'electron';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { readFileSync } from 'fs';
import { join } from 'path';
import { readStationAccountVault, registerStationLogins, savedStationCredential } from './stationAccounts';

type Role = 'Admin' | 'Chief' | 'Desk Officer';
export function isRoleSwitcherShortcut(input: Input) {
  const zero = input.code === 'Digit0' || input.code === 'Numpad0' || input.key === '0' || input.key === ')';
  // Windows can reserve Ctrl+Shift+0 for input languages. Keep Ctrl+Alt+0 as an alternative.
  return input.type === 'keyDown' && !input.isAutoRepeat && input.control && zero &&
    (input.shift || input.alt);
}
export function roleSwitcherEnabled() {
  if (!app.isPackaged) return process.env.NODE_ENV === 'development';
  try { return JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')).ireportTestTools === true; }
  catch { return false; }
}

export function registerLocalRoleSwitcher(options: {
  mainWindow: () => BrowserWindow | null; client: SupabaseClient; adminClient: SupabaseClient;
  url: string; key: string; resetScope: (role: Role) => void;
  logLogin: (details: Record<string, unknown>, userId?: string, email?: string) => Promise<unknown>;
  adminProfile: () => Promise<string>;
}) {
  if (!roleSwitcherEnabled()) throw new Error('Station role switching is disabled in this build.');
  let window: BrowserWindow | null = null;
  let switching = false;
  let unlocked = false;
  let lastPinAttempt = 0;
  let lastToggleAt = 0;
  const close = () => { unlocked = false; window?.close(); };
  const toggle = () => {
    const now = Date.now();
    if (now - lastToggleAt < 250) return;
    lastToggleAt = now;
    if (window && !window.isDestroyed()) close();
    else open();
  };
  const shortcuts = ['CommandOrControl+Alt+0', 'CommandOrControl+Shift+0'];
  const syncWindowShortcuts = () => {
    const focused = BrowserWindow.getFocusedWindow();
    const isAdminFocused = Boolean(focused && (focused === options.mainWindow() || focused === window));
    for (const accelerator of shortcuts) {
      if (isAdminFocused) {
        if (!globalShortcut.isRegistered(accelerator)) {
          try { globalShortcut.register(accelerator, () => toggle()); } catch { /* ignore OS-claimed shortcut */ }
        }
      } else if (globalShortcut.isRegistered(accelerator)) {
        globalShortcut.unregister(accelerator);
      }
    }
  };
  app.on('browser-window-focus', syncWindowShortcuts);
  app.on('browser-window-blur', () => { setTimeout(syncWindowShortcuts, 50); });
  options.mainWindow()?.once('ready-to-show', syncWindowShortcuts);
  syncWindowShortcuts();
  app.on('will-quit', () => {
    for (const accelerator of shortcuts) {
      if (globalShortcut.isRegistered(accelerator)) globalShortcut.unregister(accelerator);
    }
  });
  const requireCaller = (event: IpcMainInvokeEvent, panelOnly = true, needsUnlock = true) => {
    const allowed = event.sender.id === window?.webContents.id || (!panelOnly && event.sender.id === options.mainWindow()?.webContents.id);
    if (!allowed || event.senderFrame !== event.sender.mainFrame) throw new Error('Open the station role switcher from the Admin app.');
    if (needsUnlock && !unlocked) throw new Error('Unlock the testing tools with the testing PIN.');
  };
  const open = () => {
    if (window && !window.isDestroyed()) { window.show(); window.focus(); return; }
    const parent = options.mainWindow();
    if (!parent) throw new Error('Open the Admin app first.');
    unlocked = false;
    window = new BrowserWindow({ title: 'iReport · Station role switcher', width: 540, height: 780, minWidth: 440, minHeight: 500,
      autoHideMenuBar: true, parent,
      webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    window.setMenuBarVisibility(false);
    window.webContents.on('before-input-event', (event, input) => {
      if (isRoleSwitcherShortcut(input)) {
        event.preventDefault(); close();
      }
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.on('closed', () => { window = null; unlocked = false; });
    if (app.isPackaged) void window.loadFile(join(__dirname, '../renderer/index.html'), { hash: '/local-role-switcher' });
    else void window.loadURL('http://127.0.0.1:5174/#/local-role-switcher');
  };
  ipcMain.handle('localRoles:open', event => { requireCaller(event, false, false); open(); });
  ipcMain.handle('localRoles:state', event => { requireCaller(event, true, false); return { unlocked }; });
  ipcMain.handle('localRoles:unlock', async (event, pin: string) => {
    requireCaller(event, true, false);
    if (Date.now() - lastPinAttempt < 1000) throw new Error('Wait a moment and try again.');
    lastPinAttempt = Date.now();
    if (typeof pin !== 'string' || pin !== '1234') throw new Error('Incorrect testing PIN.');
    unlocked = true;
    return { unlocked: true };
  });
  ipcMain.handle('localRoles:list', async event => {
    requireCaller(event);
    const [{ data: stations, error }, { data: accounts, error: accountError }] = await Promise.all([
      options.adminClient.from('agency_stations').select('id,name,agency_id,agencies(name,short_name)').order('name'),
      options.adminClient.from('profiles').select('id,station_id,role,login_username').eq('account_disabled', false).not('login_username', 'is', null).in('role', ['Chief', 'Desk Officer']),
    ]);
    if (error || accountError) throw new Error(error?.message || accountError?.message);
    const saved = readStationAccountVault();
    return (stations || []).map(station => ({ ...station, accounts: (accounts || []).filter(account => account.station_id === station.id)
      .map(account => ({ username: account.login_username, role: account.role, registered: saved.some(entry => entry.userId === account.id && entry.username === account.login_username) })) }));
  });
  ipcMain.handle('localRoles:register', async (event, password: string) => {
    requireCaller(event);
    if (switching) throw new Error('An account operation is already in progress.');
    switching = true;
    try { return await registerStationLogins(options.adminClient, options.url, options.key, password); }
    finally { switching = false; }
  });
  ipcMain.handle('localRoles:switch', async (event, input: { stationId?: number; role: Role }) => {
    requireCaller(event);
    if (switching) throw new Error('An account switch is already in progress.');
    if (!input || !['Admin', 'Chief', 'Desk Officer'].includes(input.role)) throw new Error('Choose Desk Officer, Chief, or Admin.');
    const main = options.mainWindow();
    if (!main) throw new Error('Open the Admin app first.');
    switching = true;
    try {
      let profile: any;
      if (input.role === 'Admin') {
        const { error } = await options.client.auth.signOut({ scope: 'local' });
        if (error) throw new Error(error.message);
        profile = { id: await options.adminProfile(), role: 'Admin', display_name: 'Admin' };
      } else {
        if (!Number.isInteger(input.stationId) || Number(input.stationId) <= 0) throw new Error('Choose a valid station.');
        const { data: loaded, error } = await options.adminClient.from('profiles')
          .select('*, agencies(name,short_name), agency_stations:station_id(id,name,agency_id,address,latitude,longitude)')
          .eq('station_id', input.stationId).eq('role', input.role).eq('account_disabled', false).not('login_username', 'is', null).single();
        if (error || !loaded) throw new Error('The standard account for this station and role is unavailable.');
        const credential = savedStationCredential(loaded.login_username);
        if (credential.userId !== loaded.id || credential.email !== loaded.email) throw new Error('Register the current station logins on this PC again.');
        const loginClient = createClient(options.url, options.key, { auth: { persistSession: false, autoRefreshToken: false } });
        const { data: login, error: loginError } = await loginClient.auth.signInWithPassword({ email: credential.email, password: credential.password });
        if (loginError || !login.session || login.user?.id !== loaded.id) throw new Error('The saved login could not be verified. Register the station password again.');
        const { error: sessionError } = await options.client.auth.setSession({ access_token: login.session.access_token, refresh_token: login.session.refresh_token });
        if (sessionError) throw new Error(sessionError.message);
        const address = loaded.agency_stations?.address || '';
        const municipalities = ['Basud', 'Capalonga', 'Daet', 'Jose Panganiban', 'Labo', 'Mercedes', 'Paracale', 'San Lorenzo Ruiz', 'San Vicente', 'Santa Elena', 'Talisay', 'Vinzons'];
        profile = { ...loaded, agencyShortName: loaded.agencies?.short_name, stationName: loaded.agency_stations?.name,
          stationAddress: address, stationMunicipality: municipalities.find(name => address.toLowerCase().includes(name.toLowerCase())) || '' };
      }
      options.resetScope(input.role);
      await options.logLogin({ source: 'station_role_switcher', role: profile.role, station_id: profile.station_id || null }, profile.id, profile.email);
      main.webContents.send('localRoles:changed', profile);
      main.show(); main.focus();
      return { role: profile.role, stationName: profile.stationName || null, displayName: profile.display_name };
    } finally { switching = false; }
  });
  return { open, close, toggle, syncWindowShortcuts };
}
