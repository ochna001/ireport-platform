export const DEFAULT_AI_WORKER_URL = 'http://127.0.0.1:8000';

export type AIWorkerMode = 'local' | 'vps';

export type SettingRow = {
  setting_key: string;
  setting_value: string | null;
};

export type ResolvedWorkerUrls = {
  workerUrl: string;
  fallbackUrl: string;
  mode: AIWorkerMode;
  source: 'environment' | 'database' | 'database-local-fallback' | 'default';
  warnings: string[];
  capstoneShared: boolean;
};

export const normalizeFallbackUrl = (url: string | null | undefined): string =>
  (url || '').trim().replace(/\/+$/, '');

export const normalizeAIWorkerUrl = (url: string | null | undefined): string => {
  const trimmed = (url || '').trim();
  if (!trimmed) return DEFAULT_AI_WORKER_URL;
  return trimmed.replace(/\/+$/, '');
};

const LOCAL_AI_HOSTS = new Set(['127.0.0.1', 'localhost', '0.0.0.0', '10.0.2.2']);

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};

export const isLocalAIWorkerUrl = (url: string | null | undefined): boolean =>
  LOCAL_AI_HOSTS.has(hostOf(normalizeFallbackUrl(url)));

/**
 * Resolve the effective AI endpoints without performing I/O. Environment
 * variables remain explicit development/deployment overrides; otherwise the
 * shared system_settings rows are authoritative.
 *
 * During shared-Supabase capstone testing the environment override must win
 * outright: `system_settings` lives in the same shared database, so a realtime
 * config change from any other client could otherwise move this operator back
 * onto the cloud endpoint mid-test. An explicitly empty
 * `AI_FALLBACK_WORKER_URL` therefore disables fallback rather than being
 * treated as "unset".
 */
export function resolveWorkerUrls(
  rows: SettingRow[],
  env: NodeJS.ProcessEnv = process.env,
): ResolvedWorkerUrls {
  const settings = new Map<string, string>();
  for (const row of rows) {
    settings.set(row.setting_key, row.setting_value || '');
  }

  const warnings: string[] = [];
  const configuredMode = settings.get('ai_worker_mode');
  const mode: AIWorkerMode = configuredMode === 'vps' ? 'vps' : 'local';
  if (configuredMode && configuredMode !== 'local' && configuredMode !== 'vps') {
    warnings.push(`Unknown ai_worker_mode "${configuredMode}"; using local mode.`);
  }

  const hasLocalSetting = settings.has('ai_worker_local_url');
  const localUrl = normalizeAIWorkerUrl(settings.get('ai_worker_local_url'));
  const vpsUrl = normalizeFallbackUrl(settings.get('ai_worker_vps_url'));

  let workerUrl: string;
  let source: ResolvedWorkerUrls['source'];
  if (mode === 'vps') {
    if (vpsUrl) {
      workerUrl = vpsUrl;
      source = 'database';
    } else {
      workerUrl = localUrl;
      source = hasLocalSetting ? 'database-local-fallback' : 'default';
      warnings.push('VPS mode is selected but ai_worker_vps_url is empty; using the local URL instead.');
    }
  } else {
    workerUrl = localUrl;
    source = hasLocalSetting ? 'database' : 'default';
  }

  const envWorkerUrl = normalizeFallbackUrl(env.AI_WORKER_URL);
  if (envWorkerUrl) {
    workerUrl = envWorkerUrl;
    source = 'environment';
  }

  let fallbackUrl = normalizeFallbackUrl(settings.get('ai_worker_fallback_url'));
  if (env.AI_FALLBACK_WORKER_URL !== undefined) {
    fallbackUrl = normalizeFallbackUrl(env.AI_FALLBACK_WORKER_URL);
  }

  const capstoneShared = (env.IREPORT_ENV || '').trim().toLowerCase() === 'capstone_shared';
  if (capstoneShared) {
    if (!envWorkerUrl) {
      warnings.push(
        'Capstone shared mode is selected but AI_WORKER_URL is unset; set AI_WORKER_URL=http://127.0.0.1:8000 so shared system_settings cannot select the cloud endpoint.',
      );
    } else if (!isLocalAIWorkerUrl(workerUrl)) {
      warnings.push(
        `Capstone shared mode resolved a non-local AI endpoint (${workerUrl}); expected the local coordinator.`,
      );
    }
    if (fallbackUrl) {
      // The fallback exists so operators keep working when the local PC drops
      // off. During the freeze that same behavior would silently hand the test
      // to the cloud coordinator, so it is dropped rather than merely warned about.
      warnings.push(
        `Capstone shared mode disables the AI fallback URL (${fallbackUrl}) to prevent cloud failover during testing.`,
      );
      fallbackUrl = '';
    }
  }

  return { workerUrl, fallbackUrl, mode, source, warnings, capstoneShared };
}
