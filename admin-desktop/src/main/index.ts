import { TeamChatStore, teamChatNetworkError } from './teamChatStore';
import { isRoleSwitcherShortcut, registerLocalRoleSwitcher, roleSwitcherEnabled } from './localRoleSwitcher';
import type { AgencyConfigurationInput } from '../shared/agency';
import { publishReviewedFinalReport } from './finalReportWorkflow';
import { requireFinalReportActor, withFinalReportAttribution } from './finalReportAccess';
import { getAssessmentUrgency } from '../shared/assessmentPresentation';
import { registerPdfExportHandlers } from './pdfExportIpc';
import { registerReportStudio } from './reportStudioIpc';
import { registerMdrrmoTallyHandlers } from './mdrrmoTallyIpc';
import { createClient } from '@supabase/supabase-js';
import { establishPinAdminSession } from './pinAdminSession';
import type { DemoDatasetStage } from './demoDatasetSwitch';
import { isDatasetSwitchRequest, runDatasetApi, type DatasetSwitchRequest } from './demoDatasetApi';
import { validateCallIncidentInput } from '../shared/callIncidentInput';
import { assertDispatcherAvailable, getCallSessionOwner, prepareCallSessionTransition } from './callSessionState';
import { lookupDeviceLocationAddress } from './deviceLocationAddress';
import { createHash, randomUUID } from 'crypto';
import { config, parse } from 'dotenv';
import { app, BrowserWindow, dialog, ipcMain, session, shell, type IpcMainInvokeEvent } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import fetch, { Headers as FetchHeaders, type RequestInit as FetchRequestInit, type Response as FetchResponse } from 'node-fetch';
import { join } from 'path';
import { supabaseRealtime } from './supabaseRealtime';
import { normalizeFallbackUrl, resolveWorkerUrls, type SettingRow } from './aiWorkerConfig';
import { createAgentKAdminClient, resolveAgentKAdminConfig } from './agentKAdminClient';
import { buildStoredAgentKAssessmentResponse } from './agentKStoredAssessment';
import { getDatabase, initDatabase } from './database';
import { IncidentChatStore } from './incidentChatStore';
import { getMunicipalityFromCoordinates, isInMunicipality } from './geoUtils';
import { PushNotificationService } from './pushNotificationService';
import { SyncManager } from './sync';
import { buildIncidentScopeFilter, dispatchIncident, type DispatchIncidentInput } from './incidentWorkflow';
import type { ClearBfpEngineInput, SaveBfpEngineInput } from '../shared/bfpEngines';
import type { ClearPnpPatrolTeamInput, SavePnpPatrolTeamInput } from '../shared/pnpPatrolTeams';
import { incidentWorkQueueFilter } from '../shared/incidentAssignment';
import type { IncidentChatRequest, SendIncidentChatRequest } from '../shared/incidentChat';

// ============================================
// OBFUSCATED CONFIGURATION
// Keys are encoded and split for security
// ============================================

// Decode function - assembles key at runtime
const _d = (e: string): string => Buffer.from(e, 'base64').toString('utf-8');

// Split and encoded parts (not readable as plain text)
const _p1 = 'ZXlKaGJHY2lPaUpJVXpJMU5pSXNJblI1Y0NJNklrcFhWQ0o5LmV5SnBjM01pT2lKemQ=';
const _p2 = 'WEJoWW1GelpTSXNJbkpsWmlJNkltRm5aMmh4YW10NWVuQnJlSFpzZG5WeWFuQnFJaXdpY205c1pTSTZJbk5sY25acFkyVmZjbTlzWlNJc0ltbGhkQ0k2TVRjMk1qSXhPVEU0T0N3aVpYaHdJam95TURjM056azFNVGc0ZlEubHZ0X21remhadC0tcEFFaGM3QTFSNF9jN01STDJsUzZaeTNZaFFfclhzWQ==';
const _u1 = 'aHR0cHM6Ly9hZ2docWpreXpwa3h2bHZ1cmpwai5zdXBhYmFzZS5jbw==';

// Assemble at runtime - harder to find in binary
const getConfig = () => ({
  SUPABASE_URL: _d(_u1),
  SUPABASE_KEY: _d(_p1) + _d(_p2),
  GOOGLE_PLACES_API_KEY: import.meta.env.MAIN_VITE_GOOGLE_MAPS_API_KEY || '',
});

const EMBEDDED_CONFIG = getConfig();

// Try to load .env file (for development or if user provides one)
const possibleEnvPaths = [
  join(__dirname, '.env'),
  join(__dirname, '../.env'),
  join(__dirname, '../../.env'),
  join(process.cwd(), '.env'),
  join(app.getPath('userData'), '.env'), // User data folder
];

let envLoaded = false;
for (const envPath of possibleEnvPaths) {
  if (existsSync(envPath)) {
    console.log('[Admin] Loading .env from:', envPath);
    config({ path: envPath });
    envLoaded = true;
    break;
  }
}

// In the workspace dev setup the AI worker keeps its key in its own .env.
// Import only that key when Admin has not supplied one explicitly; packaged
// deployments should set AI_WORKER_API_KEY in the Admin .env/userData config.
if (!process.env.AI_WORKER_API_KEY) {
  const workerEnvPaths = [
    process.env.AI_WORKER_ENV_PATH,
    join(process.cwd(), '..', 'ireportAI-v1', '.env'),
    join(__dirname, '..', '..', '..', 'ireportAI-v1', '.env'),
  ].filter((path): path is string => Boolean(path));
  for (const workerEnvPath of workerEnvPaths) {
    if (!existsSync(workerEnvPath)) continue;
    try {
      const workerEnv = parse(readFileSync(workerEnvPath));
      if (workerEnv.AI_WORKER_API_KEY) {
        process.env.AI_WORKER_API_KEY = workerEnv.AI_WORKER_API_KEY.trim();
        console.log('[Admin] Loaded AI worker authentication from:', workerEnvPath);
        break;
      }
    } catch (error) {
      console.warn('[Admin] Could not read AI worker environment:', error);
    }
  }
}

// Local capstone development keeps Agent K v2 in its own sibling project.
// Discover its service boundary when Admin has not supplied an explicit v2
// profile, just as the legacy worker key is discovered above. Values remain in
// process memory and are never printed or copied into the Admin environment.
if (!process.env.AGENT_K_V2_ADMIN_URL || !process.env.AGENT_K_V2_ADMIN_API_KEY) {
  const agentKEnvPaths = [
    process.env.AGENT_K_V2_ENV_PATH,
    join(process.cwd(), '..', 'ireportAi-agentK-v1', '.env'),
    join(__dirname, '..', '..', '..', 'ireportAi-agentK-v1', '.env'),
  ].filter((path): path is string => Boolean(path));
  for (const agentKEnvPath of agentKEnvPaths) {
    if (!existsSync(agentKEnvPath)) continue;
    try {
      const agentKEnv = parse(readFileSync(agentKEnvPath));
      if (agentKEnv.AGENT_K_VERSION !== 'v2' || !agentKEnv.AGENT_K_API_KEY) continue;
      if (!process.env.AGENT_K_V2_ADMIN_API_KEY) {
        process.env.AGENT_K_V2_ADMIN_API_KEY = agentKEnv.AGENT_K_API_KEY.trim();
      }
      if (!process.env.AGENT_K_V2_ADMIN_URL) {
        const port = String(agentKEnv.AGENT_K_PORT || '8011').trim();
        process.env.AGENT_K_V2_ADMIN_URL = `http://127.0.0.1:${port}`;
      }
      console.log('[Admin] Loaded local Agent K v2 boundary from:', agentKEnvPath);
      break;
    } catch (error) {
      console.warn('[Admin] Could not read local Agent K v2 environment:', error);
    }
  }
}

// Polyfill fetch for Supabase
if (!global.fetch) {
  (global as any).fetch = fetch;
}

// Always use embedded config, but allow .env to override if values are present
const supabaseUrl = process.env.SUPABASE_URL || process.env.EXPO_PUBLIC_SUPABASE_URL || EMBEDDED_CONFIG.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || EMBEDDED_CONFIG.SUPABASE_KEY;
const googlePlacesKey = process.env.GOOGLE_PLACES_API_KEY || process.env.GOOGLE_MAPS_API_KEY || EMBEDDED_CONFIG.GOOGLE_PLACES_API_KEY;

// Store for use in handlers
(global as any).GOOGLE_PLACES_API_KEY = googlePlacesKey;

if (!supabaseUrl || !supabaseKey) {
  console.error('[Admin] Missing Supabase credentials!');
  console.error('[Admin] Either set EMBEDDED_CONFIG in source or provide .env file');
}

console.log('[Admin] Supabase URL:', supabaseUrl);
console.log('[Admin] Supabase Key length:', supabaseKey?.length || 0);
console.log('[Admin] Config source:', envLoaded ? '.env file' : 'embedded');
console.log('[Admin] EMBEDDED_CONFIG.SUPABASE_URL:', EMBEDDED_CONFIG.SUPABASE_URL);
console.log('[Admin] EMBEDDED_CONFIG.SUPABASE_KEY length:', EMBEDDED_CONFIG.SUPABASE_KEY?.length || 0);

const supabase = createClient(supabaseUrl || '', supabaseKey || '', {
  auth: {
    persistSession: false,
    autoRefreshToken: true,
  },
  global: {
    fetch: fetch as any,
  },
  realtime: supabaseRealtime,
});

async function getCallActor(): Promise<string> {
  await getAuthorizedAdminAccessToken(true);
  const client = pinAdminActive ? pinAdminSession : supabase;
  const { data, error } = await client!.auth.getSession();
  if (error || !data.session?.user.id) throw new Error('Sign in before handling calls.');
  return data.session.user.id;
}

ipcMain.handle('calls:getActor', () => getCallActor());

ipcMain.handle('calls:listSessions', async (_event, payload?: {
  status?: string;
  limit?: number;
}) => {
  try {
    await getCallActor();
    const limit = Math.min(Math.max(Number(payload?.limit) || 50, 1), 200);
    const status = String(payload?.status || '').trim().toLowerCase();

    let query = supabase
      .from('call_sessions')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (status) {
      query = query.eq('status', status);
    }

    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  } catch (error: any) {
    console.error('[Admin] Failed to list call sessions:', error);
    throw new Error(error.message || 'Failed to list call sessions');
  }
});

ipcMain.handle('calls:updateSessionStatus', async (_event, payload: {
  sessionId: string;
  status: 'initiated' | 'ringing' | 'active' | 'ended' | 'cancelled' | 'failed';
  receiverUserId?: string;
}) => {
  try {
    const sessionId = String(payload?.sessionId || '').trim();
    const status = String(payload?.status || '').trim().toLowerCase();
    // Identity comes from the authenticated main process, including PIN Admin.
    const receiverUserId = await getCallActor();
    const allowedStatuses = new Set(['initiated', 'ringing', 'active', 'ended', 'cancelled', 'failed']);
    if (!sessionId) throw new Error('Missing sessionId');
    if (!status) throw new Error('Missing status');
    if (!allowedStatuses.has(status)) throw new Error('Invalid status');

    const { data: currentSession, error: currentError } = await supabase
      .from('call_sessions')
      .select('*')
      .eq('id', sessionId)
      .single();
    if (currentError) throw currentError;
    if (!currentSession) throw new Error('Call session not found');

    const transition = prepareCallSessionTransition(currentSession, status, receiverUserId);
    if (transition.noOp) return currentSession;
    if (status === 'active') {
      const { data: activeSessions, error } = await supabase.from('call_sessions')
        .select('id,status,receiver_user_id,metadata').eq('status', 'active');
      if (error) throw error;
      assertDispatcherAvailable(activeSessions || [], receiverUserId, sessionId);
    }
    const result = await supabase
      .from('call_sessions')
      .update(transition.updates)
      .eq('id', sessionId)
      .eq('updated_at', currentSession.updated_at)
      .select('*')
      .single();

    if (result.error) {
      if (result.error.code === 'PGRST116') {
        throw new Error('Call state changed by another dispatcher. Refresh and retry.');
      }
      throw result.error;
    }
    return result.data;
  } catch (error: any) {
    console.error('[Admin] Failed to update call session status:', error);
    throw new Error(error.message || 'Failed to update call session status');
  }
});

ipcMain.handle('calls:listTranscripts', async (_event, payload: {
  sessionId: string;
}) => {
  try {
    await getCallActor();
    const sessionId = String(payload?.sessionId || '').trim();
    if (!sessionId) throw new Error('Missing sessionId');

    const { data, error } = await supabase
      .from('call_transcripts')
      .select('*')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: true })
      .limit(2000);

    if (error) throw error;
    return data || [];
  } catch (error: any) {
    console.error('[Admin] Failed to list call transcripts:', error);
    throw new Error(error.message || 'Failed to list call transcripts');
  }
});

ipcMain.handle('calls:addTranscriptLine', async (_event, payload: {
  sessionId: string;
  room?: string;
  speaker: 'caller' | 'receiver' | 'dispatcher' | 'system';
  text: string;
  isFinal?: boolean;
}) => {
  try {
    const actor = await getCallActor();
    const sessionId = String(payload?.sessionId || '').trim();
    const speaker = String(payload?.speaker || '').trim().toLowerCase();
    const text = String(payload?.text || '').trim();
    const allowedSpeakers = new Set(['caller', 'receiver', 'dispatcher', 'system']);
    if (!sessionId) throw new Error('Missing sessionId');
    if (!speaker || !allowedSpeakers.has(speaker)) throw new Error('Invalid speaker');
    if (!text) throw new Error('Missing text');
    if (text.length > 3000) throw new Error('Transcript line exceeds 3000 characters');

    const { data: sessionData, error: sessionError } = await supabase
        .from('call_sessions')
        .select('id,status,room,receiver_user_id,metadata')
        .eq('id', sessionId)
        .single();
    if (sessionError) throw sessionError;
    const owner = getCallSessionOwner(sessionData);
    if (owner && owner !== actor) throw new Error('This call is assigned to another dispatcher.');
    const room = String(sessionData.room);

    const { data, error } = await supabase
      .from('call_transcripts')
      .insert({
        session_id: sessionId,
        room,
        speaker,
        text,
        is_final: payload?.isFinal !== false,
      })
      .select('*')
      .single();

    if (error) throw error;
    return data;
  } catch (error: any) {
    console.error('[Admin] Failed to add call transcript line:', error);
    throw new Error(error.message || 'Failed to add call transcript line');
  }
});

ipcMain.handle('calls:getTranscriptText', async (_event, payload: {
  sessionId: string;
}) => {
  try {
    await getCallActor();
    const sessionId = String(payload?.sessionId || '').trim();
    if (!sessionId) throw new Error('Missing sessionId');

    const { data, error } = await supabase
      .from('call_transcripts')
      .select('speaker,text,created_at')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: true })
      .limit(4000);

    if (error) throw error;

    const transcript = (data || [])
      .map((line: any) => `${String(line.speaker || 'caller')}: ${String(line.text || '').trim()}`)
      .filter((line: string) => line.trim().length > 0)
      .join('\n');

    return {
      sessionId,
      transcript,
      lines: data || [],
    };
  } catch (error: any) {
    console.error('[Admin] Failed to build call transcript text:', error);
    throw new Error(error.message || 'Failed to build call transcript text');
  }
});

// Initialize push notification service
const pushService = new PushNotificationService(supabase, supabaseKey);
let incidentChatActorId: string | null = null;
let incidentChatStore: IncidentChatStore | null = null;
const incidentChatFlushes = new Map<string, Promise<void>>();
const getIncidentChatStore = () => incidentChatStore ||= new IncidentChatStore(getDatabase());

async function sendQueuedIncidentMessage(params: SendIncidentChatRequest) {
  const actorId = await resolveDispatchAuditProfileId(params.actorId);
  const sessionUser = (await supabase.auth.getSession()).data.session?.user.id;
  if (sessionUser && sessionUser !== actorId) throw new Error('Sign in as the original dispatcher to send this queued message.');
  const { data, error } = await supabase.rpc('send_incident_message', {
    p_incident_id: params.incidentId, p_actor_id: actorId,
    p_client_message_id: params.clientMessageId, p_body: params.body, p_media_urls: params.mediaUrls || [],
  });
  if (error) throw new Error(error.message);
  return { ...data, client_message_id: params.clientMessageId };
}

async function flushIncidentChat(actorId = incidentChatActorId): Promise<void> {
  const store = getIncidentChatStore();
  if (!actorId) return;
  if (incidentChatFlushes.has(actorId)) return incidentChatFlushes.get(actorId)!;
  const pending = store.flush(actorId, sendQueuedIncidentMessage).finally(() => incidentChatFlushes.delete(actorId));
  incidentChatFlushes.set(actorId, pending);
  return pending;
}

const syncManager = new SyncManager(supabaseUrl, supabaseKey, () => flushIncidentChat());

let mainWindow: BrowserWindow | null = null;
let localRoleSwitcher: ReturnType<typeof registerLocalRoleSwitcher> | null = null;
let debugModeEnabled = false;

// Simple cache to reduce API calls
interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

const cache: Map<string, CacheEntry<any>> = new Map();
const CACHE_TTL = 30000; // 30 seconds

function getCached<T>(key: string): T | null {
  const entry = cache.get(key);
  if (entry && Date.now() - entry.timestamp < CACHE_TTL) {
    console.log(`[Admin] Cache hit for ${key}`);
    return entry.data;
  }
  return null;
}

function setCache<T>(key: string, data: T): void {
  cache.set(key, { data, timestamp: Date.now() });
}

function clearCache(key: string): void {
  cache.delete(key);
}

function clearAllCaches(): void {
  cache.clear();
}

function createWindow() {
  // Set Content Security Policy
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          process.env.NODE_ENV === 'development'
            ? "default-src 'self' 'unsafe-inline' 'unsafe-eval'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://maps.googleapis.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https: blob:; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://maps.googleapis.com https://nominatim.openstreetmap.org https://api.open-meteo.com https://exp.host https://router.project-osrm.org https://*.example.com https://call.example.com https://ireport-call-test.onrender.com https://*.onrender.com wss://*.livekit.cloud https://*.livekit.cloud ws://localhost:* http://75.119.142.12:* http://127.0.0.1:* http://localhost:*; frame-src 'self' https://www.openstreetmap.org https://maps.google.com; media-src 'self' https://*.supabase.co blob: mediastream:;"
            : "default-src 'self'; script-src 'self' https://maps.googleapis.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https: blob:; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://maps.googleapis.com https://nominatim.openstreetmap.org https://api.open-meteo.com https://exp.host https://router.project-osrm.org https://*.example.com https://call.example.com https://ireport-call-test.onrender.com https://*.onrender.com wss://*.livekit.cloud https://*.livekit.cloud http://75.119.142.12:* http://127.0.0.1:* http://localhost:*; frame-src 'self' https://www.openstreetmap.org https://maps.google.com; media-src 'self' https://*.supabase.co blob: mediastream:;"
        ]
      }
    });
  });

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1200,
    minHeight: 700,
    autoHideMenuBar: true,  // Hide menu bar (Alt to show)
    frame: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,       // Isolate renderer from Node.js
      nodeIntegration: false,       // Disable Node.js in renderer
      sandbox: true,                // Enable sandbox for extra security
      webSecurity: true,            // Enable web security (CORS, etc.)
      allowRunningInsecureContent: false,  // Block mixed content
    },
    show: false,
  });

  // Remove menu bar completely on Windows
  mainWindow.setMenuBarVisibility(false);
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (localRoleSwitcher && isRoleSwitcherShortcut(input)) {
      event.preventDefault(); localRoleSwitcher.toggle();
    }
  });

  // Load the app
  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://127.0.0.1:5174');
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'));

    // In production, disable DevTools by default
    // Block keyboard shortcuts for DevTools
    mainWindow.webContents.on('before-input-event', (event, input) => {
      // Block F12, Ctrl+Shift+I, Ctrl+Shift+J, Ctrl+U (view source)
      if (!debugModeEnabled) {
        if (input.key === 'F12' ||
          (input.control && input.shift && (input.key === 'I' || input.key === 'i' || input.key === 'J' || input.key === 'j')) ||
          (input.control && (input.key === 'U' || input.key === 'u'))) {
          event.preventDefault();
        }
      }
    });

    // Disable right-click context menu in production (unless debug mode)
    mainWindow.webContents.on('context-menu', (event) => {
      if (!debugModeEnabled) {
        event.preventDefault();
      }
    });
  }

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show();
    mainWindow?.focus(); // Ensure window gets focus
  });

  mainWindow.on('closed', () => {
    localRoleSwitcher?.close();
    mainWindow = null;
    pushService.setMainWindow(null);
  });

  // Wire push service to this window so it can send IPC events
  pushService.setMainWindow(mainWindow);

  // Always focus window when it's shown (e.g., after logout)
  mainWindow.on('show', () => {
    mainWindow?.focus();
  });
}

app.whenReady().then(async () => {
  await initDatabase();

  try {
    await refreshAIWorkerConfig();
  } catch (error) {
    console.error('[Admin][AI] Failed to load worker config at startup; using environment/default config:', error);
  }
  subscribeToAIWorkerConfig();

  createWindow();
  if (roleSwitcherEnabled()) {
    localRoleSwitcher = registerLocalRoleSwitcher({
      mainWindow: () => mainWindow, client: supabase,
      adminClient: createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false, autoRefreshToken: false } }),
      url: supabaseUrl, key: supabaseKey,
      resetScope: (role) => { void resetLoginScope(); pinAdminActive = role === 'Admin'; },
      logLogin: (details, userId, email) => logSecurityAction('login', details, userId, email, 'auth', userId),
      adminProfile: resolvePinAdminProfileId,
    });
    if (process.env.IREPORT_LOCAL_ROLE_SWITCHER === '1') {
      mainWindow?.webContents.once('did-finish-load', () => localRoleSwitcher?.open());
    }
  }

  await syncManager.start();
  console.log('[Admin] Offline sync manager started');

  // Start the push notification service
  pushService.start();
  console.log('[Admin] Push notification service started');

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  // Stop the push notification service
  pushService.stop();
  syncManager.stop().catch((error) => console.error('[Admin] Failed to stop sync manager:', error));

  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// IPC Handlers - Debug Mode
ipcMain.handle('app:setDebugMode', async (_event, enabled: boolean) => {
  debugModeEnabled = enabled;

  if (mainWindow) {
    if (enabled) {
      // Open DevTools when debug mode is enabled
      mainWindow.webContents.openDevTools();
    } else {
      // Close DevTools when debug mode is disabled
      mainWindow.webContents.closeDevTools();
    }
  }

  return { success: true, debugMode: enabled };
});

ipcMain.handle('app:getDebugMode', async () => {
  return { debugMode: debugModeEnabled };
});

ipcMain.handle('localRoles:available', () => Boolean(localRoleSwitcher));

// Force window focus (for login after logout)
ipcMain.handle('app:focusWindow', async () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.focus();
    mainWindow.moveTop();
    return { success: true };
  }
  return { success: false };
});

ipcMain.handle('app:confirm', async (_event, params: { message: string; detail?: string; title?: string }) => {
  const options = {
    type: 'question' as const,
    buttons: ['Cancel', 'Confirm'],
    defaultId: 1,
    cancelId: 0,
    title: params.title || 'Confirm',
    message: params.message,
    detail: params.detail,
    normalizeAccessKeys: true,
  };

  const result = mainWindow
    ? await dialog.showMessageBox(mainWindow, options)
    : await dialog.showMessageBox(options);

  return { confirmed: result.response === 1 };
});

// IPC Handlers - using Supabase directly
// Municipality detection now uses GeoJSON polygons via geoUtils.ts for accurate boundary detection

async function getIntakeScopeIncidentIds(agencyId?: number | null, stationId?: number): Promise<string[]> {
  if (!agencyId && !stationId) return [];
  let stationsQuery = supabase.from('agency_stations').select('id');
  if (agencyId) stationsQuery = stationsQuery.eq('agency_id', agencyId);
  if (stationId) stationsQuery = stationsQuery.eq('id', stationId);
  const { data: stationRows, error: stationError } = await stationsQuery;
  if (stationError) throw stationError;
  const ids = (stationRows || []).map(row => row.id);
  if (!ids.length) return [];
  const { data, error } = await supabase.from('incident_intake_routes').select('incident_id')
    .or(`owner_station_id.in.(${ids.join(',')}),target_station_id.in.(${ids.join(',')})`);
  if (error) throw error;
  const { data: defaultIntake, error: intakeError } = await supabase.rpc('list_mdrrmo_default_intake', { p_station_ids: ids });
  if (intakeError) throw intakeError;
  return [...new Set([...(data || []), ...(defaultIntake || [])].map(row => row.incident_id))];
}

ipcMain.handle('db:getIncidents', async (_event, filters: {
  agency?: string;
  status?: string;
  statuses?: string[];
  workQueue?: import('../shared/incidentAssignment').IncidentWorkQueue;
  multiAgency?: boolean;
  municipality?: string;
  barangay?: string;
  incident_type?: string;
  limit?: number;
  stationId?: number;
  page?: number;
  pageSize?: number;
  search?: string;
  sortBy?: string;
  sortDirection?: 'asc' | 'desc';
  from?: string;
  to?: string;
} = {}) => {
  const pageSize = filters.pageSize || 20;
  const page = filters.page || 1;
  const offset = (page - 1) * pageSize;

  // Build query with count - include lat/lng for coordinate-based filtering.
  // Accepted reports are visible to operators even while AI triage is pending.
  let query = supabase.from('incidents').select('*', { count: 'exact' });

  const sanitize = (value?: string) => value?.trim().replace(/,/g, ' ') || '';

  // Variables to track multi-agency incidents for later use
  let multiAgencyIncidentIds: string[] = [];
  let multiAgencyCountMap: Record<string, number> = {};

  let agencyId: number | null = null;
  const agencyFilter = filters.agency?.toLowerCase() === 'pdrrmo' ? 'mdrrmo' : filters.agency?.toLowerCase();
  if (agencyFilter) {
    const { data: agencyData, error } = await supabase.from('agencies')
      .select('id').ilike('short_name', agencyFilter).maybeSingle();
    if (error) throw error;
    agencyId = agencyData?.id ?? null;
    if (agencyId) {
      const { data, error: legacyError } = await supabase.from('incident_agencies')
        .select('incident_id').eq('agency_id', agencyId).not('acknowledged_at', 'is', null);
      if (legacyError) throw legacyError;
      multiAgencyIncidentIds = data?.map(row => row.incident_id) || [];
    }
  }

  const participatingIds: string[] = [];
  if (agencyId || filters.stationId) {
    let assignmentsQuery = supabase.from('incident_station_assignments').select('incident_id').neq('status', 'released');
    let incomingQuery = supabase.from('backup_requests').select('incident_id').in('status', ['pending', 'acknowledged']);
    if (agencyId) {
      assignmentsQuery = assignmentsQuery.eq('agency_id', agencyId);
      incomingQuery = incomingQuery.eq('target_agency_id', agencyId);
    }
    if (filters.stationId) {
      assignmentsQuery = assignmentsQuery.eq('station_id', filters.stationId);
      incomingQuery = incomingQuery.eq('target_station_id', filters.stationId);
    }
    const [assignments, incoming] = await Promise.all([assignmentsQuery, incomingQuery]);
    if (assignments.error) throw assignments.error;
    if (incoming.error) throw incoming.error;
    participatingIds.push(...(assignments.data || []).map(row => row.incident_id),
      ...(incoming.data || []).map(row => row.incident_id));
  }
  participatingIds.push(...await getIntakeScopeIncidentIds(agencyId, filters.stationId));
  const scopeFilter = buildIncidentScopeFilter({
    agency: agencyFilter, stationId: filters.stationId,
    agencyIncidentIds: [...multiAgencyIncidentIds, ...participatingIds],
    stationIncidentIds: participatingIds,
  });
  const queueFilter = filters.workQueue ? incidentWorkQueueFilter(filters.workQueue) : null;
  const combinedFilters = [scopeFilter, queueFilter].filter(Boolean);
  if (combinedFilters.length) query = query.or(combinedFilters.length > 1 ? `and(${combinedFilters.join(',')})` : combinedFilters[0]!);
  if (filters.status === 'in_progress') {
    query = query.in('status', ['in_progress', 'responding']);
  } else if (filters.status === 'received') {
    query = query.in('status', ['received', 'ai_routing']);
  } else if (filters.status === 'resolved') {
    query = query.in('status', ['resolved', 'closed']);
  } else if (filters.status === 'rejected') {
    query = query.in('status', ['rejected', 'cancelled']);
  } else if (filters.status) {
    query = query.eq('status', filters.status);
  }
  if (filters.statuses?.length && !filters.workQueue) {
    query = query.in('status', filters.statuses);
  }
  // Filter before pagination so section totals and pages share the same scope.
  if (filters.multiAgency) {
    const incidentIds = new Set<string>();
    for (let start = 0; ; start += 1000) {
      const { data, error } = await supabase.from('incident_agencies')
        .select('incident_id').not('acknowledged_at', 'is', null)
        .order('id').range(start, start + 999);
      if (error) throw error;
      (data || []).forEach(row => incidentIds.add(row.incident_id));
      if (!data || data.length < 1000) break;
    }
    if (!incidentIds.size) {
      return filters.limit ? [] : { data: [], total: 0, page, pageSize, totalPages: 0 };
    }
    query = query.in('id', [...incidentIds]);
  }
  if (filters.from) {
    query = query.gte('created_at', filters.from);
  }
  if (filters.to) {
    query = query.lte('created_at', filters.to);
  }

  // For municipality/barangay filtering, we need to handle both address-based and coordinate-based
  // First, apply address-based filter if barangay is specified
  if (filters.barangay) {
    const barangay = sanitize(filters.barangay);
    query = query.ilike('location_address', `%${barangay}%`);
  }

  // Full-text search using search_vector column
  if (filters.search) {
    const searchTerm = sanitize(filters.search);
    console.log('[Admin] Full-text searching incidents for:', searchTerm);

    // Check if search starts with # (short code search)
    const incidentReferencePattern = /^INC-\d{4}-\d{5,}$/i;
    const shortCodePattern = /^#?([0-9a-fA-F]{2,8})$/;
    const shortCodeMatch = searchTerm.match(shortCodePattern);
    const referenceNumber = /^\d+$/.test(searchTerm) ? Number(searchTerm) : 0;

    if (incidentReferencePattern.test(searchTerm)) {
      query = query.eq('incident_reference', searchTerm.toUpperCase());
    } else if (referenceNumber > 0 && referenceNumber <= 2_147_483_647) {
      // The visible reference is zero-padded. Match its number while retaining legacy short-code matches.
      query = shortCodeMatch
        ? query.or(`reference_number.eq.${referenceNumber},short_code.ilike.${shortCodeMatch[1]}*`)
        : query.eq('reference_number', referenceNumber);
    } else if (shortCodeMatch) {
      // Short code search (e.g., #1f, #1f2a, 1f, 1f2a)
      const code = shortCodeMatch[1].toLowerCase();
      console.log('[Admin] Short code search:', code);

      // Search by short_code column (hex approach) with prefix matching
      // This allows typing "75" to find "75ec"
      query = query.ilike('short_code', `${code}%`);
    } else {
      // Check if it's a UUID pattern (full or partial)
      const fullUuidPattern = /^[0-9a-fA-F-]{36}$/;
      const partialUuidPattern = /^[0-9a-fA-F-]{8,}$/;

      if (fullUuidPattern.test(searchTerm)) {
        // Exact UUID match - use direct ID filter
        console.log('[Admin] Exact UUID search:', searchTerm);
        query = query.eq('id', searchTerm);
      } else if (partialUuidPattern.test(searchTerm)) {
        // Partial UUID - use ILIKE on id field
        console.log('[Admin] Partial UUID search:', searchTerm);
        query = query.ilike('id', `${searchTerm}%`);
      } else {
        // Full-text search using search_vector
        // Use websearch_to_tsquery for natural language queries
        // This supports: phrases ("fire incident"), AND (fire daet), OR (fire | water)
        console.log('[Admin] Full-text search:', searchTerm);

        try {
          // Use textSearch method with websearch type for natural language
          query = query.textSearch('search_vector', searchTerm, {
            type: 'websearch',
            config: 'english'
          });
        } catch (error) {
          // Fallback to ILIKE if full-text search fails
          console.warn('[Admin] Full-text search failed, falling back to ILIKE:', error);
          query = query.or(`description.ilike.*${searchTerm}*,reporter_name.ilike.*${searchTerm}*,location_address.ilike.*${searchTerm}*`);
        }
      }
    }
  }

  const allowedSorts = new Set(['created_at', 'status', 'agency_type', 'reporter_name', 'location_address', 'casualties_count']);
  const sortBy = allowedSorts.has(filters.sortBy || '') ? filters.sortBy! : 'created_at';
  query = query.order(sortBy, { ascending: filters.sortDirection === 'asc' });

  // Apply pagination or limit
  if (filters.limit) {
    // Legacy support for limit-only queries (used by Reports)
    query = query.limit(filters.limit);
    const { data, error } = await query;
    if (error) {
      console.error('[Admin] getIncidents error', error);
      throw new Error(error.message || 'Failed to get incidents');
    }

    // For municipality filtering with coordinates, filter in memory using GeoJSON polygons
    let filteredData = data || [];
    if (filters.municipality && !filters.barangay) {
      const municipality = filters.municipality;
      filteredData = filteredData.filter((incident: any) => {
        // Check if address contains municipality name
        if (incident.location_address?.toLowerCase().includes(municipality.toLowerCase())) {
          return true;
        }
        // Check if coordinates fall within municipality polygon using GeoJSON
        if (incident.latitude && incident.longitude) {
          const lat = parseFloat(incident.latitude);
          const lng = parseFloat(incident.longitude);
          if (isInMunicipality(lat, lng, municipality)) {
            return true;
          }
        }
        return false;
      });
    }

    // Enrich with multi-agency information
    const enrichedData = await enrichIncidentsWithMultiAgency(filteredData);
    return enrichedData;
  } else {
    // Paginated query - need to handle municipality filtering differently
    // If municipality filter is active, we need to fetch more and filter in memory
    if (filters.municipality && !filters.barangay) {
      // Municipality polygons are evaluated locally; fetch every matching page
      // before counting, rather than truncating section totals at 1,000 reports.
      const data: any[] = [];
      for (let start = 0; ; start += 1000) {
        const result = await query.range(start, start + 999);
        if (result.error) throw new Error(result.error.message || 'Failed to get incidents');
        data.push(...(result.data || []));
        if (!result.data || result.data.length < 1000) break;
      }

      // Filter by municipality (address or coordinates) using GeoJSON polygons
      const municipality = filters.municipality;
      const filteredData = (data || []).filter((incident: any) => {
        // Check if address contains municipality name
        if (incident.location_address?.toLowerCase().includes(municipality.toLowerCase())) {
          return true;
        }
        // Check if coordinates fall within municipality polygon using GeoJSON
        if (incident.latitude && incident.longitude) {
          const lat = parseFloat(incident.latitude);
          const lng = parseFloat(incident.longitude);
          if (isInMunicipality(lat, lng, municipality)) {
            return true;
          }
        }
        return false;
      });

      // Apply pagination in memory
      const total = filteredData.length;
      const paginatedData = filteredData.slice(offset, offset + pageSize);

      // Enrich with multi-agency information
      const enrichedData = await enrichIncidentsWithMultiAgency(paginatedData);

      return {
        data: enrichedData,
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize)
      };
    }

    // Standard paginated query without municipality filter
    query = query.range(offset, offset + pageSize - 1);
    const { data, error, count } = await query;
    if (error) {
      console.error('[Admin] getIncidents error', error);
      throw new Error(error.message || 'Failed to get incidents');
    }

    // Enrich incidents with multi-agency information
    const enrichedData = await enrichIncidentsWithMultiAgency(data || []);

    return {
      data: enrichedData,
      total: count || 0,
      page,
      pageSize,
      totalPages: Math.ceil((count || 0) / pageSize)
    };
  }
});

// Helper function to enrich incidents with multi-agency info
async function enrichIncidentsWithMultiAgency(incidents: any[]): Promise<any[]> {
  if (incidents.length === 0) return incidents;

  const incidentIds = incidents.map(i => i.id);

  const [agencyCountResult, recommendationResult, triageResult, intakeResult] = await Promise.all([
    supabase
      .from('incident_agencies')
      .select('incident_id')
      .in('incident_id', incidentIds)
      .not('acknowledged_at', 'is', null),
    supabase
      .from('dispatch_recommendations')
      .select('incident_id, primary_agency_id, dispatch_priority, state, recommendation_version')
      .in('incident_id', incidentIds)
      .in('state', ['ready', 'revised', 'needs_review'])
      .order('recommendation_version', { ascending: false }),
    supabase
      .from('incident_triage_assessments')
      .select('incident_id, severity, urgency, evidence_confidence, dispatch_priority, agent_k_suggested_agency:evidence->agent_k_assessment->>recommended_agency')
      .in('incident_id', incidentIds)
      .eq('is_current', true),
    supabase
      .from('incident_intake_routes')
      .select(`
        incident_id, state, owner_station_id, target_station_id,
        routing_source:basis->>source, routing_mode:basis->>routing_mode,
        owner_station:agency_stations!owner_station_id(name, agency:agencies(short_name)),
        target_station:agency_stations!target_station_id(name, agency:agencies(short_name))
      `)
      .in('incident_id', incidentIds),
  ]);

  const agencyCounts = agencyCountResult.data;
  const recommendations = recommendationResult.error ? [] : recommendationResult.data || [];
  const triageAssessments = triageResult.error ? [] : triageResult.data || [];

  if (recommendationResult.error) {
    console.warn('[Admin] Dispatch recommendation enrichment unavailable:', recommendationResult.error.message);
  }
  if (triageResult.error) {
    console.warn('[Admin] Triage enrichment unavailable:', triageResult.error.message);
  }

  // Count agencies per incident
  const countMap: Record<string, number> = {};
  agencyCounts?.forEach(ia => {
    countMap[ia.incident_id] = (countMap[ia.incident_id] || 0) + 1;
  });

  const latestRecommendationMap = new Map<string, any>();
  recommendations.forEach(recommendation => {
    if (!latestRecommendationMap.has(recommendation.incident_id)) {
      latestRecommendationMap.set(recommendation.incident_id, recommendation);
    }
  });

  const recommendedAgencyIds = [...new Set(
    recommendations.map(recommendation => recommendation.primary_agency_id).filter(Boolean)
  )];
  const recommendedAgencyMap = new Map<number, string>();
  if (recommendedAgencyIds.length > 0) {
    const { data: recommendedAgencies, error: recommendedAgencyError } = await supabase
      .from('agencies')
      .select('id, short_name')
      .in('id', recommendedAgencyIds);
    if (recommendedAgencyError) {
      console.warn('[Admin] Recommended agency labels unavailable:', recommendedAgencyError.message);
    } else {
      recommendedAgencies?.forEach(agency => recommendedAgencyMap.set(agency.id, agency.short_name));
    }
  }

  const triageMap = new Map(triageAssessments.map(assessment => [assessment.incident_id, assessment]));
  const intakeMap = new Map((intakeResult.data || []).map(row => [row.incident_id, row]));

  // Enrich incidents
  return incidents.map(incident => {
    const recommendation = latestRecommendationMap.get(incident.id);
    const triage = triageMap.get(incident.id);
    const plannedAgency = recommendedAgencyMap.get(recommendation?.primary_agency_id);
    return {
      ...incident,
      is_multi_agency: (countMap[incident.id] || 0) > 0,
      agencies_count: (countMap[incident.id] || 0) + 1,
      recommended_agency_type: plannedAgency || triage?.agent_k_suggested_agency || null,
      intake: intakeMap.get(incident.id) || null,
      triage_severity: triage?.severity ?? null,
      triage_urgency: triage?.urgency ?? null,
      triage_evidence_confidence: triage?.evidence_confidence ?? null,
      dispatch_priority: recommendation?.dispatch_priority ?? triage?.dispatch_priority ?? null,
    };
  });
}

ipcMain.handle('db:getIncident', async (_event, id: string) => {
  try {
    // Fetch incident first
    const { data: incident, error: incidentError } = await supabase
      .from('incidents')
      .select('*')
      .eq('id', id)
      .single();

    if (incidentError) {
      console.error('[Admin] Failed to get incident:', incidentError);
      throw new Error(incidentError.message || 'Failed to get incident');
    }

    // If reporter_id exists, fetch reporter profile separately
    let reporter = null;
    if (incident?.reporter_id) {
      const { data: profileData } = await supabase
        .from('profiles')
        .select('email, phone_number')
        .eq('id', incident.reporter_id)
        .single();
      reporter = profileData;
    }

    return { ...incident, reporter };
  } catch (error: any) {
    console.error('[Admin] Error in getIncident:', error);
    throw new Error(error.message || 'Failed to get incident');
  }
});

async function resolveIntakeActor(requestedActor?: string) {
  const actor = await resolveDispatchAuditProfileId(requestedActor);
  const { data } = await supabase.auth.getSession();
  if (data.session && data.session.user.id !== actor) throw new Error('Use the current signed-in dispatcher account.');
  return actor;
}
ipcMain.handle('incidents:getArrivalEta', async (_event, incidentId: string) => {
  const { data, error } = await supabase.rpc('get_incident_arrival_eta', { p_incident_id: incidentId });
  if (error) throw new Error(error.message);
  return data;
});

ipcMain.handle('incidents:getIntake', async (_event, params: { incidentId: string; actorId: string }) => {
  const actor = await resolveIntakeActor(params.actorId);
  const { data, error } = await supabase.rpc('get_incident_intake', { p_incident_id: params.incidentId, p_actor_id: actor });
  if (error) throw new Error(error.message);
  return data;
});
ipcMain.handle('dispatch:getReviewSettings', async (_event, actorId: string) => {
  const actor = await resolveIntakeActor(actorId);
  const { data, error } = await supabase.rpc('get_dispatch_review_settings', { p_actor_id: actor });
  if (error) throw new Error(error.message);
  return data;
});
ipcMain.handle('dispatch:saveReviewSettings', async (_event, params: { actorId: string; general_station_id: number | null; acknowledgment_minutes: number }) => {
  const actor = await resolveIntakeActor(params.actorId);
  const { data, error } = await supabase.rpc('save_dispatch_review_settings', {
    p_actor_id: actor, p_general_station_id: params.general_station_id, p_acknowledgment_minutes: params.acknowledgment_minutes,
  });
  if (error) throw new Error(error.message);
  return data;
});
ipcMain.handle('dispatch:getReviewQueue', async (_event, actorId: string) => {
  const actor = await resolveIntakeActor(actorId);
  const { data, error } = await supabase.rpc('get_dispatch_review_queue', { p_actor_id: actor });
  if (error) throw new Error(error.message);
  return data;
});
ipcMain.handle('priority:get', async (_event, params: { incidentId: string; actorId: string }) => {
  const actor = await resolveIntakeActor(params.actorId);
  const { data, error } = await supabase.rpc('get_incident_priority', { p_incident_id: params.incidentId, p_actor_id: actor });
  if (error) throw new Error(error.message);
  return data;
});
ipcMain.handle('priority:set', async (_event, params: import('../shared/incidentIntake').PriorityDecisionInput) => {
  const actor = await resolveIntakeActor(params.actorId);
  const { data, error } = await supabase.rpc('set_incident_priority', {
    p_incident_id: params.incidentId, p_actor_id: actor, p_expected_revision: params.expectedRevision,
    p_priority: params.priority, p_reason: params.reason.trim(),
  });
  if (error) throw new Error(error.message);
  mainWindow?.webContents.send('incident-updated', { id: params.incidentId });
  return data;
});

ipcMain.handle('chief:getSupervision', async (_event, actorId: string) => {
  const actor = await resolveIntakeActor(actorId);
  const { data, error } = await supabase.rpc('get_chief_supervision_dashboard', { p_actor_id: actor });
  if (error) throw new Error(error.message);
  return data;
});
ipcMain.handle('chief:manageReview', async (_event, params: import('../shared/incidentIntake').ChiefReviewAction) => {
  const actor = await resolveIntakeActor(params.actorId);
  const { data, error } = await supabase.rpc('manage_chief_incident_review', {
    p_incident_id: params.incidentId, p_actor_id: actor, p_expected_revision: params.expectedRevision,
    p_action: params.action, p_notes: params.notes?.trim() || null,
  });
  if (error) throw new Error(error.message);
  if (!data?.success) throw new Error('Chief review was not confirmed.');
  clearCache('stats');
  mainWindow?.webContents.send('incident-updated', { id: params.incidentId });
  return data;
});

ipcMain.handle('incidents:manageIntake', async (_event, params: import('../shared/incidentIntake').IntakeAction) => {
  const actor = await resolveIntakeActor(params.actorId);
  const { data, error } = await supabase.rpc('manage_incident_intake', {
    p_incident_id: params.incidentId, p_action: params.action, p_expected_revision: params.expectedRevision,
    p_actor_id: actor, p_target_station_id: params.targetStationId ?? null, p_notes: params.notes || null,
  });
  if (error) throw new Error(error.message);
  if (!data?.success) throw new Error('Desk routing was not confirmed.');
  clearCache('stats');
  mainWindow?.webContents.send('incident-updated', { id: params.incidentId });
  return data;
});

// Session identity is owned by the main process; the database verifies it on delivery.
let teamStore: TeamChatStore | null = null;
const teamFlushes = new Map<string,Promise<void>>();
const getTeamStore = () => teamStore ||= new TeamChatStore(getDatabase());
async function teamChatClient(actor?:string) {
 const client=pinAdminActive ? (pinAdminSession || await getAuthorizedReportClient()) : supabase;
 const {data}=await client.auth.getSession();
 if(!data.session?.user.id || (actor && actor!==data.session.user.id)) throw new Error('Sign in to use team chat.');
 return client;
}
async function teamChatActor() {
 const client=await teamChatClient();
 const {data}=await client.auth.getSession();
 return data.session!.user.id;
}
async function fetchTeamMessages(incidentId:string,actor:string){
 const client=await teamChatClient(actor);
 const {data,error}=await client.rpc('get_incident_team_messages',{p_incident_id:incidentId,p_actor_id:actor});
 if(error)throw new Error(error.message);return data||[];
}
async function flushTeamChat(actor:string){
 if(teamFlushes.has(actor))return teamFlushes.get(actor)!;
 const promise=getTeamStore().flush(actor,async r=>{
  const client=await teamChatClient(actor);
  const {error}=await client.rpc('send_incident_team_message',{p_incident_id:r.incidentId,p_actor_id:actor,p_client_message_id:r.clientMessageId,p_body:r.body});
  if(error)throw new Error(error.message);return fetchTeamMessages(r.incidentId,actor);
 }).finally(()=>teamFlushes.delete(actor));
 teamFlushes.set(actor,promise);return promise;
}
setInterval(()=>{if(teamStore)void teamChatActor().then(flushTeamChat).catch(()=>{});},30000);
ipcMain.handle('teamChat:list',async(_event,incidentId:string)=>{
 const actor=await teamChatActor(),store=getTeamStore();await flushTeamChat(actor);
 try{store.cache(actor,incidentId,await fetchTeamMessages(incidentId,actor))}catch(e){if(!teamChatNetworkError(e)){store.discard(actor,incidentId);throw e;}}
 return store.list(actor,incidentId);
});
ipcMain.handle('teamChat:send',async(_event,params:{incidentId:string;clientMessageId:string;body:string})=>{
 const actor=await teamChatActor(),store=getTeamStore();const request={...params,actorId:actor};
 store.queue(request);await flushTeamChat(actor);const failure=store.failure(request);if(failure)throw new Error(failure);
 return params.clientMessageId;
});

ipcMain.handle('incidents:getMessages', async (_event, params: IncidentChatRequest) => {
  if (!params?.incidentId || !params.actorId) throw new Error('Sign in and select an incident.');
  incidentChatActorId = params.actorId;
  const store = getIncidentChatStore();
  await flushIncidentChat(params.actorId);
  try {
    const actorId = await resolveDispatchAuditProfileId(params.actorId);
    const { data, error } = await supabase.rpc('get_incident_messages', {
      p_incident_id: params.incidentId, p_actor_id: actorId,
    });
    if (error) throw new Error(error.message);
    store.cache(params, data || []);
  } catch (error) {
    if (!/fetch|network|offline|timeout|timed out|ECONN|ENOTFOUND|socket|503|504/i.test(error instanceof Error ? error.message : String(error))) {
      store.discardCache(params);
      throw error;
    }
  }
  return store.list(params);
});

ipcMain.handle('incidents:sendMessage', async (_event, params: SendIncidentChatRequest) => {
  if (!params?.incidentId || !params.actorId || !params.clientMessageId) throw new Error('Sign in and select an incident.');
  incidentChatActorId = params.actorId;
  const store = getIncidentChatStore();
  const queued = store.queue(params);
  await flushIncidentChat(params.actorId);
  const failure = store.failure(params);
  if (failure) throw new Error(failure);
  return store.list(params).find(item => item.client_message_id === params.clientMessageId) || queued;
});

ipcMain.handle('incidents:requestResidentClarification', async (_event, params: {
  incidentId: string;
  question: string;
  requestedById?: string;
}) => {
  const incidentId = String(params?.incidentId || '').trim();
  const question = String(params?.question || '').trim();
  if (!incidentId || !question) throw new Error('A resident question is required.');
  if (question.length > 1000) throw new Error('The resident question is too long.');

  const { data: incident, error: incidentError } = await supabase
    .from('incidents')
    .select('id, reporter_id')
    .eq('id', incidentId)
    .single();
  if (incidentError || !incident) throw incidentError || new Error('Incident not found.');
  if (!incident.reporter_id) throw new Error('This report has no signed-in resident to contact.');

  const now = new Date().toISOString();
  const authorId = await resolveValidProfileId(params.requestedById);
  const { data: update, error: updateError } = await supabase
    .from('incident_updates')
    .insert({
      incident_id: incidentId,
      author_id: authorId,
      update_text: question,
      // `system` is part of the existing shared-table constraint. The
      // dispatcher source distinguishes this from automatic system events.
      update_type: 'system',
      source: 'dispatcher',
      visible_to_reporter: true,
      created_at: now,
    })
    .select('id, incident_id, update_text, update_type, source, created_at')
    .single();
  if (updateError) throw updateError;

  const { error: notificationError } = await supabase
    .from('notifications')
    .insert({
      recipient_id: incident.reporter_id,
      incident_id: incidentId,
      title: 'Dispatcher needs more information',
      body: question,
      is_read: false,
      event_key: `incident:${incidentId}:clarification:${update.id || randomUUID()}`,
      created_at: now,
    });
  if (notificationError) {
    console.error('[Admin] Failed to notify resident about clarification:', notificationError);
    throw notificationError;
  }

  return { success: true, update };
});

ipcMain.handle('incidents:getResidentConversation', async (_event, incidentId: string) => {
  const { data, error } = await supabase
    .from('incident_updates')
    .select('id, incident_id, update_text, update_type, source, created_at')
    .eq('incident_id', incidentId)
    .eq('visible_to_reporter', true)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return data || [];
});

ipcMain.handle('db:getIncidentAIReport', async (_event, incidentId: string) => {
  try {
    const { data: aiReport, error } = await supabase
      .from('incident_ai_reports')
      .select('*')
      .eq('incident_id', incidentId)
      .single();

    if (error) {
      if (error.code === 'PGRST116') return null; // Zero rows = no AI report yet
      console.error('[Admin] Failed to get AI Report:', error);
      return null;
    }
    return aiReport;
  } catch (error: any) {
    console.error('[Admin] Error in getIncidentAIReport:', error);
    return null;
  }
});
ipcMain.handle('db:getIncidentTriageAssessment', async (_event, incidentId: string) => {
  try {
    const { data, error } = await supabase
      .from('incident_triage_assessments')
      .select('*')
      .eq('incident_id', incidentId)
      .eq('is_current', true)
      .maybeSingle();

    if (error) {
      console.error('[Admin] Failed to get structured triage assessment:', error);
      return null;
    }
    return data;
  } catch (error: any) {
    console.error('[Admin] Error in getIncidentTriageAssessment:', error);
    return null;
  }
});

ipcMain.handle('db:getDispatchRecommendation', async (_event, incidentId: string) => {
  try {
    const { data: currentTriage } = await supabase
      .from('incident_triage_assessments')
      .select('id')
      .eq('incident_id', incidentId)
      .eq('is_current', true)
      .maybeSingle();
    let query = supabase
      .from('dispatch_recommendations')
      .select('*, dispatch_candidates(*, dispatch_candidate_resources(*), dispatch_candidate_officers(*)), dispatch_recommendation_agencies(*)')
      .eq('incident_id', incidentId)
      .in('state', ['ready', 'revised', 'needs_review'])
      .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
    if (currentTriage?.id) query = query.eq('triage_assessment_id', currentTriage.id);
    const { data, error } = await query.order('recommendation_version', { ascending: false }).limit(1).maybeSingle();

    if (error) {
      console.error('[Admin] Failed to get dispatch recommendation:', error);
      return null;
    }
    return data;
  } catch (error: any) {
    console.error('[Admin] Error in getDispatchRecommendation:', error);
    return null;
  }
});

// Persist the dispatcher-facing plan assembled from Agent K's assessment and
// the configured operational inventory. This remains advisory: the row is
// created in needs_review state and approval is still a separate RPC.
ipcMain.handle('db:persistDerivedDispatchRecommendation', async (_event, params: {
  incidentId: string;
  recommendedAgency?: string | null;
  recommendedStatus?: string | null;
  stationId?: number | null;
  stationName?: string | null;
  resourceIds?: number[];
  officerIds?: string[];
  requiredCapabilities?: string[];
  reasonCodes?: string[];
  confidence?: number | null;
  emergencyState?: string | null;
  dispatchPriority?: number | null;
  incidentType?: string | null;
  assessmentOverview?: string | null;
  assessmentReasoning?: unknown[];
  recommendedAdminActions?: string[];
}) => {
  const incidentId = String(params?.incidentId || '').trim();
  if (!incidentId) throw new Error('Incident ID is required');

  const { data: triage, error: triageError } = await supabase
    .from('incident_triage_assessments')
    .select('id,assessment_version')
    .eq('incident_id', incidentId)
    .eq('is_current', true)
    .maybeSingle();
  if (triageError) throw triageError;

  const existing = await supabase
    .from('dispatch_recommendations')
    .select('id,state,expires_at,recommendation_version,triage_assessment_id')
    .eq('incident_id', incidentId)
    .in('state', ['ready', 'revised', 'needs_review'])
    .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
    .order('recommendation_version', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existing.error) throw existing.error;
  if (existing.data?.id && String(existing.data.triage_assessment_id || '') === String(triage?.id || '')) {
    const loaded = await supabase
      .from('dispatch_recommendations')
      .select('*, dispatch_candidates(*, dispatch_candidate_resources(*), dispatch_candidate_officers(*)), dispatch_recommendation_agencies(*)')
      .eq('id', existing.data.id)
      .maybeSingle();
    if (loaded.error) throw loaded.error;
    return loaded.data || existing.data;
  }

  const agencyKey = String(params.recommendedAgency || '').trim().toLowerCase();
  const { data: agencies, error: agencyError } = await supabase
    .from('agencies')
    .select('id,short_name');
  if (agencyError) throw agencyError;
  const primaryAgencyId = (agencies || []).find((agency: any) =>
    String(agency.short_name || '').trim().toLowerCase() === agencyKey
  )?.id ?? null;

  const { data: latest, error: latestError } = await supabase
    .from('dispatch_recommendations')
    .select('recommendation_version')
    .eq('incident_id', incidentId)
    .order('recommendation_version', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latestError) throw latestError;
  const recommendationVersion = Number(latest?.recommendation_version || 0) + 1;
  const severity = Number(params.dispatchPriority || 0);
  const priority = Number.isFinite(severity) && severity > 0
    ? Math.max(1, Math.min(5, Math.round(severity)))
    : null;
  const requiredCapabilities = Array.isArray(params.requiredCapabilities)
    ? params.requiredCapabilities.map(String).map((value) => value.trim()).filter(Boolean)
    : [];
  const reasonCodes = Array.isArray(params.reasonCodes)
    ? params.reasonCodes.map(String).map((value) => value.trim()).filter(Boolean)
    : [];
  const normalizedEmergencyState = String(params.emergencyState || '').toLowerCase() === 'visible_emergency'
    ? 'confirmed_emergency'
    : String(params.emergencyState || '').toLowerCase() === 'normal_non_emergency'
      ? 'non_emergency'
      : String(params.emergencyState || '').toLowerCase() === 'possible_emergency'
        ? 'possible_emergency'
        : 'insufficient_information';
  const operationalSnapshot = {
    source: 'agent-k-v2-assessment',
    recommended_status: params.recommendedStatus || 'pending',
    recommended_agency: agencyKey || null,
    recommended_station_id: params.stationId ?? null,
    recommended_station_name: params.stationName || null,
    recommended_resource_ids: Array.isArray(params.resourceIds) ? params.resourceIds : [],
    recommended_officer_ids: Array.isArray(params.officerIds) ? params.officerIds : [],
    confidence: params.confidence ?? null,
    incident_type: params.incidentType || null,
    overview: params.assessmentOverview || null,
    reasoning: Array.isArray(params.assessmentReasoning) ? params.assessmentReasoning : [],
    recommended_admin_actions: Array.isArray(params.recommendedAdminActions) ? params.recommendedAdminActions : [],
  };

  const { data: recommendation, error: recommendationError } = await supabase
    .from('dispatch_recommendations')
    .insert({
      incident_id: incidentId,
      triage_assessment_id: triage?.id || null,
      recommendation_version: recommendationVersion,
      state: 'needs_review',
      planning_state: 'needs_review',
      dispatch_priority: priority,
      primary_agency_id: primaryAgencyId,
      required_capabilities: requiredCapabilities,
      reason_codes: reasonCodes,
      operational_snapshot: operationalSnapshot,
      emergency_state: normalizedEmergencyState,
      routing_state: agencyKey ? 'suggested' : 'held_for_review',
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    })
    .select('*')
    .single();
  if (recommendationError) throw recommendationError;

  if (primaryAgencyId) {
    await supabase.from('dispatch_recommendation_agencies').insert({
      recommendation_id: recommendation.id,
      agency_id: primaryAgencyId,
      role: 'primary',
      rank: 1,
      reason_codes: reasonCodes,
    });
  }

  const stationId = Number(params.stationId);
  const hasStation = Number.isFinite(stationId) && stationId > 0;
  if (hasStation || primaryAgencyId) {
    const { data: candidate, error: candidateError } = await supabase
      .from('dispatch_candidates')
      .insert({
        recommendation_id: recommendation.id,
        station_id: hasStation ? stationId : null,
        agency_id: primaryAgencyId,
        rank: 1,
        eligible: true,
        score: params.confidence ?? null,
        capability_coverage: { required: requiredCapabilities, source: 'agent-k-v2-assessment' },
        score_components: { confidence: params.confidence ?? null },
        rejection_reasons: [],
        data_as_of: new Date().toISOString(),
      })
      .select('id')
      .single();
    if (!candidateError && candidate?.id) {
      const resourceIds = (Array.isArray(params.resourceIds) ? params.resourceIds : [])
        .map(Number).filter((value) => Number.isFinite(value));
      if (resourceIds.length) {
        await supabase.from('dispatch_candidate_resources').insert(
          resourceIds.map((resourceId) => ({ candidate_id: candidate.id, resource_id: resourceId }))
        );
      }
      const officerIds = (Array.isArray(params.officerIds) ? params.officerIds : [])
        .map(String).filter(Boolean);
      if (officerIds.length) {
        await supabase.from('dispatch_candidate_officers').insert(
          officerIds.map((officerId) => ({ candidate_id: candidate.id, officer_id: officerId }))
        );
      }
    }
  }

  const loaded = await supabase
    .from('dispatch_recommendations')
    .select('*, dispatch_candidates(*, dispatch_candidate_resources(*), dispatch_candidate_officers(*)), dispatch_recommendation_agencies(*)')
    .eq('id', recommendation.id)
    .maybeSingle();
  if (loaded.error) throw loaded.error;
  return loaded.data || recommendation;
});

ipcMain.handle('db:recordDispatchReviewFeedback', async (_event, params: {
  incidentId: string;
  recommendationId?: string | null;
  reviewerId: string;
  verdict: 'accepted' | 'modified' | 'rejected' | 'not_applicable';
  actualIncidentType?: string;
  actualSeverity?: number | null;
  actualAgencyCodes?: string[];
  finalCapabilities?: string[];
  reasonCodes?: string[];
  notes?: string;
}) => {
  const reviewer = await resolveDispatchAuditProfileId(params.reviewerId);
  const { data, error } = await supabase.rpc('record_dispatch_review_feedback', {
    p_incident_id: params.incidentId,
    p_recommendation_id: params.recommendationId || null,
    p_reviewer_id: reviewer,
    p_verdict: params.verdict,
    p_actual_incident_type: params.actualIncidentType || null,
    p_actual_severity: params.actualSeverity ?? null,
    p_actual_agency_codes: params.actualAgencyCodes || [],
    p_final_capabilities: params.finalCapabilities || [],
    p_reason_codes: params.reasonCodes || [],
    p_notes: params.notes || null,
  });
  if (error) throw new Error(error.message || 'Failed to record dispatch feedback.');
  return data;
});

ipcMain.handle('db:getAIWeeklyMetrics', async () => {
  const { data, error } = await supabase.from('ai_dispatch_weekly_metrics').select('*').order('week_start', { ascending: false }).limit(12);
  if (error) {
    console.error('[Admin] Failed to load AI weekly metrics:', error);
    return [];
  }
  return data || [];
});

ipcMain.handle('db:approveDispatchRecommendation', async (_event, params: {
  recommendationId: string;
  incidentId: string;
  stationId: number;
  officerIds?: string[];
  resourceIds?: number[];
  approvedBy: string;
  overrideReason?: string;
}) => {
  const approvedBy = await resolveDispatchAuditProfileId(params.approvedBy);
  const { data, error } = await supabase.rpc('approve_dispatch_recommendation', {
    p_recommendation_id: params.recommendationId,
    p_incident_id: params.incidentId,
    p_station_id: params.stationId,
    p_officer_ids: params.officerIds || [],
    p_resource_ids: params.resourceIds || [],
    p_approved_by: approvedBy,
    p_override_reason: params.overrideReason || null,
  });
  if (error) {
    console.error('[Admin] Dispatch recommendation approval failed:', error);
    throw new Error(error.message || 'Dispatch approval failed');
  }
  clearCache('stats');
  clearCache('resources');
  return data;
});

async function resolveBfpEngineActor() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (!data.session && !pinAdminActive) throw new Error('Sign in before managing station response teams.');
  return resolveIntakeActor(data.session?.user.id);
}

ipcMain.handle('bfpEngines:list', async (_event, stationId: number) => {
  const actor = await resolveBfpEngineActor();
  const { data, error } = await supabase.rpc('get_bfp_engine_teams', { p_station_id: stationId, p_actor_id: actor });
  if (error) throw new Error(error.message);
  return data || [];
});

ipcMain.handle('bfpEngines:save', async (_event, input: SaveBfpEngineInput) => {
  const actor = await resolveBfpEngineActor();
  const { data, error } = await supabase.rpc('save_bfp_engine_team', {
    p_station_id: input.stationId, p_engine_number: input.number, p_vehicle_id: input.vehicleId,
    p_officer_ids: input.officerIds, p_lead_officer_id: input.leadOfficerId || null,
    p_expected_revision: input.expectedRevision, p_actor_id: actor,
  });
  if (error) throw new Error(error.message);
  const saved = Array.isArray(data) ? data[0] : data;
  if (!saved) throw new Error('The server did not confirm the engine team update.');
  return saved;
});

ipcMain.handle('bfpEngines:clear', async (_event, input: ClearBfpEngineInput) => {
  const actor = await resolveBfpEngineActor();
  const { error } = await supabase.rpc('clear_bfp_engine_team', {
    p_station_id: input.stationId,
    p_engine_number: input.number,
    p_expected_revision: input.expectedRevision,
    p_actor_id: actor,
  });
  if (error) throw new Error(error.message);
  return { success: true };
});

ipcMain.handle('pnpPatrolTeams:list', async (_event, stationId: number) => {
  const actor = await resolveBfpEngineActor();
  const { data, error } = await supabase.rpc('get_pnp_patrol_teams', { p_station_id: stationId, p_actor_id: actor });
  if (error) throw new Error(error.message);
  return data || [];
});

ipcMain.handle('pnpPatrolTeams:save', async (_event, input: SavePnpPatrolTeamInput) => {
  const actor = await resolveBfpEngineActor();
  const { data, error } = await supabase.rpc('save_pnp_patrol_team', {
    p_station_id: input.stationId, p_team_number: input.number, p_vehicle_id: input.vehicleId,
    p_officer_ids: input.officerIds, p_lead_officer_id: input.leadOfficerId || null,
    p_expected_revision: input.expectedRevision, p_actor_id: actor,
  });
  if (error) throw new Error(error.message);
  const saved = Array.isArray(data) ? data[0] : data;
  if (!saved) throw new Error('The server did not confirm the patrol team update.');
  return saved;
});

ipcMain.handle('pnpPatrolTeams:clear', async (_event, input: ClearPnpPatrolTeamInput) => {
  const actor = await resolveBfpEngineActor();
  const { error } = await supabase.rpc('clear_pnp_patrol_team', {
    p_station_id: input.stationId,
    p_team_number: input.number,
    p_expected_revision: input.expectedRevision,
    p_actor_id: actor,
  });
  if (error) throw new Error(error.message);
  return { success: true };
});

ipcMain.handle('db:updateIncidentStatus', async (_event, params: DispatchIncidentInput & {
  updatedBy: string; updatedById?: string;
}) => {
  try {
    const actorId = await resolveDispatchAuditProfileId(params.updatedById);
    const data = await dispatchIncident(supabase, params, actorId);
    clearCache('stats');
    if (params.bfpEngine || params.pnpPatrolTeam) clearCache('resources');
    return data;
  } catch (error: any) {
    console.error('[Admin] Atomic incident dispatch update failed:', error);
    throw new Error(error.message || 'Failed to update incident');
  }
});

ipcMain.handle('incidents:reopen', async (_event, { id, updatedBy, updatedById, notes }: { id: string; updatedBy: string; updatedById?: string; notes?: string }) => {
  const now = new Date().toISOString();
  try {
    // 1. Validate permissions - MUST be an Admin
    // Admin PIN logins generate a UUID that is NOT in profiles, so resolve
    // to the dedicated PIN admin audit profile when needed.
    let actorId: string | null = null;
    try {
      actorId = await resolveDispatchAuditProfileId(updatedById);
    } catch {
      actorId = await resolveValidProfileId(updatedById);
    }

    if (updatedById && actorId) {
      const { data: profile } = await supabase.from('profiles').select('role, email').eq('id', actorId).single();
      if (profile && profile.role !== 'Admin' && profile.email !== PIN_ADMIN_PROFILE_EMAIL) {
        throw new Error('Permission denied: Only the Admin can re-open incidents.');
      }
    }

    // 2. Get current incident
    const { data: incident, error: fetchError } = await supabase
      .from('incidents')
      .select('status')
      .eq('id', id)
      .single();

    if (fetchError || !incident) {
      throw new Error('Incident not found');
    }

    const currentStatus = incident.status;
    if (currentStatus !== 'closed' && currentStatus !== 'resolved') {
      throw new Error(`Only closed or resolved incidents can be re-opened. Current status: ${currentStatus}`);
    }

    // 3. Attempt atomic database-level reopen first (reopen_incident RPC)
    if (actorId) {
      const { data: rpcData, error: rpcError } = await supabase.rpc('reopen_incident', {
        p_incident_id: id,
        p_actor_id: actorId,
        p_notes: notes || 'Incident explicitly re-opened by administrator.'
      });

      if (!rpcError && rpcData?.success) {
        clearCache('stats');
        clearCache('resources');
        await logSecurityAction(
          'incident_reopened',
          {
            incident_id: id,
            old_status: currentStatus,
            notes: notes || 'Administrative re-opening',
            restored_officer_ids: rpcData.restored_officer_ids || [],
            restored_resource_ids: rpcData.restored_resource_ids || [],
            unavailable_officer_ids: rpcData.unavailable_officer_ids || [],
            unavailable_resource_ids: rpcData.unavailable_resource_ids || []
          },
          updatedById,
          updatedBy,
          'incident',
          id
        );
        return {
          success: true,
          restoredOfficerIds: rpcData.restored_officer_ids || [],
          restoredResourceIds: rpcData.restored_resource_ids || [],
          unavailableOfficerIds: rpcData.unavailable_officer_ids || [],
          unavailableResourceIds: rpcData.unavailable_resource_ids || []
        };
      }
      if (rpcError && rpcError.code !== '42883' && !rpcError.message?.includes('could not find the function')) {
        console.error('[Admin] reopen_incident RPC error:', rpcError);
        throw new Error(rpcError.message || 'Failed to re-open incident.');
      }
    }

    throw new Error('The database reopen workflow is unavailable. Apply the workflow migration before reopening incidents.');
  } catch (error: any) {
    console.error('[Admin] Error reopening incident:', error);
    throw new Error(error.message || 'Failed to re-open incident');
  }
});

ipcMain.handle('db:getStats', async (_event, filters?: { from?: string; to?: string; skipCache?: boolean; stationId?: number; agency?: string }) => {
  const hasFilters = !!(filters?.from || filters?.to || filters?.stationId || filters?.agency);
  const cacheKey = hasFilters
    ? `stats:${filters?.from || 'none'}:${filters?.to || 'none'}:${filters?.stationId || 'all'}:${filters?.agency || 'all'}`
    : 'stats';

  // Check cache first (skip if requested)
  if (!filters?.skipCache) {
    const cached = getCached<any>(cacheKey);
    if (cached) {
      return cached;
    }
  }

  console.log('[Admin] Fetching stats from Supabase...');
  console.log('[Admin] Using URL:', supabaseUrl);

  try {
    // Get incidents for stats including location_address for area aggregation and created_at for trends
    let query = supabase
      .from('incidents')
      .select('id, short_code, incident_reference, reference_year, reference_number, status, agency_type, description, location_address, latitude, longitude, created_at, first_response_at, resolved_at, assigned_station_id, assigned_officer_id, assigned_officer_ids, assigned_resource_ids, casualties_category, casualties_count, ai_severity', { count: 'exact' });

    if (filters?.from) {
      query = query.gte('created_at', filters.from);
    }
    if (filters?.to) {
      query = query.lte('created_at', filters.to);
    }
    let intakeAgencyId: number | null = null;
    if (filters?.agency) {
      const { data } = await supabase.from('agencies').select('id').ilike('short_name', filters.agency).maybeSingle();
      intakeAgencyId = data?.id ?? null;
    }
    const intakeIds = await getIntakeScopeIncidentIds(intakeAgencyId, filters?.stationId);
    const statsScope = buildIncidentScopeFilter({ agency: filters?.agency, stationId: filters?.stationId,
      agencyIncidentIds: intakeIds, stationIncidentIds: intakeIds });
    if (statsScope) query = query.or(statsScope);

    const { data: incidents, error, count } = await query;

    console.log('[Admin] Query result - data:', incidents?.length, 'error:', error, 'count:', count);

    if (error) {
      console.error('[Admin] Supabase error:', error);
      throw new Error(`Supabase error: ${error.message}`);
    }

    console.log(`[Admin] Fetched ${incidents?.length || 0} incidents`);

    const total = incidents?.length || 0;
    const pending = incidents?.filter(i => i.status === 'pending' || i.status === 'ai_routing').length || 0;
    // Map 'assigned' and 'in_progress' to 'responding' for dashboard compatibility or count separately
    const responding = incidents?.filter(i => i.status === 'assigned' || i.status === 'in_progress' || i.status === 'responding').length || 0;
    // Map 'closed' to 'resolved' or keep separate
    const resolved = incidents?.filter(i => i.status === 'resolved' || i.status === 'closed').length || 0;
    const activeStatuses = new Set(['pending', 'ai_routing', 'received', 'assigned', 'in_progress', 'responding']);
    const activeIncidents = (incidents || []).filter(i => activeStatuses.has(i.status));
    const unassigned = activeIncidents.filter(i => !i.assigned_station_id || (!i.assigned_officer_id && !(i.assigned_officer_ids?.length))).length;
    const casualtyAlerts = activeIncidents.filter(i => (i.casualties_count || 0) > 0 || !!i.casualties_category).length;
    const byStatusMap = new Map<string, number>();
    (incidents || []).forEach(i => byStatusMap.set(i.status || 'unknown', (byStatusMap.get(i.status || 'unknown') || 0) + 1));
    const byStatus = Array.from(byStatusMap.entries()).map(([status, count]) => ({ status, count }));
    const currentSeverityByIncident = new Map<string, number>();
    try {
      const incidentIdsForSeverity = (incidents || []).map(i => i.id).filter(Boolean);
      if (incidentIdsForSeverity.length > 0) {
        const { data: triageRows } = await supabase
          .from('incident_triage_assessments')
          .select('incident_id, severity')
          .in('incident_id', incidentIdsForSeverity)
          .eq('is_current', true);
        (triageRows || []).forEach(row => {
          const level = Number(row.severity);
          if (Number.isFinite(level)) currentSeverityByIncident.set(row.incident_id, level);
        });
      }
    } catch (e) {
      console.warn('[Admin] Severity snapshot enrichment unavailable:', e);
    }
    const bySeverityMap = new Map<string, number>();
    (incidents || []).forEach(i => {
      const level = i.ai_severity == null ? currentSeverityByIncident.get(i.id) ?? null : Number(i.ai_severity);
      const key = typeof level === 'number' && Number.isFinite(level) && level >= 1 && level <= 5 ? String(Math.round(level)) : 'unknown';
      bySeverityMap.set(key, (bySeverityMap.get(key) || 0) + 1);
    });
    const bySeverity = Array.from(bySeverityMap.entries()).map(([level, count]) => ({
      level: level === 'unknown' ? null : Number(level),
      count,
    }));
    const awaitingDispatchDecision = (incidents || []).filter(i =>
      (i.status === 'pending' || i.status === 'ai_routing') &&
      (!i.agency_type || String(i.agency_type).toLowerCase() === 'unknown')
    ).length;
    const nowMs = Date.now();
    const overdue = activeIncidents.filter(i => !i.first_response_at && i.created_at && nowMs - new Date(i.created_at).getTime() > 15 * 60 * 1000).length;
    const attentionCount = activeIncidents.filter(i => {
      const isUnassigned = !i.assigned_station_id || (!i.assigned_officer_id && !(i.assigned_officer_ids?.length));
      const isOverdue = !i.first_response_at && i.created_at && nowMs - new Date(i.created_at).getTime() > 15 * 60 * 1000;
      const hasCasualtyAlert = (i.casualties_count || 0) > 0 || !!i.casualties_category;
      return isUnassigned || isOverdue || hasCasualtyAlert;
    }).length;
    const assessedActiveIncidents = await enrichIncidentsWithMultiAgency(activeIncidents);
    const activeQueue = assessedActiveIncidents
      .map(i => ({
        ...i,
        age_minutes: Math.max(0, Math.floor((nowMs - new Date(i.created_at).getTime()) / 60000)),
        is_unassigned: !i.assigned_station_id || (!i.assigned_officer_id && !(i.assigned_officer_ids?.length)),
        is_overdue: !i.first_response_at && nowMs - new Date(i.created_at).getTime() > 15 * 60 * 1000,
      }))
      .sort((a, b) => {
        const reviewOrder = getAssessmentUrgency(b.triage_urgency).rank - getAssessmentUrgency(a.triage_urgency).rank;
        if (reviewOrder) return reviewOrder;
        if (a.is_unassigned !== b.is_unassigned) return a.is_unassigned ? -1 : 1;
        if (a.is_overdue !== b.is_overdue) return a.is_overdue ? -1 : 1;
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      })
      .slice(0, 8);
    const enrichedActiveQueue = activeQueue;

    // Group by agency
    const agencyMap = new Map<string, number>();
    incidents?.forEach(i => {
      const count = agencyMap.get(i.agency_type) || 0;
      agencyMap.set(i.agency_type, count + 1);
    });
    const byAgency = Array.from(agencyMap.entries()).map(([agency_type, count]) => ({ agency_type, count }));

    // Find most active area by location_address
    const areaMap = new Map<string, number>();
    incidents?.forEach(i => {
      let area: string | null = null;

      if (i.location_address && i.location_address.trim()) {
        const addr = i.location_address.trim();
        // Check if address looks like coordinates (starts with numbers and contains comma)
        const looksLikeCoords = /^-?\d+\.?\d*\s*,\s*-?\d+\.?\d*$/.test(addr);

        if (!looksLikeCoords) {
          // Extract municipality/barangay from address (last 2-3 parts typically)
          const parts = addr.split(',').map((p: string) => p.trim()).filter((p: string) => p.length > 0);
          // Use the municipality part (usually 2nd to last or last meaningful part)
          area = parts.length >= 2 ? parts.slice(-2).join(', ') : addr;
        }
      }

      // Fallback: group by rounded coordinates if no valid address
      if (!area && i.latitude != null && i.longitude != null) {
        // Round to 2 decimal places for grouping nearby incidents
        const lat = parseFloat(i.latitude).toFixed(2);
        const lng = parseFloat(i.longitude).toFixed(2);
        area = `Near ${lat}°N, ${lng}°E`;
      }

      if (area) {
        const count = areaMap.get(area) || 0;
        areaMap.set(area, count + 1);
      }
    });

    // Find the area with most incidents
    let mostActiveArea = null;
    let maxCount = 0;
    areaMap.forEach((count, area) => {
      if (count > maxCount) {
        maxCount = count;
        mostActiveArea = area;
      }
    });

    const incidentIds = (incidents || []).map(i => i.id).filter(Boolean);
    const incidentMetaMap = new Map(
      (incidents || []).map(i => [
        i.id,
         {
           agency_type: i.agency_type,
           incident_reference: i.incident_reference,
        }
      ])
    );

    // Fetch recent activity from incident_status_history
    let recentActivity: any[] = [];
    try {
      if (incidentIds.length === 0) {
        recentActivity = [];
      } else {
        let historyQuery = supabase
          .from('incident_status_history')
          .select('incident_id, status, changed_by, changed_at')
          .in('incident_id', incidentIds)
          .order('changed_at', { ascending: false })
          .limit(10);

        const { data: historyData, error: historyError } = await historyQuery;

        if (!historyError && historyData) {
          // Fetch profiles for UUIDs in changed_by
          const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
          const userIds = [...new Set(
            historyData
              .map(h => String(h.changed_by).trim())
              .filter(id => uuidRegex.test(id))
          )];

          let profileMap = new Map<string, string>();
          if (userIds.length > 0) {
            const { data: profilesData } = await supabase
              .from('profiles')
              .select('id, display_name')
              .in('id', userIds);

            if (profilesData) {
              profileMap = new Map(
                profilesData.map(p => [String(p.id).toLowerCase(), p.display_name])
              );
            }
          }

          recentActivity = historyData.map(h => {
            const incidentMeta = incidentMetaMap.get(h.incident_id);
            const changedBy = String(h.changed_by || 'System').trim();
            const changedByLower = changedBy.toLowerCase();

            // Use display name if UUID found in profiles, otherwise use the value as-is
            const displayName = uuidRegex.test(changedBy) && profileMap.has(changedByLower)
              ? profileMap.get(changedByLower)
              : changedBy;

            return {
              incident_id: h.incident_id,
              status: h.status,
              changed_by: displayName,
              changed_at: h.changed_at,
               agency_type: incidentMeta?.agency_type || null,
               incident_reference: incidentMeta?.incident_reference || null,
            };
          });
        }
      }
    } catch (e) {
      console.error('[Admin] Failed to fetch recent activity:', e);
    }

    // Calculate performance metrics directly from incidents table (more reliable)
    let avgResponseTime: number | null = null;
    let avgResolutionTime: number | null = null;
    let responseSampleSize = 0;
    let resolutionSampleSize = 0;

    try {
      // Use first_response_at and resolved_at from incidents table directly
      const responseTimes: number[] = [];
      const resolutionTimes: number[] = [];

      // Get ALL resolved/closed incidents to check for resolution times
      const resolvedIncidents = incidents?.filter(i => i.status === 'resolved' || i.status === 'closed') || [];
      const resolvedIncidentIds = resolvedIncidents.map(i => i.id);

      // Fetch resolution times from status history for ALL resolved incidents (as primary or fallback)
      let statusHistoryMap = new Map<string, string>();
      if (resolvedIncidentIds.length > 0) {
        const { data: historyData } = await supabase
          .from('incident_status_history')
          .select('incident_id, changed_at')
          .in('incident_id', resolvedIncidentIds)
          .in('status', ['resolved', 'closed'])
          .order('changed_at', { ascending: true });

        if (historyData) {
          // Get first resolution time for each incident
          historyData.forEach(h => {
            if (!statusHistoryMap.has(h.incident_id)) {
              statusHistoryMap.set(h.incident_id, h.changed_at);
            }
          });
        }
      }

      incidents?.forEach(i => {
        // Calculate response time (created_at to first_response_at)
        if (i.first_response_at && i.created_at) {
          const createdAt = new Date(i.created_at).getTime();
          const respondedAt = new Date(i.first_response_at).getTime();
          const diffMinutes = (respondedAt - createdAt) / (1000 * 60);
          // Only include reasonable times (0 to 24 hours)
          if (diffMinutes >= 0 && diffMinutes <= 60 * 24) {
            responseTimes.push(diffMinutes);
          }
        }

        // Calculate resolution time (created_at to resolved_at)
        // Prefer status history (more reliable), fallback to resolved_at column
        let resolvedAt: string | null = null;
        if (i.status === 'resolved' || i.status === 'closed') {
          resolvedAt = statusHistoryMap.get(i.id) || i.resolved_at || null;
        }

        if (resolvedAt && i.created_at) {
          const createdAt = new Date(i.created_at).getTime();
          const resolvedTime = new Date(resolvedAt).getTime();
          const diffMinutes = (resolvedTime - createdAt) / (1000 * 60);
          // Only include reasonable times (0 to 7 days)
          if (diffMinutes >= 0 && diffMinutes <= 60 * 24 * 7) {
            resolutionTimes.push(diffMinutes);
          }
        }
      });

      if (responseTimes.length > 0) {
        avgResponseTime = Math.round(responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length);
        responseSampleSize = responseTimes.length;
      }

      if (resolutionTimes.length > 0) {
        avgResolutionTime = Math.round(resolutionTimes.reduce((a, b) => a + b, 0) / resolutionTimes.length);
        resolutionSampleSize = resolutionTimes.length;
      }
    } catch (e) {
      console.error('[Admin] Failed to calculate performance metrics:', e);
    }

    // Calculate the trend for the complete selected window. Long windows are aggregated
    // so the label and data remain aligned without rendering hundreds of tiny bars.
    const dailyTrend: { date: string; count: number }[] = [];
    let trendGranularity: 'day' | 'week' | 'month' = 'day';
    try {
      const toLocalDateStr = (date: Date) => {
        const y = date.getFullYear();
        const m = `${date.getMonth() + 1}`.padStart(2, '0');
        const d = `${date.getDate()}`.padStart(2, '0');
        return `${y}-${m}-${d}`;
      };

      const end = filters?.to ? new Date(filters.to) : new Date();
      const start = filters?.from ? new Date(filters.from) : new Date(end.getTime() - 6 * 24 * 60 * 60 * 1000);

      let startDate = start;
      let endDate = end;
      const diffDays = Math.floor((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24));

      const cursor = new Date(startDate);
      while (cursor <= endDate) {
        const dateStr = toLocalDateStr(cursor);
        const count = incidents?.filter(inc => {
          const incDate = toLocalDateStr(new Date(inc.created_at));
          return incDate === dateStr;
        }).length || 0;
        dailyTrend.push({ date: dateStr, count });
        cursor.setDate(cursor.getDate() + 1);
      }

      if (dailyTrend.length > 90) {
        trendGranularity = dailyTrend.length > 240 ? 'month' : 'week';
        const grouped = new Map<string, number>();
        dailyTrend.forEach((day) => {
          const date = new Date(`${day.date}T12:00:00`);
          let key = day.date;
          if (trendGranularity === 'month') {
            key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
          } else {
            const weekStart = new Date(date);
            const dayOfWeek = weekStart.getDay() || 7;
            weekStart.setDate(weekStart.getDate() - dayOfWeek + 1);
            key = toLocalDateStr(weekStart);
          }
          grouped.set(key, (grouped.get(key) || 0) + day.count);
        });
        dailyTrend.splice(0, dailyTrend.length, ...Array.from(grouped.entries()).map(([date, count]) => ({ date, count })));
      }
    } catch (e) {
      console.error('[Admin] Failed to calculate daily trend:', e);
    }

    // Count multi-agency incidents (where this agency is a supporting agency)
    let multiAgencyCount = 0;
    if (filters?.agency) {
      try {
        // Get agency ID from short_name
        const { data: agencyData } = await supabase
          .from('agencies')
          .select('id')
          .ilike('short_name', filters.agency)
          .single();

        if (agencyData) {
          // Count incidents where this agency is a supporting/lead agency
          const { data: multiAgencyIncidents } = await supabase
            .from('incident_agencies')
            .select('incident_id', { count: 'exact' })
            .eq('agency_id', agencyData.id)
            .not('acknowledged_at', 'is', null);

          multiAgencyCount = multiAgencyIncidents?.length || 0;
        }
      } catch (e) {
        console.error('[Admin] Failed to count multi-agency incidents:', e);
      }
    }

    const result = {
      total,
      pending,
      responding,
      resolved,
      active: activeIncidents.length,
      attentionCount,
      unassigned,
      overdue,
      casualtyAlerts,
      awaitingDispatchDecision,
      activeQueue: enrichedActiveQueue,
      byAgency,
      byStatus,
      bySeverity,
      mostActiveArea: mostActiveArea ? { area: mostActiveArea, count: maxCount } : null,
      recentActivity,
      avgResponseTime,    // in minutes
      avgResolutionTime,  // in minutes
      responseSampleSize,
      resolutionSampleSize,
      dailyTrend,
      trendGranularity,
      multiAgencyCount,   // count of multi-agency incidents for this agency
    };

    console.log('[Admin] Stats result:', result);
    if (!filters?.skipCache) {
      setCache(cacheKey, result); // Cache the result
    }
    return result;
  } catch (err: any) {
    console.error('[Admin] Error in getStats:', err);
    throw new Error(err?.message || 'Unable to load verified incident statistics');
  }
});

ipcMain.handle('db:getAuditLog', async (_event, incidentId: string) => {
  try {
    const { data: historyData, error: historyError } = await supabase
      .from('incident_status_history')
      .select('id, status, notes, changed_by, changed_at, actor_provenance, previous_status')
      .is('superseded_by', null)
      .eq('incident_id', incidentId)
      .order('changed_at', { ascending: false });

    if (historyError) {
      throw historyError;
    }

    if (!historyData || historyData.length === 0) {
      return [];
    }

    // Check if changed_by values are UUIDs or display names
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const userIds = [...new Set(
      historyData
        .map(h => String(h.changed_by).trim())
        .filter(id => uuidRegex.test(id))
    )];


    // Only fetch profiles if we have valid UUIDs
    let profileMap = new Map<string, string>();
    if (userIds.length > 0) {
      // Cast UUIDs explicitly for Supabase
      const { data: profilesData, error: profilesError } = await supabase
        .from('profiles')
        .select('id, display_name')
        .in('id', userIds);


      if (!profilesError && profilesData) {
        profileMap = new Map(
          profilesData.map(p => [String(p.id).toLowerCase(), p.display_name])
        );
      }
    }

    // Merge the data
    const enrichedHistory = historyData.map(entry => {
      const changedBy = String(entry.changed_by).trim();
      const changedByLower = changedBy.toLowerCase();

      // If changed_by is a UUID and we have a profile, use the display_name
      if (uuidRegex.test(changedBy) && profileMap.has(changedByLower)) {
        return {
          ...entry,
          profiles: { display_name: profileMap.get(changedByLower)! }
        };
      }
      // If changed_by is already a display name (legacy data), use it directly
      return {
        ...entry,
        profiles: { display_name: uuidRegex.test(changedBy) ? 'Account unavailable' :
          (!changedBy || ['Admin', 'Unrecorded', 'null'].includes(changedBy) ? 'Actor not recorded' : changedBy) }
      };
    });

    return enrichedHistory;
  } catch (err) {
    console.error('[Admin] Error in getAuditLog:', err);
    throw err;
  }
});

ipcMain.handle('db:getIncidentAssignmentHistory', async (_event, incidentId: string) => {
  try {
    const { data, error } = await supabase
      .from('incident_assignment_history')
      .select('*')
      .eq('incident_id', incidentId)
      .order('created_at', { ascending: false });

    if (error) {
      throw error;
    }

    if (!data || data.length === 0) {
      return [];
    }

    const stationIds = Array.from(new Set(
      data
        .flatMap((entry: any) => [entry.previous_station_id, entry.new_station_id])
        .filter((stationId: any) => stationId !== null && stationId !== undefined)
    ));
    const officerIds = Array.from(new Set(
      data
        .flatMap((entry: any) => [...(entry.previous_officer_ids || []), ...(entry.new_officer_ids || []), entry.actor_id, entry.changed_by])
        .filter(Boolean)
    ));
    const resourceIds = Array.from(new Set(
      data
        .flatMap((entry: any) => [...(entry.previous_resource_ids || []), ...(entry.new_resource_ids || [])])
        .filter((resourceId: any) => resourceId !== null && resourceId !== undefined)
    ));
    const agencyIds = Array.from(new Set(
      data
        .flatMap((entry: any) => entry.agency_ids || [])
        .filter((agencyId: any) => agencyId !== null && agencyId !== undefined)
    ));

    const [stationsResult, officersResult, resourcesResult, agenciesResult] = await Promise.all([
      stationIds.length > 0
        ? supabase.from('agency_stations').select('id, name').in('id', stationIds)
        : Promise.resolve({ data: [], error: null }),
      officerIds.length > 0
        ? supabase.from('profiles').select('id, display_name, email, role').in('id', officerIds)
        : Promise.resolve({ data: [], error: null }),
      resourceIds.length > 0
        ? supabase.from('agency_resources').select('id, name, type').in('id', resourceIds)
        : Promise.resolve({ data: [], error: null }),
      agencyIds.length > 0
        ? supabase.from('agencies').select('id, name, short_name').in('id', agencyIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (stationsResult.error) console.error('[Admin] Failed to enrich assignment history stations:', stationsResult.error);
    if (officersResult.error) console.error('[Admin] Failed to enrich assignment history officers:', officersResult.error);
    if (resourcesResult.error) console.error('[Admin] Failed to enrich assignment history resources:', resourcesResult.error);
    if (agenciesResult.error) console.error('[Admin] Failed to enrich assignment history agencies:', agenciesResult.error);

    const stationMap = new Map((stationsResult.data || []).map((station: any) => [station.id, station]));
    const officerMap = new Map((officersResult.data || []).map((officer: any) => [officer.id, officer]));
    const resourceMap = new Map((resourcesResult.data || []).map((resource: any) => [resource.id, resource]));
    const agencyMap = new Map((agenciesResult.data || []).map((agency: any) => [agency.id, agency]));

    return data.map((entry: any) => ({
      ...entry,
      changed_by_label: entry.changed_by_label || (officerMap.get(entry.actor_id || entry.changed_by) as any)?.display_name || (officerMap.get(entry.actor_id || entry.changed_by) as any)?.email || 'Actor not recorded',
      previous_station: entry.previous_station_id ? stationMap.get(entry.previous_station_id) || null : null,
      new_station: entry.new_station_id ? stationMap.get(entry.new_station_id) || null : null,
      previous_officers: (entry.previous_officer_ids || []).map((officerId: string) => officerMap.get(officerId) || { id: officerId }),
      new_officers: (entry.new_officer_ids || []).map((officerId: string) => officerMap.get(officerId) || { id: officerId }),
      previous_resources: (entry.previous_resource_ids || []).map((resourceId: number) => resourceMap.get(resourceId) || { id: resourceId }),
      new_resources: (entry.new_resource_ids || []).map((resourceId: number) => resourceMap.get(resourceId) || { id: resourceId }),
      agencies: (entry.agency_ids || []).map((agencyId: number) => agencyMap.get(agencyId) || { id: agencyId }),
    }));
  } catch (err) {
    console.error('[Admin] Error in getIncidentAssignmentHistory:', err);
    throw err;
  }
});

ipcMain.handle('db:getAgencyStations', async () => {
  // First try to get from database
  const cached = getCached<any>('agencyStations');
  if (cached) {
    return cached;
  }

  const { data, error } = await supabase
    .from('agency_stations')
    .select(`
      *,
      agencies!inner (name, short_name)
    `)
    .neq('agencies.short_name', 'pdrrmo')
    .order('name');

  if (error) throw error;

  if (data && data.length > 0) {
    setCache('agencyStations', data);
    return data;
  }

  return []; // Return empty if no stations in DB
});

ipcMain.handle('location:deviceAddress', (_event, coordinates: unknown) => lookupDeviceLocationAddress(coordinates));

// Fetch nearby emergency services from Google Places API
ipcMain.handle('db:getNearbyServices', async (_event, { latitude, longitude, radius = 10000 }: { latitude: number; longitude: number; radius?: number }) => {
  const cacheKey = `nearbyServices_${latitude.toFixed(4)}_${longitude.toFixed(4)}`;
  const cached = getCached<any>(cacheKey);
  if (cached) {
    return cached;
  }

  const GOOGLE_API_KEY = googlePlacesKey;

  if (!GOOGLE_API_KEY) {
    console.warn('[Admin] No Google Maps API key found. Add GOOGLE_MAPS_API_KEY to .env');
    return [];
  }

  try {
    const allStations: any[] = [];

    // Search for different types of emergency services
    const placeTypes = [
      { type: 'police', agencyType: 'PNP', icon: '🚔' },
      { type: 'fire_station', agencyType: 'BFP', icon: '🚒' },
      { type: 'hospital', agencyType: 'MEDICAL', icon: '🏥' },
      { type: 'local_government_office', agencyType: 'LGU', icon: '🏛️' },
    ];

    for (const { type, agencyType, icon } of placeTypes) {
      const url = `https://maps.googleapis.com/maps/api/place/nearbysearch/json?location=${latitude},${longitude}&radius=${radius}&type=${type}&key=${GOOGLE_API_KEY}`;

      const response = await fetch(url);
      if (!response.ok) continue;

      const data = await response.json();

      if (data.results) {
        const stations = data.results.map((place: any) => ({
          id: place.place_id,
          name: place.name,
          latitude: place.geometry.location.lat,
          longitude: place.geometry.location.lng,
          address: place.vicinity || '',
          contact_number: '',
          agencies: { short_name: agencyType, name: agencyType },
          icon,
          source: 'google',
          rating: place.rating,
          open_now: place.opening_hours?.open_now
        }));

        allStations.push(...stations);
      }
    }

    console.log(`[Admin] Found ${allStations.length} nearby services from Google Places`);
    setCache(cacheKey, allStations);
    return allStations;
  } catch (error: any) {
    console.error('[Admin] Error fetching nearby services:', error);
    return [];
  }
});

ipcMain.handle('sync:status', async () => {
  return syncManager.getStatus();
});

ipcMain.handle('sync:now', async () => {
  if (switchingDemoDataset) return { success: false };
  console.log('[Admin] Manual sync triggered');
  cache.clear();
  const success = await syncManager.syncNow();
  return { success };
});

// ============================================
// USER MANAGEMENT IPC HANDLERS
// ============================================

// Auth logout - clear in-memory caches to avoid cross-user scope bleed
ipcMain.handle('auth:logout', async () => {
  await resetLoginScope();
  await supabase.auth.signOut({ scope: 'local' });
  return { success: true };
});

async function stationLoginEmail(identifier: string): Promise<string> {
  const normalized = String(identifier || '').trim().toLowerCase();
  if (normalized.includes('@')) return normalized;
  if (!/^[a-z][a-z0-9_]{2,31}$/.test(normalized)) throw new Error('Enter a valid email or station username.');
  const { data, error } = await supabase.from('profiles').select('email').eq('login_username', normalized).eq('account_disabled', false).maybeSingle();
  if (error || !data) throw new Error('Invalid username or disabled account.');
  return data.email;
}

let pinAdminActive = false;
let pinAdminSession: typeof supabase | null = null;
let pinAdminLoginPending: Promise<string> | null = null;
let authGeneration = 0;

async function resetLoginScope(): Promise<void> {
  authGeneration += 1;
  pinAdminActive = false;
  const priorPinSession = pinAdminSession;
  pinAdminSession = null;
  pinAdminLoginPending = null;
  incidentChatActorId = null;
  clearAllCaches();
  if (priorPinSession) await priorPinSession.auth.signOut({ scope: 'local' });
}

ipcMain.handle('auth:loginPin', async () => {
  await resetLoginScope();
  await supabase.auth.signOut({ scope: 'local' });
  pinAdminActive = true;
  return { success: true };
});

ipcMain.handle('auth:hasSession', async () => {
  if (pinAdminActive) return true;
  const { data, error } = await supabase.auth.getSession();
  return !error && Boolean(data?.session?.access_token);
});

let switchingDemoDataset = false;

function canUseDemoDatasetSwitch(event: IpcMainInvokeEvent): boolean {
  return pinAdminActive && event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame;
}

async function withDatasetSyncPaused<T>(switchDataset: () => Promise<T>): Promise<T> {
  if (switchingDemoDataset) throw new Error('A dataset switch is already in progress.');
  switchingDemoDataset = true;
  let paused = false;
  try {
    if (syncManager.getStatus().syncing) throw new Error('Wait for the current sync to finish and try again.');
    paused = true;
    pushService.stop();
    await syncManager.stop();
    const db = getDatabase();
    getIncidentChatStore();
    const pending = db.prepare(`select (select count(*) from sync_queue) +
      (select count(*) from incidents where synced = 0) +
      (select count(*) from status_history where synced = 0) +
      (select count(*) from incident_chat_outbox where state = 'queued_locally') as total`).get() as { total: number };
    if (pending.total) throw new Error('Sync this PC’s pending changes before switching datasets.');
    db.transaction(() => {
      db.exec('delete from status_history; delete from incident_chat_cache; delete from incidents; delete from sync_meta;');
    })();
    clearAllCaches();
    return await switchDataset();
  } finally {
    switchingDemoDataset = false;
    if (paused) {
      void syncManager.start().catch(error => console.error('[Admin] Could not restart sync:', error));
      pushService.start();
    }
  }
}

ipcMain.handle('demoDataset:status', async (event) => {
  if (!canUseDemoDatasetSwitch(event)) return null;
  return runDatasetApi(await getAuthorizedReportClient());
});

async function changeDemoDataset(event: IpcMainInvokeEvent, request: DatasetSwitchRequest | 'reset_demo') {
  if (!canUseDemoDatasetSwitch(event)) throw new Error('Sign in as Admin to change datasets.');
  const reset = request === 'reset_demo';
  if (switchingDemoDataset) throw new Error('A dataset switch is already in progress.');
  const label = reset || request.target === 'demo' ? 'Demo dataset' : 'Old records';
  const confirmation = await dialog.showMessageBox(mainWindow!, {
    type: 'warning',
    title: reset ? 'Reset Demo' : 'Switch shared dataset',
    message: reset ? 'Clear the active Demo dataset for all iReport apps?' : `Switch all iReport apps to ${label}?`,
    detail: reset
      ? 'Supabase will save a backup, then clear demo incidents, residents, and field officers. Agencies, stations, station staff, and the saved Old records are kept. Close the other app sessions before resetting.'
      : 'The current dataset will be saved. Close the other app sessions before switching. Resident and field officer accounts may need to sign in again afterward.',
    buttons: ['Cancel', reset ? 'Reset Demo' : `Switch to ${label}`], defaultId: 0, cancelId: 0, noLink: true,
  });
  if (confirmation.response !== 1) return null;
  if (!canUseDemoDatasetSwitch(event)) throw new Error('Sign in as Admin to change datasets.');
  const client = await getAuthorizedReportClient();
  const reportProgress = (stage: DemoDatasetStage) => {
    if (!event.sender.isDestroyed()) event.sender.send('demoDataset:progress', stage);
  };
  reportProgress('prepare');
  return withDatasetSyncPaused(() => runDatasetApi(client, request, reportProgress));
}

ipcMain.handle('demoDataset:switch', (event, request: DatasetSwitchRequest) => {
  if (!isDatasetSwitchRequest(request)) throw new Error('Choose the other dataset from the Admin settings.');
  return changeDemoDataset(event, request);
});
ipcMain.handle('demoDataset:reset', event => changeDemoDataset(event, 'reset_demo'));

// Chief auth via Supabase
ipcMain.handle('auth:loginChief', async (_event, { email, password }: { email: string; password: string }) => {
  if (!email || !password) {
    throw new Error('Email and password are required');
  }

  await resetLoginScope();
  const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
    email: await stationLoginEmail(email),
    password,
  });

  if (authError || !authData.user) {
    console.error('[Admin] Chief login failed:', authError);
    throw new Error(authError?.message || 'Invalid credentials');
  }

  // Fetch profile to ensure role and station (include address for municipality detection)
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select(`
      *,
      agencies (name, short_name),
      agency_stations:station_id (id, name, agency_id, address, latitude, longitude)
    `)
    .eq('id', authData.user.id)
    .single();

  if (profileError || !profile) {
    console.error('[Admin] Chief profile fetch failed:', profileError);
    await supabase.auth.signOut({ scope: 'local' });
    throw new Error(profileError?.message || 'Profile not found');
  }

  if (profile.account_disabled) { await supabase.auth.signOut({ scope: 'local' }); throw new Error('This account has been disabled. Use the current station account.'); }
  if (profile.role !== 'Chief') {
    await supabase.auth.signOut({ scope: 'local' });
    throw new Error(`Access denied: only Chief accounts can use this login`);
  }

  // Extract municipality from station address or coordinates
  const stationAddress = profile.agency_stations?.address || '';
  console.log(`[Admin] Station address from DB: "${stationAddress}"`);
  const municipalities = ['Basud', 'Capalonga', 'Daet', 'Jose Panganiban', 'Labo', 'Mercedes', 'Paracale', 'San Lorenzo Ruiz', 'San Vicente', 'Santa Elena', 'Talisay', 'Vinzons'];
  let stationMunicipality = '';

  // First try to extract from address
  for (const muni of municipalities) {
    if (stationAddress.toLowerCase().includes(muni.toLowerCase())) {
      stationMunicipality = muni;
      console.log(`[Admin] Extracted municipality from address: ${muni}`);
      break;
    }
  }

  // If not found in address, try using coordinates with GeoJSON
  if (!stationMunicipality && profile.agency_stations?.latitude && profile.agency_stations?.longitude) {
    const lat = parseFloat(profile.agency_stations.latitude);
    const lng = parseFloat(profile.agency_stations.longitude);
    const detectedMuni = getMunicipalityFromCoordinates(lat, lng);
    if (detectedMuni) {
      stationMunicipality = detectedMuni;
      console.log(`[Admin] Detected municipality from station coordinates: ${detectedMuni}`);
    }
  }

  // Log security action
  await logSecurityAction(
    'login',
    { role: profile.role, email: profile.email, agency: profile.agencies?.short_name },
    authData.user.id,
    profile.email,
    'auth',
    authData.user.id
  );

  return {
    ...profile,
    agencyShortName: profile.agencies?.short_name,
    stationName: profile.agency_stations?.name,
    stationAddress: stationAddress,
    stationMunicipality: stationMunicipality,
  };
});

// Desk Officer auth via Supabase
ipcMain.handle('auth:loginOfficer', async (_event, { email, password }: { email: string; password: string }) => {
  if (!email || !password) {
    throw new Error('Email and password are required');
  }

  await resetLoginScope();
  const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
    email: await stationLoginEmail(email),
    password,
  });

  if (authError || !authData.user) {
    console.error('[Admin] Officer login failed:', authError);
    throw new Error(authError?.message || 'Invalid credentials');
  }

  // Log security action
  await logSecurityAction(
    'login',
    { email },
    authData.user.id,
    email,
    'auth',
    authData.user.id
  );

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select(`
      *,
      agencies (name, short_name),
      agency_stations:station_id (id, name, agency_id, address, latitude, longitude)
    `)
    .eq('id', authData.user.id)
    .single();

  if (profileError || !profile) {
    console.error('[Admin] Officer profile fetch failed:', profileError);
    await supabase.auth.signOut({ scope: 'local' });
    throw new Error(profileError?.message || 'Profile not found');
  }

  if (profile.account_disabled) { await supabase.auth.signOut({ scope: 'local' }); throw new Error('This account has been disabled. Use the current station account.'); }
  if (profile.role !== 'Desk Officer') {
    await supabase.auth.signOut({ scope: 'local' });
    throw new Error(`Access denied: only Desk Officer accounts can use this login`);
  }

  const stationAddress = profile.agency_stations?.address || '';
  const municipalities = ['Basud', 'Capalonga', 'Daet', 'Jose Panganiban', 'Labo', 'Mercedes', 'Paracale', 'San Lorenzo Ruiz', 'San Vicente', 'Santa Elena', 'Talisay', 'Vinzons'];
  let stationMunicipality = '';

  for (const muni of municipalities) {
    if (stationAddress.toLowerCase().includes(muni.toLowerCase())) {
      stationMunicipality = muni;
      break;
    }
  }

  if (!stationMunicipality && profile.agency_stations?.latitude && profile.agency_stations?.longitude) {
    const lat = parseFloat(profile.agency_stations.latitude);
    const lng = parseFloat(profile.agency_stations.longitude);
    const detectedMuni = getMunicipalityFromCoordinates(lat, lng);
    if (detectedMuni) {
      stationMunicipality = detectedMuni;
    }
  }

  return {
    ...profile,
    agencyShortName: profile.agencies?.short_name,
    stationName: profile.agency_stations?.name,
    stationAddress: stationAddress,
    stationMunicipality: stationMunicipality,
  };
});

const missingResponderAssignment = 'agency_id.is.null,station_id.is.null';

ipcMain.handle('users:getPendingResponderCount', async (event) => {
  await verifySettingsAdmin(event);
  const { count, error } = await supabase.from('profiles')
    .select('id', { count: 'exact', head: true })
    .eq('role', 'Field Officer')
    .eq('account_disabled', false)
    .or(missingResponderAssignment);
  if (error) throw error;
  return count ?? 0;
});

ipcMain.handle('users:getAll', async (event, filters: { role?: string; agency?: string; stationId?: number; search?: string; includeDisabled?: boolean; needsAssignment?: boolean } = {}) => {
  if (filters.needsAssignment) await verifySettingsAdmin(event);
  let query = supabase.from('profiles').select(`
    *,
    agencies (name, short_name),
    agency_stations:station_id (id, name, agency_id)
  `);

  if (!filters.includeDisabled || filters.needsAssignment) query = query.eq('account_disabled', false);
  if (filters.needsAssignment) {
    query = query.eq('role', 'Field Officer').or(missingResponderAssignment);
  } else if (filters.role) {
    query = query.eq('role', filters.role);
  }
  if (filters.agency) {
    query = query.eq('agency_id', filters.agency);
  }
  if (filters.stationId) {
    query = query.eq('station_id', filters.stationId);
  }
  if (filters.search) {
    query = query.or(`display_name.ilike.%${filters.search}%,email.ilike.%${filters.search}%`);
  }

  query = query.order('created_at', { ascending: false });

  const { data, error } = await query;
  if (error) throw error;
  return data || [];
});

ipcMain.handle('users:getById', async (_event, id: string) => {
  const { data, error } = await supabase
    .from('profiles')
    .select(`*, agencies (name, short_name), agency_stations:station_id (id, name, agency_id)`)
    .eq('id', id)
    .single();

  if (error) throw error;
  return data;
});

ipcMain.handle('users:getResponderActivity', async (_event, params: import('../shared/responderActivity').ResponderActivityRequest) => {
  const actorId = await resolveIntakeActor(params.actorId);
  const { data, error } = await supabase.rpc('get_responder_activity', {
    p_actor_id: actorId, p_responder_id: params.responderId,
    p_from: params.from || null, p_to: params.to || null,
    p_search: params.search?.slice(0, 100) || null, p_kind: params.kind || null,
    p_offset: Math.max(0, Math.trunc(params.offset || 0)),
  });
  if (error) throw new Error(error.message || 'Could not load responder activity.');
  return data;
});

ipcMain.handle('users:update', async (_event, { id, updates }: { id: string; updates: any }) => {
  // Calculate age from date_of_birth if provided
  const finalUpdates = { ...updates };

  if (updates.date_of_birth) {
    const today = new Date();
    const birthDate = new Date(updates.date_of_birth);
    let age = today.getFullYear() - birthDate.getFullYear();
    const monthDiff = today.getMonth() - birthDate.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
      age--;
    }
    finalUpdates.age = age;
  }

  const { error } = await supabase
    .from('profiles')
    .update(finalUpdates)
    .eq('id', id);

  if (error) throw error;
  cache.delete('users'); // Invalidate cache
  return { success: true };
});

ipcMain.handle('users:getAgencies', async () => {
  const cached = getCached<any>('agencies');
  if (cached) return cached;

  const { data, error } = await supabase
    .from('agencies')
    .select('*, agency_capabilities(capability_code)')
    .neq('short_name', 'pdrrmo')
    .order('name');

  if (error) throw error;
  const agencies = (data || []).map(({ agency_capabilities, ...agency }) => ({ ...agency, capabilities: (agency_capabilities || []).map((row: any) => row.capability_code) }));
  setCache('agencies', agencies);
  return agencies;
});

ipcMain.handle('agencies:getCapabilities', async () => {
  const { data, error } = await supabase.from('dispatch_capabilities').select('code, label').order('label');
  if (error) throw error;
  return data || [];
});

const normalizeAgencyInput = (value: unknown) => String(value || '').trim().replace(/\s+/g, ' ');
const normalizeAgencyCode = (value: unknown) => normalizeAgencyInput(value).toUpperCase();

ipcMain.handle('agencies:create', async (_event, agencyData: AgencyConfigurationInput) => {
  const name = normalizeAgencyInput(agencyData?.name);
  const shortName = normalizeAgencyCode(agencyData?.short_name);

  if (name.length < 3 || name.length > 120) throw new Error('Agency name must be 3 to 120 characters.');
  if (!/^[A-Z0-9-]{2,12}$/.test(shortName)) throw new Error('Agency code must be 2 to 12 letters, numbers, or hyphens.');

  const actorId = await resolveDispatchAuditProfileId();
  const { data, error } = await supabase.rpc('save_agency_configuration', {
    p_actor_id: actorId, p_name: name, p_code: shortName,
    p_auto_routing_enabled: agencyData.auto_routing_enabled ?? false,
    p_routing_role: agencyData.routing_role ?? 'both', p_report_template: agencyData.report_template ?? 'general',
    p_capabilities: agencyData.capabilities ?? [],
  });

  if (error) {
    if (error.code === '23505') throw new Error('An agency with that name or code already exists.');
    throw new Error(error.message || 'Failed to create agency.');
  }

  await logSecurityAction(
    'agency_created',
    { agency_id: data.id, name, short_name: shortName },
    undefined,
    undefined,
    'agency',
    String(data.id)
  );

  clearCache('agencies');
  clearCache('agencyStations');
  return data;
});

ipcMain.handle('agencies:update', async (_event, { id, updates }: { id: number; updates: AgencyConfigurationInput }) => {
  if (!Number.isInteger(id) || id <= 0) throw new Error('Invalid agency identifier.');

  const { data: currentAgency, error: currentError } = await supabase
    .from('agencies')
    .select('id, name, short_name')
    .eq('id', id)
    .single();
  if (currentError || !currentAgency) throw new Error('Agency not found.');

  const name = normalizeAgencyInput(updates?.name);
  const requestedCode = normalizeAgencyCode(updates?.short_name || currentAgency.short_name);
  if (name.length < 3 || name.length > 120) throw new Error('Agency name must be 3 to 120 characters.');
  if (requestedCode !== String(currentAgency.short_name).toUpperCase()) {
    throw new Error('Agency codes cannot be changed after creation because dispatch records depend on them.');
  }

  const actorId = await resolveDispatchAuditProfileId();
  const { error } = await supabase.rpc('save_agency_configuration', {
    p_actor_id: actorId, p_agency_id: id, p_name: name, p_code: requestedCode,
    p_auto_routing_enabled: updates.auto_routing_enabled ?? null,
    p_routing_role: updates.routing_role ?? null, p_report_template: updates.report_template ?? null,
    p_capabilities: updates.capabilities ?? null,
  });
  if (error) {
    if (error.code === '23505') throw new Error('An agency with that name already exists.');
    throw new Error(error.message || 'Failed to update agency.');
  }

  await logSecurityAction(
    'agency_updated',
    { agency_id: id, previous_name: currentAgency.name, ...updates },
    undefined,
    undefined,
    'agency',
    String(id)
  );

  clearCache('agencies');
  clearCache('agencyStations');
  return { success: true };
});

ipcMain.handle('agencies:delete', async (_event, id: number) => {
  if (!Number.isInteger(id) || id <= 0) throw new Error('Invalid agency identifier.');

  const { data: agency, error: agencyError } = await supabase
    .from('agencies')
    .select('id, name, short_name')
    .eq('id', id)
    .single();
  if (agencyError || !agency) throw new Error('Agency not found.');

  const [stationsResult, profilesResult, incidentsResult] = await Promise.all([
    supabase.from('agency_stations').select('id', { count: 'exact', head: true }).eq('agency_id', id),
    supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('agency_id', id),
    supabase.from('incident_agencies').select('id', { count: 'exact', head: true }).eq('agency_id', id),
  ]);

  const dependencies = [
    stationsResult.count ? `${stationsResult.count} station${stationsResult.count === 1 ? '' : 's'}` : '',
    profilesResult.count ? `${profilesResult.count} user${profilesResult.count === 1 ? '' : 's'}` : '',
    incidentsResult.count ? `${incidentsResult.count} incident record${incidentsResult.count === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  if (dependencies.length > 0) {
    throw new Error(`Cannot delete ${agency.short_name} while it has ${dependencies.join(', ')}. Reassign or remove those records first.`);
  }

  const { error } = await supabase.from('agencies').delete().eq('id', id);
  if (error) {
    if (error.code === '23503') {
      throw new Error('This agency is referenced by operational history and cannot be deleted. Edit its display name instead.');
    }
    throw new Error(error.message || 'Failed to delete agency.');
  }

  await logSecurityAction(
    'agency_deleted',
    { agency_id: id, name: agency.name, short_name: agency.short_name },
    undefined,
    undefined,
    'agency',
    String(id)
  );

  clearCache('agencies');
  clearCache('agencyStations');
  cache.delete('users');
  return { success: true };
});

// ============================================
// AGENCY STATIONS IPC HANDLERS
// ============================================

ipcMain.handle('stations:create', async (_event, stationData: any) => {
  const { data, error } = await supabase
    .from('agency_stations')
    .insert(stationData)
    .select()
    .single();

  if (error) throw error;

  // Log security action
  await logSecurityAction(
    'station_created',
    { station_id: data.id, name: stationData.name, agency_id: stationData.agency_id },
    undefined,
    undefined,
    'station',
    String(data.id)
  );

  clearCache('agencyStations');
  return data;
});

ipcMain.handle('stations:update', async (_event, { id, updates }: { id: number; updates: any }) => {
  const { error } = await supabase
    .from('agency_stations')
    .update(updates)
    .eq('id', id);

  if (error) throw error;

  // Log security action
  await logSecurityAction(
    'station_updated',
    { station_id: id, updates },
    undefined,
    undefined,
    'station',
    String(id)
  );

  clearCache('agencyStations');
  return { success: true };
});

ipcMain.handle('stations:delete', async (_event, id: number) => {
  const [resourcesResult, profilesResult, incidentsResult] = await Promise.all([
    supabase.from('agency_resources').select('id', { count: 'exact', head: true }).eq('station_id', id),
    supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('station_id', id),
    supabase.from('incidents').select('id', { count: 'exact', head: true }).eq('assigned_station_id', id),
  ]);
  const dependencies = [
    resourcesResult.count ? `${resourcesResult.count} resource${resourcesResult.count === 1 ? '' : 's'}` : '',
    profilesResult.count ? `${profilesResult.count} user${profilesResult.count === 1 ? '' : 's'}` : '',
    incidentsResult.count ? `${incidentsResult.count} incident record${incidentsResult.count === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  if (dependencies.length > 0) {
    throw new Error(`Cannot delete this station while it has ${dependencies.join(', ')}. Reassign those records first.`);
  }

  const { error } = await supabase
    .from('agency_stations')
    .delete()
    .eq('id', id);

  if (error) throw error;

  // Log security action
  await logSecurityAction(
    'station_deleted',
    { station_id: id },
    undefined,
    undefined,
    'station',
    String(id)
  );

  clearCache('agencyStations');
  return { success: true };
});

// ============================================
// RESOURCES IPC HANDLERS
// ============================================

ipcMain.handle('resources:getAll', async () => {
  const cached = getCached<any>('resources');
  if (cached) return cached;

  const { data, error } = await supabase
    .from('agency_resources')
    .select('*')
    .order('name');

  if (error) {
    console.error('[Admin] Failed to fetch resources:', error);
    return [];
  }

  setCache('resources', data || []);
  return data || [];
});

ipcMain.handle('resources:create', async (_event, resourceData: any) => {
  const { data, error } = await supabase
    .from('agency_resources')
    .insert(resourceData)
    .select()
    .single();

  if (error) throw error;

  // Log security action
  await logSecurityAction(
    'resource_created',
    { resource_id: data.id, name: resourceData.name, type: resourceData.type },
    undefined,
    undefined,
    'resource',
    String(data.id)
  );

  clearCache('resources');
  return data;
});

ipcMain.handle('resources:update', async (_event, { id, updates }: { id: number; updates: any }) => {
  const { error } = await supabase
    .from('agency_resources')
    .update(updates)
    .eq('id', id);

  if (error) throw error;

  // Log security action
  await logSecurityAction(
    'resource_updated',
    { resource_id: id, updates },
    undefined,
    undefined,
    'resource',
    String(id)
  );

  clearCache('resources');
  return { success: true };
});

ipcMain.handle('resources:delete', async (_event, id: number) => {
  const { data: resource, error: resourceError } = await supabase
    .from('agency_resources')
    .select('id, name, status')
    .eq('id', id)
    .single();
  if (resourceError || !resource) throw new Error('Resource not found.');
  if (resource.status !== 'available') {
    throw new Error(`Cannot delete ${resource.name} while it is ${resource.status}. Return it to available first.`);
  }

  const { count: reservationCount } = await supabase
    .from('resource_reservations')
    .select('id', { count: 'exact', head: true })
    .eq('resource_id', id)
    .eq('state', 'active');
  if (reservationCount) throw new Error('Cannot delete a resource with an active dispatch reservation.');

  const { error } = await supabase
    .from('agency_resources')
    .delete()
    .eq('id', id);

  if (error) throw error;

  // Log security action
  await logSecurityAction(
    'resource_deleted',
    { resource_id: id },
    undefined,
    undefined,
    'resource',
    String(id)
  );

  clearCache('resources');
  return { success: true };
});

// ============================================
// EXPORT & REPORTS IPC HANDLERS
// ============================================

ipcMain.handle('export:incidents', async (_event, { format, filters }: { format: 'csv' | 'json'; filters?: any }) => {
  let query = supabase.from('incidents').select('*');

  if (filters?.status) query = query.eq('status', filters.status);
  if (filters?.agency) query = query.eq('agency_type', filters.agency);
  if (filters?.stationId) query = query.eq('assigned_station_id', filters.stationId);
  if (filters?.dateFrom) query = query.gte('created_at', filters.dateFrom);
  if (filters?.dateTo) query = query.lte('created_at', filters.dateTo);

  query = query.order('created_at', { ascending: false });

  const { data, error } = await query;
  if (error) throw error;

  // Log security action
  await logSecurityAction(
    'incidents_exported',
    { format, filters, count: data?.length || 0 },
    undefined,
    undefined,
    'export',
    undefined
  );

  if (format === 'csv') {
    const headers = ['ID', 'Agency', 'Status', 'Description', 'Reporter', 'Location', 'Created At'];
    const rows = (data || []).map(i => [
      i.id,
      (i.agency_type?.toLowerCase() === 'pdrrmo' ? 'mdrrmo' : i.agency_type).toUpperCase(),
      i.status,
      `"${(i.description || '').replace(/"/g, '""')}"`,
      i.reporter_name,
      i.location_address || `${i.latitude},${i.longitude}`,
      i.created_at
    ]);
    return [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  }

  return JSON.stringify(data, null, 2);
});

ipcMain.handle('app:openExternal', async (_event, url: string) => {
  await shell.openExternal(url);
});

// ============================================
// SETTINGS IPC HANDLERS
// ============================================

import { promises as fsPromises } from 'fs';

// Settings file path
const SETTINGS_FILE = join(app.getPath('userData'), 'admin-settings.json');

// Default settings
const DEFAULT_SETTINGS = {
  notifications: { enabled: true, sound: true, desktop: true },
  display: { theme: 'light', compactMode: false },
};

// Ensure settings file exists
async function loadSettings() {
  try {
    if (existsSync(SETTINGS_FILE)) {
      const data = await fsPromises.readFile(SETTINGS_FILE, 'utf-8');
      return { ...DEFAULT_SETTINGS, ...JSON.parse(data) };
    }
  } catch (error) {
    console.error('Failed to load settings:', error);
  }
  return DEFAULT_SETTINGS;
}

ipcMain.handle('settings:get', async () => {
  return await loadSettings();
});

ipcMain.handle('settings:update', async (_event, settings) => {
  try {
    await fsPromises.writeFile(SETTINGS_FILE, JSON.stringify(settings, null, 2));
    console.log('[Admin] Settings saved to:', SETTINGS_FILE);

    // Notify windows of update if needed
    if (mainWindow) {
      mainWindow.webContents.send('settings-updated', settings);
    }

    // Log security action
    await logSecurityAction(
      'settings_updated',
      { settings },
      undefined,
      undefined,
      'settings',
      undefined
    );

    return { success: true };
  } catch (error) {
    console.error('[Admin] Failed to save settings:', error);
    throw error;
  }
});

// ============================================
// REPORT EXPORT IPC HANDLERS
// ============================================

registerPdfExportHandlers({ app, BrowserWindow, dialog, ipcMain, shell });
registerMdrrmoTallyHandlers({ app, BrowserWindow, dialog, ipcMain, shell, client: supabase, getClient: getAuthorizedReportClient });
registerReportStudio({ app, BrowserWindow, dialog, ipcMain, client: supabase, getClient: getAuthorizedReportClient });

// ============================================
// OFFICERS IPC HANDLERS
// ============================================

ipcMain.handle('officers:getByAgency', async (_event, agencyType: string) => {
  const { data: session } = await supabase.auth.getSession();
  const actor = session.session?.user.id || await resolveDispatchAuditProfileId();
  const { data, error } = await supabase.rpc('get_dispatch_responders', {
    p_agency_type: agencyType, p_actor_id: actor,
  });
  if (error) throw new Error(`Could not load station responders: ${error.message}`);
  return data || [];
});

// ============================================
// FINAL REPORTS IPC HANDLERS
// ============================================

ipcMain.handle('finalReports:create', async (_event, { incidentId, reportDetails, completedBy }: { incidentId: string; reportDetails: any; completedBy: string }) => {
  try {
    const publisherId = await requireFinalReportActor(supabase, incidentId, 'publish');
    const report = await publishReviewedFinalReport(supabase,
      { incidentId, reportDetails, publisherId }, stablePublishOperationId);
    clearCache('stats');
    clearCache('resources');
    return report;
  } catch (error: any) {
    console.error('[Admin] Failed to create final report:', error);
    throw new Error(error.message || 'Failed to publish final report');
  }
});

ipcMain.handle('finalReports:get', async (_event, incidentId: string) => {
  try {
    const { data, error } = await supabase
      .from('final_reports')
      .select('*')
      .eq('incident_id', incidentId)
      .single();

    if (error && error.code !== 'PGRST116') throw error; // PGRST116 = no rows
    if (!data) return null;
    const { data: versions, error: historyError } = await supabase.from('final_report_versions')
      .select('publication_version,publish_operation_id,published_at,report')
      .eq('incident_id', incidentId).order('publication_version', { ascending: false });
    if (historyError) console.warn('[Admin] Published report history unavailable:', historyError.code);
    const reports = [data, ...(versions || []).map(version => version.report || {})];
    const publisherIds = [...new Set(reports.map(report => report.completed_by_user_id).filter(Boolean))];
    const publisherNames = new Map<string, string>();
    if (publisherIds.length) {
      const { data: publishers } = await supabase.from('profiles').select('id,display_name').in('id', publisherIds);
      for (const publisher of publishers || []) publisherNames.set(publisher.id, publisher.display_name);
    }
    const attributed = (report: any) => withFinalReportAttribution({ ...report,
      completed_by_name: publisherNames.get(report.completed_by_user_id) || null });
    return { ...attributed(data),
      publication_versions: (versions || []).map(version => ({ ...version, report: attributed(version.report || {}) })),
      publication_history_available: !historyError };
  } catch (error) {
    console.error('[Admin] Failed to get final report:', error);
    return null;
  }
});

ipcMain.handle('unitReports:getByIncident', async (_event, incidentId: string) => {
  try {
    const { data, error } = await supabase
      .from('unit_reports')
      .select('*, profiles!unit_reports_responder_id_fkey(display_name, email)')
      .eq('incident_id', incidentId)
      .order('created_at', { ascending: false });

    if (error) throw error;
    return data || [];
  } catch (error) {
    console.error('[Admin] Failed to get unit reports:', error);
    return [];
  }
});

// ============================================
// NOTIFICATIONS
// ============================================

async function getAdminNotificationPage(userId: string, offset = 0, limit = 50, search?: string, unreadOnly = false) {
  const actorId = await resolveDispatchAuditProfileId(userId);
  const { data, error } = await supabase.rpc('get_admin_notification_page', {
    p_actor_id: actorId, p_offset: offset, p_limit: limit, p_search: search?.trim() || null, p_unread_only: unreadOnly,
  });
  if (error) throw new Error(error.message);
  return data;
}

ipcMain.handle('notifications:getByUser', async (_event, userId: string) =>
  (await getAdminNotificationPage(userId)).data);

ipcMain.handle('notifications:getPage', async (_event, params: { userId: string; offset?: number; limit?: number; search?: string; unreadOnly?: boolean }) =>
  getAdminNotificationPage(params.userId, params.offset, params.limit, params.search, Boolean(params.unreadOnly)));

ipcMain.handle('notifications:markAsRead', async (_event, notificationId: number, userId?: string) => {
  const { data, error } = await supabase.rpc('mark_admin_notifications_read', {
    p_actor_id: await resolveDispatchAuditProfileId(userId), p_event_id: notificationId,
  });
  if (error) throw new Error(error.message);
  return data;
});

ipcMain.handle('notifications:markIncidentRead', async (_event, incidentId: string, userId: string) => {
  const { error } = await supabase.rpc('mark_admin_incident_notifications_read', {
    p_actor_id: await resolveDispatchAuditProfileId(userId), p_incident_id: incidentId,
  });
  if (error) throw new Error(error.message);
});

ipcMain.handle('notifications:markAllAsRead', async (_event, userId: string) => {
  const { data, error } = await supabase.rpc('mark_admin_notifications_read', {
    p_actor_id: await resolveDispatchAuditProfileId(userId), p_event_id: null,
  });
  if (error) throw new Error(error.message);
  return data;
});

ipcMain.handle('notifications:getUnreadCount', async (_event, userId: string) =>
  (await getAdminNotificationPage(userId, 0, 1)).unreadCount);

ipcMain.handle('notifications:playSound', (event) => {
  if (event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame && !switchingDemoDataset) {
    shell.beep();
  }
});

// ============================================
// FINAL REPORT DRAFTS
// ============================================

interface DraftSaveParams {
  incidentId: string;
  agencyType: string;
  draftDetails: any;
  status?: 'draft' | 'ready_for_review';
  authorId?: string;
}

ipcMain.handle('finalReportDrafts:get', async (_event, incidentId: string) => {
  try {
    const { data, error } = await supabase
      .from('final_report_drafts')
      .select('*, profiles!final_report_drafts_author_id_fkey(display_name, email)')
      .eq('incident_id', incidentId)
      .single();

    if (error && error.code !== 'PGRST116') throw error; // PGRST116 = no rows
    return data || null;
  } catch (error) {
    console.error('[Admin] Failed to get draft:', error);
    return null;
  }
});

ipcMain.handle('finalReportDrafts:save', async (_event, params: DraftSaveParams & { expectedRevision?: number }) => {
  const { incidentId, agencyType, draftDetails, status = 'draft', authorId } = params;
  try {
    const actorId = await requireFinalReportActor(supabase, incidentId, status === 'ready_for_review' ? 'review' : 'prepare');
    const { data, error } = await supabase.rpc('save_final_report_draft', {
      p_incident_id: incidentId,
      p_agency_type: agencyType.toLowerCase(),
      p_draft_details: draftDetails,
      p_status: status,
      p_author_id: actorId,
      p_expected_revision: params.expectedRevision ?? 0,
    });
    if (error) throw error;
    const draft = Array.isArray(data) ? data[0] : data;
    if (!draft) throw new Error('Draft save returned no row.');
    return { success: true, draft };
  } catch (error: any) {
    console.error('[Admin] Failed to save draft:', error);
    throw new Error(error.message || 'Failed to save draft');
  }
});

ipcMain.handle('finalReportDrafts:promote', async (_event, params: {
  incidentId: string; authorId?: string; expectedRevision: number; overrideReason?: string;
}) => {
  try {
    const publisherId = await requireFinalReportActor(supabase, params.incidentId, 'publish');
    const { data, error } = await supabase.rpc('publish_final_report', {
      p_incident_id: params.incidentId,
      p_expected_revision: params.expectedRevision,
      p_operation_id: stablePublishOperationId(params.incidentId, params.expectedRevision, publisherId),
      p_publisher_id: publisherId,
      p_override_reason: params.overrideReason ?? null,
    });
    if (error) {
      if (error.message?.includes('lead_report_required')) {
        throw new Error('Cannot publish yet. The assigned lead officer must submit the field report. Your draft is saved.');
      }
      throw error;
    }
    clearCache('stats');
    clearCache('resources');
    if (!data?.id) throw new Error('Publication was not confirmed. Your working draft is saved.');
    return { success: true, report: data };
  } catch (error: any) {
    console.error('[Admin] Failed to promote draft:', error);
    throw new Error(error.message || 'Failed to publish final report');
  }
});

ipcMain.handle('finalReportDrafts:delete', async (_event, incidentId: string, expectedRevision: number) => {
  try {
    const actorId = await requireFinalReportActor(supabase, incidentId, 'prepare');
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw new Error('Reload the current draft before deleting it.');
    const { data, error } = await supabase.rpc('delete_final_report_draft', {
      p_incident_id: incidentId, p_expected_revision: expectedRevision, p_actor_id: actorId,
    });

    if (error) throw error;
    if (data !== true) throw new Error('Draft deletion was not confirmed. Reload the report.');
    return { success: true };
  } catch (error: any) {
    console.error('[Admin] Failed to delete draft:', error);
    throw new Error(error.message || 'Failed to delete draft');
  }
});

ipcMain.handle('finalReportDrafts:list', async (_event, filters?: { agencyType?: string; status?: string; stationId?: number }) => {
  try {
    let query = supabase
      .from('final_report_drafts')
      .select(`
        *,
        incidents!inner(id, agency_type, description, location_address, assigned_station_id, status),
        profiles!final_report_drafts_author_id_fkey(display_name, email)
      `)
      .order('updated_at', { ascending: false });

    if (filters?.agencyType) {
      query = query.eq('agency_type', filters.agencyType.toLowerCase());
    }
    if (filters?.status) {
      query = query.eq('status', filters.status);
    }
    if (filters?.stationId) {
      query = query.eq('incidents.assigned_station_id', filters.stationId);
    }

    const { data, error } = await query;

    if (error) throw error;
    return data || [];
  } catch (error) {
    console.error('[Admin] Failed to list drafts:', error);
    return [];
  }
});

// ============================================
// MEDIA UPLOAD
// ============================================

ipcMain.handle('media:upload', async (_event, { incidentId, filePath, fileName, mediaType }: { incidentId: string; filePath: string; fileName: string; mediaType: 'photo' | 'video' }) => {
  try {
    // Check if incident is already terminal
    const { data: statusCheck } = await supabase.from('incidents').select('status').eq('id', incidentId).single();
    if (statusCheck?.status === 'closed' || statusCheck?.status === 'resolved') {
      throw new Error(`incident_is_locked: Cannot upload media for incident that is already ${statusCheck.status}.`);
    }

    const fs = await import('fs');
    const path = await import('path');

    // Read file as buffer
    const fileBuffer = fs.readFileSync(filePath);

    // Generate unique storage path
    const ext = path.extname(fileName).toLowerCase();
    const timestamp = Date.now();
    const storagePath = `incidents/${incidentId}/${timestamp}_${fileName}`;

    // Upload to Supabase Storage
    const { data: uploadData, error: uploadError } = await supabase.storage
      .from('incident-media')
      .upload(storagePath, fileBuffer, {
        contentType: mediaType === 'video' ? 'video/mp4' : 'image/jpeg',
        upsert: false
      });

    if (uploadError) {
      console.error('[Admin] Storage upload error:', uploadError);
      throw new Error(uploadError.message || 'Failed to upload file to storage');
    }

    // Get public URL
    const { data: urlData } = supabase.storage
      .from('incident-media')
      .getPublicUrl(storagePath);

    const publicUrl = urlData?.publicUrl;

    // Insert into media table
    const { data: mediaRecord, error: mediaError } = await supabase
      .from('media')
      .insert({
        incident_id: incidentId,
        storage_path: storagePath,
        media_type: mediaType,
        uploaded_at: new Date().toISOString()
      })
      .select()
      .single();

    if (mediaError) {
      console.error('[Admin] Media record insert error:', mediaError);
      // Don't throw - file is uploaded, just log the error
    }

    // Also append to incidents.media_urls array for backward compatibility
    const { data: incident } = await supabase
      .from('incidents')
      .select('media_urls')
      .eq('id', incidentId)
      .single();

    const currentUrls = incident?.media_urls || [];
    const updatedUrls = Array.isArray(currentUrls) ? [...currentUrls, publicUrl] : [publicUrl];

    await supabase
      .from('incidents')
      .update({ media_urls: updatedUrls })
      .eq('id', incidentId);

    console.log(`[Admin] Media uploaded: ${storagePath}`);

    // Log security action
    await logSecurityAction(
      'media_uploaded',
      { incident_id: incidentId, media_type: mediaType, file_name: fileName, media_id: mediaRecord?.id },
      undefined,
      undefined,
      'media',
      String(mediaRecord?.id || storagePath)
    );

    return {
      success: true,
      storagePath,
      publicUrl,
      mediaId: mediaRecord?.id
    };
  } catch (error: any) {
    console.error('[Admin] Media upload failed:', error);
    throw new Error(error.message || 'Failed to upload media');
  }
});

ipcMain.handle('media:getByIncident', async (_event, incidentId: string) => {
  try {
    const { data, error } = await supabase
      .from('media')
      .select('*')
      .eq('incident_id', incidentId)
      .order('uploaded_at', { ascending: false });

    if (error) throw error;

    // Get public URLs for each media item
    const mediaWithUrls = (data || []).map(item => {
      const { data: urlData } = supabase.storage
        .from('incident-media')
        .getPublicUrl(item.storage_path);
      return {
        ...item,
        publicUrl: urlData?.publicUrl
      };
    });

    return mediaWithUrls;
  } catch (error) {
    console.error('[Admin] Failed to get media:', error);
    return [];
  }
});

ipcMain.handle('media:delete', async (_event, { mediaId, storagePath }: { mediaId: number; storagePath: string }) => {
  try {
    // Delete from storage
    const { error: storageError } = await supabase.storage
      .from('incident-media')
      .remove([storagePath]);

    if (storageError) {
      console.error('[Admin] Storage delete error:', storageError);
    }

    // Delete from media table
    const { error: dbError } = await supabase
      .from('media')
      .delete()
      .eq('id', mediaId);

    if (dbError) throw dbError;

    // Log security action
    await logSecurityAction(
      'media_deleted',
      { media_id: mediaId, storage_path: storagePath },
      undefined,
      undefined,
      'media',
      String(mediaId)
    );

    return { success: true };
  } catch (error: any) {
    console.error('[Admin] Media delete failed:', error);
    throw new Error(error.message || 'Failed to delete media');
  }
});

ipcMain.handle('dialog:openFile', async (_event, options?: { filters?: any[] }) => {
  try {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: options?.filters || [
        { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp'] },
        { name: 'Videos', extensions: ['mp4', 'mov', 'avi', 'mkv'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });

    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { canceled: true };
    }

    return {
      canceled: false,
      filePath: result.filePaths[0]
    };
  } catch (error) {
    console.error('[Admin] File dialog error:', error);
    return { canceled: true, error: 'Failed to open file dialog' };
  }
});

// ============================================
// SECURITY LOGGING
// ============================================

interface LogSecurityParams {
  action: string;
  details: any;
  userId?: string;
  userEmail?: string;
  entityType?: string;
  entityId?: string;
}

async function logSecurityAction(
  action: string,
  details: any,
  userId?: string,
  userEmail?: string,
  entityType?: string,
  entityId?: string,
  client = supabase
): Promise<boolean> {
  try {
    const { error } = await client
      .from('security_logs')
      .insert({
        user_id: userId || null,
        user_email: userEmail || null,
        action,
        details,
        entity_type: entityType || null,
        entity_id: entityId || null,
        ip_address: 'admin-app',
        created_at: new Date().toISOString()
      });

    if (error) {
      throw error;
    }

    console.log(`[Security] Logged action: ${action}`);
    return true;
  } catch (error) {
    console.error('[Security] Failed to log action:', error);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Profile validation helpers (admin PIN logins use generated UUIDs that
// are NOT in the profiles table, so FK-constrained columns must fall back
// to NULL and notification queries must fall back to "all recipients".)
// ---------------------------------------------------------------------------

async function resolveValidProfileId(userId?: string): Promise<string | null> {
  if (!userId) return null;
  const { data } = await supabase.from('profiles').select('id').eq('id', userId).single();
  return data ? userId : null;
}

const PIN_ADMIN_PROFILE_EMAIL = 'pin-admin@system.ireport.local';
// The deployed profiles_role_check predates the PIN admin and does not yet
// include Admin. Chief is the highest dispatch role accepted by both schemas.
const PIN_ADMIN_AUDIT_ROLE = 'Chief';
const DISPATCH_AUDIT_ROLES = new Set(['Admin', 'Chief', 'Desk Officer']);

async function resolvePinAdminProfileId(): Promise<string> {
  const findPinAdminProfile = async () => {
    const { data, error } = await supabase
      .from('profiles')
      .select('id, role')
      .eq('email', PIN_ADMIN_PROFILE_EMAIL)
      .maybeSingle();
    if (error) throw error;
    return data;
  };

  const existingProfile = await findPinAdminProfile();
  if (existingProfile) {
    if (!['Admin', PIN_ADMIN_AUDIT_ROLE].includes(existingProfile.role)) {
      throw new Error('The PIN-admin audit profile does not have an authorized dispatch role.');
    }
    return existingProfile.id;
  }

  const { data: authData, error: authError } = await supabase.auth.admin.createUser({
    email: PIN_ADMIN_PROFILE_EMAIL,
    password: `${randomUUID()}Aa1!`,
    email_confirm: true,
    user_metadata: {
      full_name: 'Admin (PIN)',
      role: PIN_ADMIN_AUDIT_ROLE,
      account_type: 'pin_admin_audit',
    },
  });
  let auditAuthUser = authData.user;
  const createdAuthUser = Boolean(auditAuthUser && !authError);

  if (authError || !auditAuthUser) {
    // Another app instance may have provisioned the identity concurrently.
    const concurrentlyCreatedProfile = await findPinAdminProfile();
    if (concurrentlyCreatedProfile && ['Admin', PIN_ADMIN_AUDIT_ROLE].includes(concurrentlyCreatedProfile.role)) {
      return concurrentlyCreatedProfile.id;
    }

    // Recover an auth row left behind by an earlier failed profile insert.
    const { data: usersData, error: usersError } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
    auditAuthUser = usersData?.users.find((user) => user.email?.toLowerCase() === PIN_ADMIN_PROFILE_EMAIL) || null;
    if (usersError || !auditAuthUser) {
      throw new Error(`Unable to provision the PIN-admin audit profile: ${authError?.message || usersError?.message || 'Auth user creation failed'}`);
    }
  }

  const { error: profileError } = await supabase.from('profiles').upsert({
    id: auditAuthUser.id,
    display_name: 'Admin (PIN)',
    email: PIN_ADMIN_PROFILE_EMAIL,
    role: PIN_ADMIN_AUDIT_ROLE,
    agency_id: null,
    station_id: null,
    created_at: new Date().toISOString(),
  }, { onConflict: 'id' });

  if (profileError) {
    if (createdAuthUser) await supabase.auth.admin.deleteUser(auditAuthUser.id);
    throw new Error(`Unable to create the PIN-admin audit profile: ${profileError.message}`);
  }

  return auditAuthUser.id;
}

/**
 * Resolve the actor used by dispatch audit/approval RPCs.
 *
 * Supabase requires a real profiles row for these records, but the desktop
 * PIN login intentionally has no Supabase session and the renderer assigns it
 * a generated UUID. Reuse the dedicated PIN-admin audit profile for that local
 * identity instead of treating the generated UUID as a real reviewer.
 */
async function resolveDispatchAuditProfileId(userId?: string): Promise<string> {
  const validProfileId = await resolveValidProfileId(userId);
  if (validProfileId) {
    const { data: profile, error } = await supabase
      .from('profiles')
      .select('id, role')
      .eq('id', validProfileId)
      .single();
    if (error || !profile || !DISPATCH_AUDIT_ROLES.has(profile.role)) {
      throw new Error('A verified dispatch reviewer is required.');
    }
    return validProfileId;
  }

  const pinAdminProfileId = await resolvePinAdminProfileId();
  console.warn('[Admin] Using the dedicated PIN-admin profile for dispatch audit.');
  return pinAdminProfileId;
}

function stablePublishOperationId(incidentId: string, revision: number, publisherId: string): string {
  const hex = createHash('sha256')
    .update(`final-report:${incidentId}:${revision}:${publisherId}`)
    .digest('hex')
    .slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function isAdminGeneratedId(userId?: string): Promise<boolean> {
  if (!userId) return true; // No userId => legacy admin mode, treat as admin
  const { data } = await supabase.from('profiles').select('id').eq('id', userId).single();
  return !data; // If UUID is NOT in profiles, it's an admin-generated ID
}

ipcMain.handle('security:log', async (_event, params: LogSecurityParams) => {
  const success = await logSecurityAction(
    params.action,
    params.details,
    params.userId,
    params.userEmail,
    params.entityType,
    params.entityId
  );
  return { success };
});

ipcMain.handle('security:getLogs', async (_event, filters: { limit?: number; action?: string } = {}) => {
  try {
    let query = supabase
      .from('security_logs')
      .select('*')
      .order('created_at', { ascending: false });

    if (filters.action) {
      query = query.eq('action', filters.action);
    }
    if (filters.limit) {
      query = query.limit(filters.limit);
    } else {
      query = query.limit(100);
    }

    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  } catch (error) {
    console.error('[Admin] Failed to get security logs:', error);
    return [];
  }
});

interface ActivityLogFilters {
  fromDate?: string;
  toDate?: string;
  entityType?: string;
  action?: string;
  userEmail?: string;
  search?: string;
  offset?: number;
  limit?: number;
}

ipcMain.handle('security:getActivityLogs', async (_event, filters: ActivityLogFilters = {}) => {
  try {
    let query = supabase
      .from('security_logs')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false });

    if (filters.fromDate) {
      query = query.gte('created_at', `${filters.fromDate}T00:00:00+08:00`);
    }
    if (filters.toDate) {
      const endDate = new Date(`${filters.toDate}T00:00:00.000Z`);
      endDate.setUTCDate(endDate.getUTCDate() + 1);
      query = query.lt('created_at', `${endDate.toISOString().slice(0, 10)}T00:00:00+08:00`);
    }
    if (filters.entityType) {
      query = query.eq('entity_type', filters.entityType);
    }
    if (filters.action) {
      query = query.eq('action', filters.action);
    }
    if (filters.userEmail) {
      query = query.ilike('user_email', `%${filters.userEmail}%`);
    }
    if (filters.search) {
      query = query.or(`action.ilike.%${filters.search}%,details::text.ilike.%${filters.search}%,user_email.ilike.%${filters.search}%`);
    }

    const offset = filters.offset || 0;
    const limit = Math.min(filters.limit || 50, 100);
    query = query.range(offset, offset + limit - 1);

    const { data, error, count } = await query;
    if (error) throw error;
    const actorIds = [...new Set((data || []).map(log => log.user_id).filter(Boolean))];
    const actors = actorIds.length ? await supabase.from('profiles').select('id, display_name, email').in('id', actorIds) : { data: [], error: null };
    if (actors.error) throw actors.error;
    const actorNames = new Map((actors.data || []).map(actor => [actor.id, actor.display_name || actor.email]));
    return { data: (data || []).map(log => ({ ...log, user_label: actorNames.get(log.user_id) || log.user_email ||
      (log.details?.system_event === true ? 'System' : log.user_id ? 'Account unavailable' : 'Actor not recorded') })), total: count || 0 };
  } catch (error) {
    console.error('[Admin] Failed to get activity logs:', error);
    throw error;
  }
});

// ============================================
// USER/OFFICER CREATION
// ============================================

ipcMain.handle('users:create', async (event, userData: {
  email: string;
  password: string;
  displayName: string;
  role: string;
  agencyId?: number;
  stationId?: number;
  phoneNumber?: string;
  dateOfBirth?: string;
}) => {
  try {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Officer accounts can only be created from the main dashboard.');
    }

    const generation = authGeneration;
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;

    let actorId: string;
    let actorEmail: string | undefined;
    let isAdmin: boolean;
    let agencyId = userData.agencyId;
    let stationId = userData.stationId;

    if (sessionData.session) {
      const { data: auth, error: authError } = await supabase.auth.getUser(sessionData.session.access_token);
      if (authError || !auth.user || auth.user.id !== sessionData.session.user.id) {
        throw new Error('Your sign-in session could not be verified. Sign in again and retry.');
      }
      const { data: actor, error: profileError } = await supabase
        .from('profiles').select('role, agency_id, station_id, account_disabled')
        .eq('id', auth.user.id).single();
      if (profileError || !actor || actor.account_disabled || !DISPATCH_AUDIT_ROLES.has(actor.role)) {
        throw new Error('An active Admin, Chief, or Desk Officer account is required to create officers.');
      }
      actorId = auth.user.id;
      actorEmail = auth.user.email;
      isAdmin = actor.role === 'Admin';
      if (!isAdmin) {
        if (!actor.agency_id || !actor.station_id) {
          throw new Error('Your account needs an agency and station assignment before you can add an officer.');
        }
        if ((agencyId != null && agencyId !== actor.agency_id) ||
            (stationId != null && stationId !== actor.station_id)) {
          throw new Error('You can only add an officer to your assigned station.');
        }
        agencyId = actor.agency_id;
        stationId = actor.station_id;
      }
    } else {
      if (!pinAdminActive) throw new Error('Sign in before creating an officer.');
      isAdmin = true;
      actorId = await resolvePinAdminProfileId();
      actorEmail = PIN_ADMIN_PROFILE_EMAIL;
    }

    const role = userData.role;
    if (isAdmin ? !['Chief', 'Desk Officer', 'Field Officer'].includes(role) : role !== 'Field Officer') {
      throw new Error(isAdmin ? 'Select a valid officer role.' : 'Station staff can only create Field Officer accounts.');
    }
    if (agencyId == null || !Number.isSafeInteger(agencyId) || agencyId <= 0 ||
        stationId == null || !Number.isSafeInteger(stationId) || stationId <= 0) {
      throw new Error('A valid agency and station are required for officer accounts.');
    }

    const email = userData.email.trim().toLowerCase();
    const displayName = userData.displayName.trim();
    if (!displayName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || userData.password.length < 8) {
      throw new Error('Provide a full name, valid email address, and password of at least 8 characters.');
    }

    let age: number | null = null;
    if (userData.dateOfBirth) {
      const birthDate = new Date(userData.dateOfBirth + 'T00:00:00');
      if (Number.isNaN(birthDate.getTime())) throw new Error('Provide a valid date of birth.');
      const today = new Date();
      age = today.getFullYear() - birthDate.getFullYear();
      const monthDiff = today.getMonth() - birthDate.getMonth();
      if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) age--;
      if (age < 18 || age > 100) throw new Error('Provide a valid date of birth for an officer aged 18 to 100.');
    }

    // Keep provisioning separate from the interactive client. Its user JWT
    // would otherwise override the existing service key on profile writes.
    const provisioning = createClient(supabaseUrl, supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: fetch as any },
    });

    const { data: station, error: stationError } = await provisioning
      .from('agency_stations').select('agency_id').eq('id', stationId).maybeSingle();
    if (stationError) throw stationError;
    if (!station || station.agency_id !== agencyId) {
      throw new Error('The selected station does not belong to the selected agency.');
    }

    const { data: existingProfile, error: existingError } = await provisioning
      .from('profiles').select('id').eq('email', email).maybeSingle();
    if (existingError) throw existingError;
    if (existingProfile) throw new Error('This email is already registered. Please use a different email.');
    if (generation !== authGeneration) throw new Error('Your sign-in session changed. Sign in again and retry.');

    const { data: authData, error: authError } = await provisioning.auth.admin.createUser({
      email,
      password: userData.password,
      email_confirm: true,
      user_metadata: { full_name: displayName, role },
    });
    if (authError?.code === 'email_exists' || authError?.code === 'user_already_exists' ||
        authError?.message?.includes('already been registered')) {
      throw new Error('This email is already registered. Please use a different email.');
    }
    if (authError) throw authError;
    if (!authData.user) throw new Error('Failed to create the officer account.');

    const userId = authData.user.id;
    const { error: profileError } = await provisioning.from('profiles').upsert({
      id: userId,
      display_name: displayName,
      email,
      role,
      agency_id: agencyId,
      station_id: stationId,
      phone_number: userData.phoneNumber?.trim() || null,
      date_of_birth: userData.dateOfBirth || null,
      age,
    }, { onConflict: 'id' });

    if (profileError) {
      const { error: rollbackError } = await provisioning.auth.admin.deleteUser(userId);
      if (rollbackError) {
        console.error('[Admin] Could not roll back officer provisioning:', { userId, profileError, rollbackError });
        throw new Error('The officer profile could not be saved and cleanup failed. Contact the system Admin before retrying.');
      }
      throw profileError;
    }

    await logSecurityAction('user_created', { new_user_id: userId, email, role, station_id: stationId },
      actorId, actorEmail, 'user', userId, provisioning);
    clearCache('users');
    return { success: true, userId };
  } catch (error: any) {
    console.error('[Admin] Failed to create user:', error);
    throw new Error(error.message || 'Failed to create user');
  }
});

async function verifySettingsAdmin(event: IpcMainInvokeEvent): Promise<string | undefined> {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (data.session?.user) {
    const { data: profile, error: profileError } = await supabase.from('profiles')
      .select('id, role, email').eq('id', data.session.user.id).single();
    if (profileError || !profile || (profile.role !== 'Admin' && profile.email !== PIN_ADMIN_PROFILE_EMAIL)) {
      throw new Error('Only the Admin can manage availability and delete accounts.');
    }
    return profile.id;
  }
  // PIN authentication is local in this app. Check the invoking window's existing login.
  const isPinAdmin = await event.sender.executeJavaScript(`(() => {
    try { return localStorage.getItem('ireport_admin_auth') === 'true' &&
      JSON.parse(localStorage.getItem('ireport_admin_current_user') || '{}').role === 'Admin'; }
    catch { return false; }
  })()`);
  if (!isPinAdmin) throw new Error('Sign in as Admin to use these settings.');
}

async function requireSettingsAdmin(event: IpcMainInvokeEvent): Promise<string> {
  return (await verifySettingsAdmin(event)) ?? resolvePinAdminProfileId();
}

ipcMain.handle('officers:availabilityResetInfo', async (event) => {
  const { data, error } = await supabase.rpc('get_officer_availability_reset', {
    p_actor_id: await requireSettingsAdmin(event),
  });
  if (error) throw new Error(error.message);
  return data;
});
ipcMain.handle('officers:resetAvailability', async (event) => {
  const actorId = await requireSettingsAdmin(event);
  const { data, error } = await supabase.rpc('reset_officer_availability', { p_actor_id: actorId });
  if (error) throw new Error(error.message);
  clearAllCaches();
  await logSecurityAction('officer_availability_reset', { reset_id: data?.id, count: data?.count }, actorId);
  return data;
});
ipcMain.handle('officers:resetAssignments', async (event) => {
  const actorId = await requireSettingsAdmin(event);
  const { data, error } = await supabase.rpc('reset_officer_assignments', { p_actor_id: actorId });
  if (error) throw new Error(error.message);
  clearAllCaches();
  await logSecurityAction('officer_assignments_reset', { reset_id: data?.id, count: data?.count, assignments: data?.assignments }, actorId);
  return data;
});
ipcMain.handle('officers:revertAvailability', async (event, resetId: string) => {
  const actorId = await requireSettingsAdmin(event);
  const { data, error } = await supabase.rpc('revert_officer_availability', { p_actor_id: actorId, p_reset_id: resetId });
  if (error) throw new Error(error.message);
  clearAllCaches();
  await logSecurityAction('officer_availability_reverted', { reset_id: resetId, ...data }, actorId);
  return data;
});

ipcMain.handle('users:delete', async (event, userId: string) => {
  try {
    const actorId = await requireSettingsAdmin(event);
    const { error: checkError } = await supabase.rpc('check_account_deletion', { p_actor_id: actorId, p_user_id: userId });
    if (checkError) throw new Error(checkError.message);
    const { data: userData } = await supabase
      .from('profiles')
      .select('email')
      .eq('id', userId)
      .single();

    const { error: deleteError } = await supabase.auth.admin.deleteUser(userId);
    if (deleteError) throw new Error(deleteError.message.includes('Database error')
      ? 'This account is still referenced by database records and cannot be deleted.' : deleteError.message);

    await logSecurityAction(
      'user_deleted',
      { deleted_user_id: userId, deleted_email: userData?.email },
      actorId,
      undefined,
      'user',
      userId
    );
    clearAllCaches();
    return { success: true };
  } catch (error: any) {
    console.error('[Admin] Failed to delete user:', error);
    throw new Error(error.message || 'Failed to delete user');
  }
});
ipcMain.handle('users:resetPassword', async (_event, { userId, newPassword }: { userId: string; newPassword: string }) => {
  try {
    const { error } = await supabase.auth.admin.updateUserById(userId, {
      password: newPassword
    });
    if (error) throw error;

    // Get user email before logging
    const { data: userData } = await supabase
      .from('profiles')
      .select('email')
      .eq('id', userId)
      .single();

    await logSecurityAction(
      'password_reset',
      { user_id: userId },
      userId,
      userData?.email,
      'user',
      userId
    );
    return { success: true };
  } catch (error: any) {
    console.error('[Admin] Failed to reset password:', error);
    throw new Error(error.message || 'Failed to reset password');
  }
});

// ============================================
// INCIDENT AGENCIES (Multi-Agency Coordination)
// ============================================

ipcMain.handle('incidentAgencies:get', async (_event, incidentId: string) => {
  try {
    const { data, error } = await supabase
      .from('incident_agencies')
      .select(`
        *,
        agencies:agency_id (id, name, short_name)
      `)
      .eq('incident_id', incidentId)
      .order('created_at', { ascending: true });

    if (error) throw error;
    return data || [];
  } catch (error: any) {
    console.error('[Admin] Failed to get incident agencies:', error);
    throw new Error(error.message || 'Failed to get incident agencies');
  }
});

ipcMain.handle('incidentAgencies:add', async (_event, { incidentId, agencyId, role }: { incidentId: string; agencyId: number; role: 'primary' | 'lead' | 'supporting' }) => {
  try {
    const now = new Date().toISOString();

    // Check if this agency is already added to this incident
    const { data: existing } = await supabase
      .from('incident_agencies')
      .select('id')
      .eq('incident_id', incidentId)
      .eq('agency_id', agencyId)
      .single();

    if (existing) {
      throw new Error('This agency is already involved in this incident');
    }

    // If adding as 'lead', remove lead role from any other agency
    if (role === 'lead') {
      await supabase
        .from('incident_agencies')
        .update({ role: 'supporting' })
        .eq('incident_id', incidentId)
        .eq('role', 'lead');
    }

    // Add the agency
    const { data, error } = await supabase
      .from('incident_agencies')
      .insert({
        incident_id: incidentId,
        agency_id: agencyId,
        role: role,
        requested_at: now,
        created_at: now
      })
      .select(`
        *,
        agencies:agency_id (id, name, short_name)
      `)
      .single();

    if (error) throw error;

    // Create notifications for all officers of the requested agency
    const { data: agency } = await supabase
      .from('agencies')
      .select('short_name')
      .eq('id', agencyId)
      .single();

    if (agency) {
      // Get all officers (Desk Officer, Field Officer, Chief) from this agency
      const { data: officers } = await supabase
        .from('profiles')
        .select('id')
        .eq('agency_id', agencyId)
        .in('role', ['Desk Officer', 'Field Officer', 'Chief']);

      if (officers && officers.length > 0) {
        const notifications = officers.map(officer => ({
          recipient_id: officer.id,
          incident_id: incidentId,
          title: 'Multi-Agency Support Request',
          body: `Your agency (${agency.short_name}) has been requested to support incident #${incidentId.slice(0, 8).toUpperCase()}`,
          is_read: false,
          event_key: `incident:${incidentId}:agency-support:${agencyId}`,
          created_at: now
        }));

        await supabase.from('notifications').insert(notifications);
        console.log(`[Admin] Created ${notifications.length} notifications for agency ${agency.short_name}`);
      }
    }

    // Log security action
    await logSecurityAction(
      'incident_agency_added',
      { incident_id: incidentId, agency_id: agencyId, role, agency_name: agency?.short_name },
      undefined,
      undefined,
      'agency',
      incidentId
    );

    return data;
  } catch (error: any) {
    console.error('[Admin] Failed to add incident agency:', error);
    throw new Error(error.message || 'Failed to add agency to incident');
  }
});

ipcMain.handle('incidentAgencies:updateRole', async (_event, { id, role }: { id: number; role: 'primary' | 'lead' | 'supporting' }) => {
  try {
    // If setting as lead, first get the incident_id
    const { data: current } = await supabase
      .from('incident_agencies')
      .select('incident_id')
      .eq('id', id)
      .single();

    if (current && role === 'lead') {
      // Remove lead from other agencies in this incident
      await supabase
        .from('incident_agencies')
        .update({ role: 'supporting' })
        .eq('incident_id', current.incident_id)
        .eq('role', 'lead');
    }

    const { error } = await supabase
      .from('incident_agencies')
      .update({ role })
      .eq('id', id);

    if (error) throw error;

    // Log security action
    await logSecurityAction(
      'incident_agency_role_updated',
      { incident_agency_id: id, role, incident_id: current?.incident_id },
      undefined,
      undefined,
      'agency',
      String(id)
    );

    return { success: true };
  } catch (error: any) {
    console.error('[Admin] Failed to update incident agency role:', error);
    throw new Error(error.message || 'Failed to update agency role');
  }
});

ipcMain.handle('incidentAgencies:acknowledge', async (_event, id: number) => {
  try {
    const { error } = await supabase
      .from('incident_agencies')
      .update({ acknowledged_at: new Date().toISOString() })
      .eq('id', id);

    if (error) throw error;

    // Log security action
    await logSecurityAction(
      'incident_agency_acknowledged',
      { incident_agency_id: id },
      undefined,
      undefined,
      'agency',
      String(id)
    );

    return { success: true };
  } catch (error: any) {
    console.error('[Admin] Failed to acknowledge incident agency:', error);
    throw new Error(error.message || 'Failed to acknowledge');
  }
});

ipcMain.handle('incidentAgencies:remove', async (_event, id: number) => {
  try {
    const actorId = await resolveDispatchAuditProfileId();
    const { error } = await supabase
      .rpc('remove_incident_support_agency', { p_record_id: id, p_actor_id: actorId });

    if (error) throw error;
    cache.clear();

    // Log security action
    await logSecurityAction(
      'incident_agency_removed',
      { incident_agency_id: id },
      undefined,
      undefined,
      'agency',
      String(id)
    );

    return { success: true };
  } catch (error: any) {
    console.error('[Admin] Failed to remove incident agency:', error);
    throw new Error(error.message || 'Failed to remove agency from incident');
  }
});

// Get all agencies for multi-agency selection (excludes already added ones)
ipcMain.handle('incidentAgencies:getAvailable', async (_event, incidentId: string) => {
  try {
    // Get all agencies
    const { data: allAgencies, error: agenciesError } = await supabase
      .from('agencies')
      .select('id, name, short_name')
      .order('name');

    if (agenciesError) throw agenciesError;

    // Get already added agencies for this incident
    const { data: addedAgencies } = await supabase
      .from('incident_agencies')
      .select('agency_id')
      .eq('incident_id', incidentId);

    const addedIds = new Set((addedAgencies || []).map(a => a.agency_id));

    // Filter out already added agencies
    const available = (allAgencies || []).filter(a => !addedIds.has(a.id));

    return available;
  } catch (error: any) {
    console.error('[Admin] Failed to get available agencies:', error);
    throw new Error(error.message || 'Failed to get available agencies');
  }
});

// ============================================
// BACKUP REQUESTS (Phase 2 Workflow)
// ============================================

ipcMain.handle('backupRequests:getIncomingForStation', async () => {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return { total: 0, items: [] };
  const { data: profile, error: profileError } = await supabase.from('profiles')
    .select('role, station_id, account_disabled').eq('id', session.user.id).single();
  if (profileError) throw new Error(profileError.message);
  if (!profile?.station_id || profile.account_disabled || !['Chief', 'Desk Officer'].includes(profile.role)) {
    return { total: 0, items: [] };
  }

  const { data, count, error } = await supabase.from('backup_requests')
    .select('id, incident_id, incident:incidents!inner(incident_reference, short_code), requested_station:requested_station_id(name)', { count: 'exact' })
    .eq('target_station_id', profile.station_id).eq('status', 'pending')
    .not('incident.status', 'in', '(resolved,closed,cancelled,rejected)')
    .order('created_at', { ascending: true }).order('id').limit(10);
  if (error) throw new Error(error.message);
  const items = (data || []).map(row => {
    const incident = Array.isArray(row.incident) ? row.incident[0] : row.incident;
    const station = Array.isArray(row.requested_station) ? row.requested_station[0] : row.requested_station;
    return {
      id: row.id,
      incidentId: row.incident_id,
      reference: incident?.incident_reference || (incident?.short_code ? `#${incident.short_code.toUpperCase()}` : null),
      requestingStation: station?.name || null,
    };
  });
  return { total: count ?? items.length, items };
});

ipcMain.handle('backupRequests:getByIncident', async (_event, incidentId: string) => {
  try {
    const { data, error } = await supabase
      .from('backup_requests')
      .select(`
        *,
        requester:requested_by (id, display_name, email, role),
        acknowledged_user:acknowledged_by (id, display_name),
        assigned_user:assigned_by (id, display_name),
        resolved_user:resolved_by (id, display_name),
        cancelled_user:cancelled_by (id, display_name),
        requested_agency:requested_agency_id (id, name, short_name),
        target_agency:target_agency_id (id, name, short_name),
        requested_station:requested_station_id (id, name),
        target_station:target_station_id (id, name)
      `)
      .eq('incident_id', incidentId)
      .order('created_at', { ascending: false });

    if (error) throw error;
    return data || [];
  } catch (error: any) {
    console.error('[Admin] Failed to get backup requests:', error);
    throw new Error(error.message || 'Failed to get backup requests');
  }
});

ipcMain.handle('incidentStationAssignments:get', async (_event, incidentId: string) => {
  const { data, error } = await supabase
    .from('incident_station_assignments')
    .select('*')
    .eq('incident_id', incidentId)
    .order('created_at', { ascending: true });
  if (error) throw new Error(error.message || 'Failed to load station assignments');
  return data || [];
});

ipcMain.handle('incidentStationAssignments:getActiveByStation', async (_event, stationId?: number) => {
  const rows: any[] = [];
  for (let offset = 0; ; offset += 500) {
    let query = supabase.from('incident_station_assignments')
      .select('id,incident_id,station_id,role,status,assigned_officer_ids,completed_officer_ids,assigned_resource_ids,operational_released_at')
      .is('operational_released_at', null).neq('status', 'released').order('id').range(offset, offset + 499);
    if (stationId != null) query = query.eq('station_id', stationId);
    const { data, error } = await query;
    if (error) throw new Error(error.message || 'Failed to load active station assignments');
    rows.push(...(data || []));
    if (!data || data.length < 500) return rows;
  }
});

ipcMain.handle('incidentStationAssignments:release', async (_event, params: {
  assignmentId: number; expectedRevision: number; actorId?: string;
}) => {
  const actorId = await resolveDispatchAuditProfileId(params.actorId);
  const { data, error } = await supabase.rpc('release_supporting_station_team', {
    p_assignment_id: params.assignmentId, p_expected_revision: params.expectedRevision, p_actor_id: actorId,
  });
  if (error) throw new Error(error.message || 'Could not remove supporting team');
  cache.clear();
  return data;
});

ipcMain.handle('incidentStationAssignments:releaseOperational', async (_event, params: {
  assignmentId: number; expectedRevision: number; actorId?: string;
}) => {
  const actorId = await resolveDispatchAuditProfileId(params.actorId);
  const { data, error } = await supabase.rpc('release_station_operational_team', {
    p_assignment_id: params.assignmentId, p_expected_revision: params.expectedRevision, p_actor_id: actorId,
  });
  if (error) throw new Error(error.message || 'Could not release station team');
  cache.clear();
  return data;
});

ipcMain.handle('backupRequests:respond', async (_event, params: {
  id: number; decision: 'accepted' | 'rejected' | 'routed'; targetStationId?: number | null;
  handledById?: string; notes?: string;
}) => {
  try {
    const actorId = await resolveDispatchAuditProfileId(params.handledById);
    const { data, error } = await supabase.rpc(params.decision === 'routed' ? 'route_backup_request' : 'respond_to_backup_request', {
      p_request_id: params.id,
      ...(params.decision === 'routed' ? {} : { p_decision: params.decision }),
      p_target_station_id: params.targetStationId ?? null,
      p_actor_id: actorId,
      p_notes: params.notes ?? null,
    });
    if (error) throw error;
    return data;
  } catch (error: any) {
    console.error('[Admin] Backup request response failed:', error);
    throw new Error(error.message || 'Failed to update backup request');
  }
});

ipcMain.handle('backupRequests:dispatch', async (_event, params: {
  id: number; stationId: number; officerIds: string[]; resourceIds?: number[]; handledById?: string;
}) => {
  try {
    const actorId = await resolveDispatchAuditProfileId(params.handledById);
    const { data, error } = await supabase.rpc('dispatch_backup_request', {
      p_request_id: params.id,
      p_station_id: params.stationId,
      p_officer_ids: params.officerIds,
      p_resource_ids: params.resourceIds || [],
      p_actor_id: actorId,
    });
    if (error) throw error;
    return data;
  } catch (error: any) {
    console.error('[Admin] Supporting assignment dispatch failed:', error);
    throw new Error(error.message || 'Failed to dispatch supporting team');
  }
});

ipcMain.handle('incidentAgencies:dispatchTeam', async (_event, params: {
  incidentId: string; stationId: number; officerIds: string[]; resourceIds: number[]; handledById?: string;
}) => {
  const { data, error } = await supabase.rpc('dispatch_joined_agency_team', {
    p_incident_id: params.incidentId, p_station_id: params.stationId,
    p_officer_ids: params.officerIds, p_resource_ids: params.resourceIds,
    p_actor_id: await resolveDispatchAuditProfileId(params.handledById),
  });
  if (error) throw new Error(error.message);
  if (!data?.assignment?.id) throw new Error('Supporting dispatch was not confirmed. Reload before retrying.');
  clearAllCaches();
  return data;
});

ipcMain.handle('backupRequests:dispatchBfpEngine', async (_event, params: {
  id: number; stationId: number; engineNumber: number; engineRevision: number; handledById?: string;
}) => {
  try {
    const actorId = await resolveDispatchAuditProfileId(params.handledById);
    const { data, error } = await supabase.rpc('dispatch_bfp_engine_backup', {
      p_request_id: params.id,
      p_station_id: params.stationId,
      p_engine_number: params.engineNumber,
      p_engine_revision: params.engineRevision,
      p_actor_id: actorId,
    });
    if (error) throw error;
    clearAllCaches();
    return data;
  } catch (error: any) {
    console.error('[Admin] BFP backup engine dispatch failed:', error);
    throw new Error(error.message || 'Failed to dispatch BFP backup engine');
  }
});

ipcMain.handle('incidentAgencies:dispatchBfpEngineSupport', async (_event, params: {
  incidentId: string; stationId: number; engineNumber: number; engineRevision: number; handledById?: string;
}) => {
  try {
    const actorId = await resolveDispatchAuditProfileId(params.handledById);
    const { data, error } = await supabase.rpc('dispatch_bfp_engine_support', {
      p_incident_id: params.incidentId,
      p_station_id: params.stationId,
      p_engine_number: params.engineNumber,
      p_engine_revision: params.engineRevision,
      p_actor_id: actorId,
    });
    if (error) throw error;
    if (!data?.assignment?.id) throw new Error('Supporting BFP engine dispatch was not confirmed. Reload before retrying.');
    clearAllCaches();
    return data;
  } catch (error: any) {
    console.error('[Admin] Direct BFP engine support dispatch failed:', error);
    throw new Error(error.message || 'Failed to dispatch BFP backup engine');
  }
});

// Compatibility IPC path now routes through the same authoritative workflow.
ipcMain.handle('backupRequests:updateStatus', async (_event, params: {
  id: number; status: string; handledById?: string; notes?: string; targetStationId?: number | null;
}) => {
  if (params.status === 'acknowledged') {
    throw new Error('Use backupRequests:respond with a selected receiving station.');
  }
  if (params.status === 'rejected' || params.status === 'cancelled') {
    return supabase.rpc('respond_to_backup_request', {
      p_request_id: params.id,
      p_decision: 'rejected',
      p_target_station_id: null,
      p_actor_id: await resolveDispatchAuditProfileId(params.handledById),
      p_notes: params.notes || params.status,
    }).then(({ data, error }) => {
      if (error) throw error;
      return data;
    });
  }
  throw new Error('Support assignments must be accepted and dispatched with a selected station and team.');
});

// ============================================
// AI WORKER IPC HANDLERS
// ============================================

const agentKAdminConfig = resolveAgentKAdminConfig(process.env);

async function getAuthorizedAdminAccessToken(requireUserSession = false): Promise<string> {
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  const session = sessionData?.session;
  if (sessionError || !session?.access_token || !session.user?.id) {
    if (!pinAdminActive) throw new Error('Your sign-in session is unavailable or expired. Sign in again, then retry analysis.');
    // Host configuration may use service authentication. Portable copies use
    // the PIN Admin identity without needing Agent K's service key.
    if (agentKAdminConfig.serviceKey && !requireUserSession) return '';
    if (pinAdminSession) {
      const { data, error } = await pinAdminSession.auth.getSession();
      if (!error && data?.session?.access_token) return data.session.access_token;
    }
    if (!pinAdminLoginPending) {
      const generation = authGeneration;
      const client = createClient(supabaseUrl, supabaseKey, {
        auth: { persistSession: false, autoRefreshToken: true }, global: { fetch: fetch as any },
      });
      pinAdminLoginPending = (async () => {
        const token = await establishPinAdminSession({ issuer: supabase, sessionClient: client, profileId: await resolvePinAdminProfileId() });
        if (!pinAdminActive || generation !== authGeneration) {
          await client.auth.signOut({ scope: 'local' });
          throw new Error('Your sign-in session changed. Sign in again, then retry analysis.');
        }
        pinAdminSession = client;
        return token;
      })().finally(() => { if (generation === authGeneration) pinAdminLoginPending = null; });
    }
    return pinAdminLoginPending;
  }
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('id,role,agency_id,station_id')
    .eq('id', session.user.id)
    .single();
  const allowedRoles = new Set(['Admin', 'Chief', 'Desk Officer']);
  if (profileError || !profile || profile.id !== session.user.id || !allowedRoles.has(profile.role)) {
    throw new Error('The current session is not authorized for Agent K Admin features');
  }
  return session.access_token;
}

async function getAuthorizedReportClient(): Promise<typeof supabase> {
  const generation = authGeneration;
  await getAuthorizedAdminAccessToken(true);
  if (generation !== authGeneration) throw new Error('Your sign-in session changed. Sign in again, then retry the report.');
  if (pinAdminActive) {
    if (!pinAdminSession) throw new Error('Admin online sign-in is unavailable. Sign in again, then retry the report.');
    return pinAdminSession;
  }
  return supabase;
}

const agentKAdminClient = createAgentKAdminClient({
  config: agentKAdminConfig,
  getAccessToken: getAuthorizedAdminAccessToken,
  fetchImpl: fetch as any,
});

const initialAIWorkerConfig = resolveWorkerUrls([], process.env);
let aiWorkerUrl = initialAIWorkerConfig.workerUrl;
const aiWorkerApiKey = (process.env.AI_WORKER_API_KEY || '').trim();
// VPS fallback: when the primary worker is offline, unreachable, or missing
// cloud API keys (GROQ etc.), call endpoints transparently retry against this
// host. Keeps the apps usable when the operator's local PC drops off.
//
// IMPORTANT: this MUST be the FastAPI AI worker (ireport-vps/ai_worker.py),
// NOT the Express LiveKit bridge at call.example.com — the bridge only
// implements /token and /transcribe and 404s on /call/summarize, /analyze,
// /chat, /config, /health.
let aiFallbackWorkerUrl = initialAIWorkerConfig.fallbackUrl;
for (const warning of initialAIWorkerConfig.warnings) {
  console.warn(`[Admin][AI] ${warning}`);
}
console.log(
  `[Admin][AI] Initial worker config from ${initialAIWorkerConfig.source}: primary=${aiWorkerUrl}, fallback=${aiFallbackWorkerUrl || 'disabled'}, capstoneShared=${initialAIWorkerConfig.capstoneShared}`,
);

const AI_WORKER_SETTING_KEYS = [
  'ai_worker_mode',
  'ai_worker_local_url',
  'ai_worker_vps_url',
  'ai_worker_fallback_url',
] as const;

async function refreshAIWorkerConfig(): Promise<void> {
  const { data, error } = await supabase
    .from('system_settings')
    .select('setting_key,setting_value')
    .in('setting_key', [...AI_WORKER_SETTING_KEYS]);

  if (error) throw error;

  const resolved = resolveWorkerUrls((data || []) as SettingRow[], process.env);
  aiWorkerUrl = resolved.workerUrl;
  aiFallbackWorkerUrl = resolved.fallbackUrl;

  console.log(
    `[Admin][AI] Worker config loaded from ${resolved.source}: primary=${aiWorkerUrl}, fallback=${aiFallbackWorkerUrl || 'disabled'}, mode=${resolved.mode}, capstoneShared=${resolved.capstoneShared}`,
  );
  for (const warning of resolved.warnings) {
    console.warn(`[Admin][AI] ${warning}`);
  }
}

let aiWorkerConfigChannel: ReturnType<typeof supabase.channel> | null = null;

function subscribeToAIWorkerConfig(): void {
  if (aiWorkerConfigChannel) return;

  aiWorkerConfigChannel = supabase
    .channel('system-settings-ai-worker')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'system_settings' },
      (payload) => {
        const changedKey = (payload.new as { setting_key?: string })?.setting_key
          || (payload.old as { setting_key?: string })?.setting_key;
        if (!changedKey || !AI_WORKER_SETTING_KEYS.includes(changedKey as typeof AI_WORKER_SETTING_KEYS[number])) {
          return;
        }

        refreshAIWorkerConfig().catch((error) => {
          console.error('[Admin][AI] Failed to refresh worker config after realtime update:', error);
        });
      },
    )
    .subscribe((status) => {
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        console.error(`[Admin][AI] system_settings realtime subscription status: ${status}`);
      }
    });
}

/**
 * Decide whether a response from the primary worker warrants retrying on the
 * fallback. Network errors and 5xx are always retried. 4xx responses are also
 * retried when they look like a missing-key / not-configured failure, since
 * the fallback (VPS) usually has the cloud keys.
 */
const shouldFailoverOnResponse = async (response: FetchResponse): Promise<boolean> => {
  if (response.status >= 500) return true;
  if (response.status === 503 || response.status === 502 || response.status === 504) return true;
  if (response.status >= 400 && response.status < 500) {
    try {
      const cloned = response.clone();
      const text = await cloned.text();
      const lower = text.toLowerCase();
      if (
        lower.includes('not configured') ||
        lower.includes('not set') ||
        lower.includes('groq_api_key') ||
        lower.includes('gemini_api_key') ||
        lower.includes('ollama') ||
        lower.includes('model unavailable')
      ) {
        return true;
      }
    } catch {}
  }
  return false;
};

interface FetchWithFallbackOptions {
  /**
   * When true (default), failures on the primary trigger a retry on the
   * fallback URL. Disable for handlers where a remote fallback would be wrong
   * (e.g. /config writes that must hit the user's local worker).
   */
  allowFallback?: boolean;
  /** Per-attempt timeout in milliseconds. Defaults to 90 s. */
  timeoutMs?: number;
}

interface FetchWithFallbackResult {
  response: FetchResponse;
  usedFallback: boolean;
  origin: string;
}

const fetchWithTimeout = async (url: string, init: FetchRequestInit, timeoutMs: number): Promise<FetchResponse> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = new FetchHeaders(init.headers || {});
    if (aiWorkerApiKey) headers.set('X-API-Key', aiWorkerApiKey);
    return await fetch(url, { ...init, headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Build the URL list to try for a given path. Always primary first, then
 * fallback if it's set and different from primary.
 */
const buildWorkerUrls = (path: string, allowFallback: boolean): string[] => {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const urls = [`${aiWorkerUrl}${cleanPath}`];
  if (allowFallback) {
    const fallback = normalizeFallbackUrl(aiFallbackWorkerUrl);
    if (fallback && fallback !== aiWorkerUrl) {
      urls.push(`${fallback}${cleanPath}`);
    }
  }
  return urls;
};

const fetchWithFallback = async (
  path: string,
  init: FetchRequestInit,
  options: FetchWithFallbackOptions = {},
): Promise<FetchWithFallbackResult> => {
  const allowFallback = options.allowFallback !== false;
  const timeoutMs = options.timeoutMs ?? 90000;
  const urls = buildWorkerUrls(path, allowFallback);
  let lastError: any = null;
  let lastResponse: FetchResponse | null = null;
  let lastOrigin = '';

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    const isFallback = i > 0;
    let origin = url;
    try {
      origin = new URL(url).origin;
    } catch {}
    try {
      const response = await fetchWithTimeout(url, init, timeoutMs);
      if (response.ok) {
        return { response, usedFallback: isFallback, origin };
      }
      // Non-ok: decide whether to try the next URL
      if (i < urls.length - 1) {
        const failover = await shouldFailoverOnResponse(response);
        if (failover) {
          lastResponse = response;
          lastOrigin = origin;
          console.warn(`[Admin][AI] primary ${origin} returned ${response.status}, trying fallback`);
          continue;
        }
      }
      return { response, usedFallback: isFallback, origin };
    } catch (err: any) {
      lastError = err;
      lastOrigin = origin;
      console.warn(`[Admin][AI] request to ${origin} failed: ${err?.message || err}`);
      if (i === urls.length - 1) break;
      // network error or timeout — try the next URL
    }
  }

  if (lastResponse) {
    return { response: lastResponse, usedFallback: urls.length > 1, origin: lastOrigin };
  }
  throw lastError || new Error('AI worker unreachable');
};

ipcMain.handle('ai:getWorkerUrl', async () => aiWorkerUrl);

ipcMain.handle('ai:getFallbackWorkerUrl', async () => aiFallbackWorkerUrl);

// Versioned Agent K v2 boundary. These handlers intentionally expose neither
// the v2 service key nor an API that accepts caller-selected actor/agency ids.
ipcMain.handle('ai:v2:checkHealth', async () => agentKAdminClient.health());
ipcMain.handle('ai:v2:reanalyzeIncident', async (_event, incidentId: string) => {
  const id = String(incidentId || '').trim();
  if (!id) throw new Error('Incident ID is required');
  return agentKAdminClient.reanalyzeIncident(id);
});
ipcMain.handle('ai:v2:getIncidentTriage', async (_event, incidentId: string) => {
  const id = String(incidentId || '').trim();
  if (!id) throw new Error('Incident ID is required');
  return agentKAdminClient.getTriage(id);
});
ipcMain.handle('ai:v2:getIncidentAssessment', async (_event, incidentId: string) => {
  const id = String(incidentId || '').trim();
  if (!id) throw new Error('Incident ID is required');
  try {
    return await agentKAdminClient.getAssessment(id);
  } catch (error) {
    // The local PIN Admin has no Supabase Auth bearer session, while the Agent K
    // HTTP boundary deliberately requires one. Use the Electron main process's
    // existing protected database boundary for this read-only local fallback;
    // never weaken the HTTP endpoint or expose the service-role key to renderer.
    console.warn('[Admin] Agent K v2 assessment endpoint unavailable; reading stored assessment:', error);
    const { data, error: storedError } = await supabase
      .from('incident_triage_assessments')
      .select('incident_id,assessment_version,evidence,is_current,created_at')
      .eq('incident_id', id)
      .order('assessment_version', { ascending: true });
    if (storedError) throw new Error(storedError.message || 'Stored Agent K assessment is unavailable');
    return buildStoredAgentKAssessmentResponse(id, data || []);
  }
});
ipcMain.handle('ai:v2:getIncidentConversationTranscript', async (_event, incidentId: string) => {
  const id = String(incidentId || '').trim();
  if (!id) throw new Error('Incident ID is required');
  return agentKAdminClient.getConversationTranscript(id);
});
ipcMain.handle('ai:v2:summarizeCallTranscript', async (_event, payload: any) => {
  return agentKAdminClient.summarizeCall(payload || {});
});

ipcMain.handle('ai:checkWorkerHealth', async () => {
  try {
    const { response, usedFallback, origin } = await fetchWithFallback('/health', { method: 'GET' }, { timeoutMs: 8000 });
    if (!response.ok) throw new Error(`AI worker error ${response.status}`);
    const body = await response.json();
    return { ...body, _origin: origin, _usedFallback: usedFallback };
  } catch (error: any) {
    console.error('[Admin] Failed to check AI worker health:', error);
    throw new Error(error.message || 'Failed to check AI worker health');
  }
});

ipcMain.handle('ai:getRecords', async (_event, filters: { status?: string; search?: string; page?: number; limit?: number } = {}) => {
  try {
    const { status, search, page = 1, limit = 20 } = filters;
    let query = supabase
      .from('incident_ai_reports')
      .select('*, incidents!inner(description, location_address, status, created_at)', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range((page - 1) * limit, page * limit - 1);

    if (status) {
      query = query.eq('status', status);
    }
    if (search) {
      query = query.or(`incident_id.ilike.%${search}%,summary.ilike.%${search}%`);
    }

    const { data, error, count } = await query;
    if (error) throw error;
    const actorIds = [...new Set((data || []).map(log => log.user_id).filter(Boolean))];
    const actors = actorIds.length ? await supabase.from('profiles').select('id, display_name, email').in('id', actorIds) : { data: [], error: null };
    if (actors.error) throw actors.error;
    const actorNames = new Map((actors.data || []).map(actor => [actor.id, actor.display_name || actor.email]));
    return { data: (data || []).map(log => ({ ...log, user_label: actorNames.get(log.user_id) || log.user_email ||
      (log.details?.system_event === true ? 'System' : log.user_id ? 'Account unavailable' : 'Actor not recorded') })), total: count || 0 };
  } catch (error: any) {
    console.error('[Admin] Failed to get AI records:', error);
    throw new Error(error.message || 'Failed to get AI records');
  }
});

ipcMain.handle('ai:listIncidents', async (_event, filters: { search?: string; limit?: number } = {}) => {
  try {
    const { search, limit = 50 } = filters;
    let query = supabase
      .from('incidents')
      .select('id, description, location_address, agency_type, status, created_at, is_fast_report')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (search?.trim()) {
      const term = search.trim();
      query = query.or(`id.ilike.%${term}%,description.ilike.%${term}%,location_address.ilike.%${term}%`);
    }

    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  } catch (error: any) {
    console.error('[Admin] Failed to list incidents for AI manual analysis:', error);
    throw new Error(error.message || 'Failed to list incidents');
  }
});

ipcMain.handle('ai:triggerReanalysis', async (_event, incidentId: string) => {
  try {
    const { response } = await fetchWithFallback('/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ incident_id: incidentId, force: true }),
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`AI worker error ${response.status}: ${text}`);
    }
    const result = await response.json().catch(() => ({}));
    if (result?.status === 'error') {
      throw new Error(result.reason || 'AI worker failed to refresh the analysis');
    }
    return { success: true, ...result };
  } catch (error: any) {
    console.error('[Admin] Failed to trigger reanalysis:', error);
    throw new Error(error.message || 'Failed to trigger reanalysis');
  }
});

ipcMain.handle('ai:getModelConfig', async () => {
  try {
    // Read should never silently fall back — operator wants to see the local
    // worker's config when local is selected. Try fallback only on hard failure.
    const { response, usedFallback, origin } = await fetchWithFallback('/config', { method: 'GET' }, { timeoutMs: 10000 });
    if (!response.ok) throw new Error(`AI worker error ${response.status}`);
    const body = await response.json();
    return { ...body, _origin: origin, _usedFallback: usedFallback };
  } catch (error: any) {
    console.error('[Admin] Failed to get model config:', error);
    throw new Error(error.message || 'Failed to get model config');
  }
});

ipcMain.handle('ai:setModelConfig', async (_event, config: any) => {
  try {
    // Writing config must hit the primary worker only — falling back would
    // silently update a different machine.
    const { response } = await fetchWithFallback('/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    }, { allowFallback: false });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`AI worker error ${response.status}: ${text}`);
    }
    const result = await response.json().catch(() => ({}));
    if (result?.status === 'error') {
      throw new Error(result.reason || 'AI worker rejected config update');
    }
    return { success: true, ...result };
  } catch (error: any) {
    console.error('[Admin] Failed to set model config:', error);
    throw new Error(error.message || 'Failed to set model config');
  }
});

ipcMain.handle('ai:sendChatPrompt', async (_event, payload: any) => {
  try {
    const { response } = await fetchWithFallback('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`AI worker error ${response.status}: ${text}`);
    }
    return await response.json();
  } catch (error: any) {
    console.error('[Admin] Failed to send chat prompt:', error);
    throw new Error(error.message || 'Failed to send chat prompt');
  }
});

ipcMain.handle('ai:summarizeCallTranscript', async (_event, payload: {
  transcript: Array<{ speaker?: string; text?: string }> | string;
  reporter_name?: string;
  reporter_phone?: string;
  incident_location?: string;
  reporter_location?: string;
  dispatcher_notes?: string;
  call_started_at?: string;
  call_ended_at?: string;
}) => {
  try {
    const { response, usedFallback, origin } = await fetchWithFallback('/call/summarize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`AI worker error ${response.status}: ${text}`);
    }
    const result = await response.json();
    return { ...result, _origin: origin, _usedFallback: usedFallback };
  } catch (error: any) {
    console.error('[Admin] Failed to summarize call transcript:', error);
    throw new Error(error.message || 'Failed to summarize call transcript');
  }
});

ipcMain.handle('ai:createIncidentFromCallDraft', async (_event, payload: {
  callSessionId: string;
  summary: {
    description?: string;
    hazards?: string[];
    severity?: number;
    confidence?: number;
    missing_info?: string[];
  };
  reporter_id?: string | null;
  reporter_name?: string;
  reporter_age?: number;
  reporter_phone?: string;
  incident_latitude?: number;
  incident_longitude?: number;
  reporter_latitude?: number;
  reporter_longitude?: number;
  location_address?: string;
  dispatcher_notes?: string;
}) => {
  try {
    const actor = await getCallActor();
    const callSessionId = String(payload?.callSessionId || '').trim();
    if (!callSessionId) throw new Error('Select the call before creating its incident.');
    const { data: call, error: callError } = await supabase.from('call_sessions').select('*').eq('id', callSessionId).single();
    if (callError) throw callError;
    if (getCallSessionOwner(call) !== actor) throw new Error('Only the assigned dispatcher can create this call’s incident.');
    const key = `call:${callSessionId}`;
    const linkIncident = async (incident: any) => {
      const { error } = await supabase.from('call_sessions').update({ incident_id: incident.id, updated_at: new Date().toISOString() }).eq('id', callSessionId);
      if (error) throw new Error('The incident was saved. Retry to restore its call link: ' + error.message);
      return { success: true, incident };
    };
    if (call.incident_id) {
      const { data, error } = await supabase.from('incidents').select('*').eq('id', call.incident_id).single();
      if (error) throw error;
      return { success: true, incident: data };
    }
    const { data: existing, error: existingError } = await supabase.from('incidents').select('*').eq('idempotency_key', key).maybeSingle();
    if (existingError) throw existingError;
    if (existing) return linkIncident(existing);

    const { description, reporterAge, latitude: incidentLat, longitude: incidentLon } = validateCallIncidentInput(payload);
    const summary = payload.summary;
    const coordinate = (value: unknown) => value == null || String(value).trim() === '' ? NaN : Number(value);
    const reporterLatRaw = coordinate(call.metadata?.reporter_latitude);
    const reporterLonRaw = coordinate(call.metadata?.reporter_longitude);
    const hasReporterFix = Number.isFinite(reporterLatRaw) && Number.isFinite(reporterLonRaw)
      && reporterLatRaw >= 4 && reporterLatRaw <= 22 && reporterLonRaw >= 116 && reporterLonRaw <= 127;
    const reporterLat = hasReporterFix ? reporterLatRaw : null;
    const reporterLon = hasReporterFix ? reporterLonRaw : null;

    const missingInfo = Array.isArray(summary.missing_info) ? summary.missing_info.filter(Boolean) : [];
    const hazards = Array.isArray(summary.hazards) ? summary.hazards.filter(Boolean) : [];
    const dispatcherNotes = String(payload?.dispatcher_notes || '').trim();

    const descriptionSuffixParts: string[] = [];
    if (hazards.length > 0) {
      descriptionSuffixParts.push(`Hazards: ${hazards.join(', ')}`);
    }
    if (missingInfo.length > 0) {
      descriptionSuffixParts.push(`Missing info: ${missingInfo.join(', ')}`);
    }
    if (dispatcherNotes) {
      descriptionSuffixParts.push(`Dispatcher notes: ${dispatcherNotes}`);
    }

    let finalDescription = descriptionSuffixParts.length > 0
      ? `${description}\n\n${descriptionSuffixParts.join('\n')}`
      : description;
    // The trigger requires description ≥ 10 chars after TRIM. Pad if the AI
    // somehow produced something shorter.
    if (finalDescription.trim().length < 10) {
      finalDescription = (finalDescription.trim() + ' (call summary too brief; review transcript).').trim();
    }
    if (finalDescription.length > 5000) {
      finalDescription = finalDescription.slice(0, 4990) + '… [truncated]';
    }

    // reporter_name: 2–100 chars after TRIM.
    let reporterName = String(call.metadata?.reporter_name || payload?.reporter_name || '').trim();
    if (reporterName.length < 2) reporterName = 'Call Reporter';
    if (reporterName.length > 100) reporterName = reporterName.slice(0, 100);

    const incidentInsert: any = {
      // Assignment is deliberately unassigned. A model recommendation can be
      // reviewed as advisory context but can never choose an agency/station.
      agency_type: 'unknown',
      idempotency_key: key,
      reporter_id: call.caller_user_id || null,
      reporter_name: reporterName,
      reporter_age: reporterAge,
      reporter_phone: String(call.metadata?.reporter_phone || payload?.reporter_phone || '').trim() || null,
      description: finalDescription,
      latitude: incidentLat,
      longitude: incidentLon,
      reporter_latitude: reporterLat,
      reporter_longitude: reporterLon,
      location_address: payload?.location_address ? String(payload.location_address).trim() : null,
      media_urls: [],
      status: 'pending',
      created_at: new Date().toISOString(),
    };

    const { data: createdIncident, error } = await supabase
      .from('incidents')
      .insert(incidentInsert)
      .select('*')
      .single();

    if (error) {
      // A unique key also protects concurrent retries from another workstation.
      if (error.code === '23505') {
        const { data: prior, error: priorError } = await supabase.from('incidents').select('*').eq('idempotency_key', key).single();
        if (priorError) throw priorError;
        return linkIncident(prior);
      }
      throw error;
    }
    return linkIncident(createdIncident);
  } catch (error: any) {
    console.error('[Admin] Failed to create incident from call draft:', error);
    throw new Error(error.message || 'Failed to create incident from call draft');
  }
});
