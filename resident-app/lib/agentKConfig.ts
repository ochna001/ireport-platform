import { Platform } from 'react-native';

/**
 * Agent K backend selection for the resident app.
 *
 * v1 = the existing AI worker path (`lib/callAiWorker.ts` + `lib/chatClassifier.ts`).
 * v2 = the deterministic Agent K coordinator (`lib/agentKV2Client.ts`).
 *
 * Rules this module enforces:
 * - v1 is the default. Only the exact string `v2` selects v2; anything else
 *   (unset, empty, `V2`, `2`, `true`, typos) resolves to v1.
 * - The flag is read only when a NEW conversation starts. A conversation that
 *   already began on one backend keeps that backend for its whole life, which is
 *   why the selected version is persisted per draft/session rather than read
 *   from the environment on every render.
 * - Rollback is changing the flag back to v1; it affects new conversations only
 *   and never moves an in-flight report between backends.
 *
 * The v2 URL must be reachable from wherever the app runs:
 * - Android emulator -> `http://10.0.2.2:8011` (the emulator's alias for the
 *   host machine's loopback). `localhost` inside the emulator is the emulator.
 * - Physical device on the same Wi-Fi -> `http://<host-LAN-IP>:8011`, e.g.
 *   `http://192.168.1.42:8011`. The host firewall must allow that port.
 * - Web/dev browser -> `http://10.0.2.2:8011` is rewritten to
 *   `http://127.0.0.1:8011` automatically.
 *
 * Cleartext HTTP is for local development only. Production must stay HTTPS;
 * nothing here weakens the app's network security configuration.
 */

export type AgentKVersion = 'v1' | 'v2';

export const AGENT_K_V1: AgentKVersion = 'v1';
export const AGENT_K_V2: AgentKVersion = 'v2';

const ANDROID_EMULATOR_HOST = '10.0.2.2';
const DEFAULT_V2_URL = `http://${ANDROID_EMULATOR_HOST}:8011`;
const FAIL_CLOSED_V2_URL = 'http://127.0.0.1:1';
const LEGACY_V1_HOSTS = new Set(['agent-k.example.com']);

/**
 * Resolve the configured backend version. Strictly `v1` or `v2`; defaults to v1.
 */
export const getConfiguredAgentKVersion = (
  raw = process.env.EXPO_PUBLIC_AGENT_K_VERSION,
): AgentKVersion => (raw === AGENT_K_V2 ? AGENT_K_V2 : AGENT_K_V1);

export const isAgentKV2Enabled = (
  raw = process.env.EXPO_PUBLIC_AGENT_K_VERSION,
): boolean => getConfiguredAgentKVersion(raw) === AGENT_K_V2;

/**
 * Normalize a persisted per-conversation backend version.
 *
 * A draft or session saved before Phase 4 has no recorded version. Those drafts
 * were unambiguously created on v1, so a missing value resolves to v1 instead of
 * inheriting whatever the flag happens to say now. This is what keeps an
 * existing draft on its original backend after the flag is switched to v2.
 */
export const normalizeAgentKVersion = (value: unknown): AgentKVersion =>
  value === AGENT_K_V2 ? AGENT_K_V2 : AGENT_K_V1;

const remapEmulatorHostForWeb = (url: string): string => {
  if (Platform.OS !== 'web') return url;
  try {
    const parsed = new URL(url);
    if (parsed.hostname === ANDROID_EMULATOR_HOST) {
      parsed.hostname = '127.0.0.1';
      return parsed.toString().replace(/\/$/, '');
    }
  } catch {
    // Keep the configured value so fetch reports the actionable URL error.
  }
  return url;
};

/**
 * Base URL of the local Agent K v2 API. Never falls back to the v1 worker URL:
 * a v2 conversation must fail visibly rather than silently talk to v1.
 */
export const getAgentKV2BaseUrl = (
  raw = process.env.EXPO_PUBLIC_AGENT_K_V2_URL,
  rawV1 = process.env.EXPO_PUBLIC_AI_WORKER_URL,
): string => {
  const value = (raw || '').trim().replace(/\/+$/, '');
  const candidate = remapEmulatorHostForWeb(value || DEFAULT_V2_URL);
  const v1Url = remapEmulatorHostForWeb((rawV1 || '').trim().replace(/\/+$/, ''));
  try {
    const parsed = new URL(candidate);
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === ANDROID_EMULATOR_HOST || host === 'localhost' || host === '127.0.0.1' ||
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
    const duplicatesV1 = Boolean(v1Url) && candidate.toLowerCase() === v1Url.toLowerCase();
    const usesLegacyV1Host = LEGACY_V1_HOSTS.has(host);
    const insecureRemote = !isLocal && parsed.protocol !== 'https:';
    if (duplicatesV1 || usesLegacyV1Host || insecureRemote) return FAIL_CLOSED_V2_URL;
    return candidate;
  } catch {
    return FAIL_CLOSED_V2_URL;
  }
};

/** True only when v2 resolved to a usable endpoint instead of the local fail-closed sink. */
export const isAgentKV2EndpointConfigurationSafe = (): boolean =>
  getAgentKV2BaseUrl() !== FAIL_CLOSED_V2_URL;

export type AgentKV2Environment = 'emulator' | 'local' | 'lan' | 'remote' | 'invalid';

/** Classify the configured v2 URL for developer-facing diagnostics only. */
export const getAgentKV2Environment = (
  baseUrl = getAgentKV2BaseUrl(),
): AgentKV2Environment => {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return 'invalid';
  }
  if (parsed.hostname === ANDROID_EMULATOR_HOST) return 'emulator';
  if (['localhost', '127.0.0.1'].includes(parsed.hostname)) return 'local';
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(parsed.hostname)) return 'lan';
  return 'remote';
};

let hasLoggedV2Configuration = false;

/** Log the selected backend once. Never logs tokens, keys, or resident data. */
export const logAgentKConfiguration = (): void => {
  if (hasLoggedV2Configuration) return;
  hasLoggedV2Configuration = true;
  const version = getConfiguredAgentKVersion();
  if (version === AGENT_K_V1) {
    console.info('[AgentK] Backend selected', { version });
    return;
  }
  console.info('[AgentK] Backend selected', {
    version,
    baseUrl: getAgentKV2BaseUrl(),
    environment: getAgentKV2Environment(),
    endpointConfigurationSafe: isAgentKV2EndpointConfigurationSafe(),
  });
};

/** Opt-in local diagnostics for debugging a resident v2 conversation. */
export const isAgentKDebugLoggingEnabled = (): boolean =>
  String(process.env.EXPO_PUBLIC_AGENT_K_DEBUG_LOGGING || '').trim().toLowerCase() === 'true';

export const logAgentKDebug = (event: string, details: Record<string, unknown> = {}): void => {
  if (!isAgentKDebugLoggingEnabled()) return;
  const sanitized = Object.fromEntries(Object.entries(details).map(([key, value]) => {
    if (key === 'imageUris' || key === 'mediaUrls' || key === 'token') return [key, '[redacted]'];
    if (typeof value !== 'string') return [key, value];
    return [key, value
      .replace(/\b\d{10,}\b/g, '[redacted-number]')
      .replace(/https?:\/\/\S+/gi, '[redacted-url]')];
  }));
  console.info('[AgentK Debug]', event, sanitized);
};
