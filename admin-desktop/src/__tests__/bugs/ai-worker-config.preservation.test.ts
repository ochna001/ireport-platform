import { describe, expect, it } from 'vitest';
import { DEFAULT_AI_WORKER_URL, resolveWorkerUrls, type SettingRow } from '../../main/aiWorkerConfig';

describe('AI worker configuration preservation', () => {
  const databaseRows: SettingRow[] = [
    { setting_key: 'ai_worker_mode', setting_value: 'vps' },
    { setting_key: 'ai_worker_local_url', setting_value: 'http://127.0.0.1:8000' },
    { setting_key: 'ai_worker_vps_url', setting_value: 'https://agent-k.example.test/' },
    { setting_key: 'ai_worker_fallback_url', setting_value: 'https://fallback.example.test/' },
  ];

  it('uses database mode and URLs when no environment override is present', () => {
    expect(resolveWorkerUrls(databaseRows, {})).toMatchObject({
      workerUrl: 'https://agent-k.example.test',
      fallbackUrl: 'https://fallback.example.test',
      mode: 'vps',
      source: 'database',
    });
  });

  it('preserves environment variables as explicit deployment overrides', () => {
    expect(
      resolveWorkerUrls(databaseRows, {
        AI_WORKER_URL: 'https://override.example.test/',
        AI_FALLBACK_WORKER_URL: '',
      }),
    ).toMatchObject({
      workerUrl: 'https://override.example.test',
      fallbackUrl: '',
      source: 'environment',
    });
  });

  it('keeps startup usable when the database is unreachable', () => {
    expect(resolveWorkerUrls([], {})).toEqual({
      workerUrl: DEFAULT_AI_WORKER_URL,
      fallbackUrl: '',
      mode: 'local',
      source: 'default',
      warnings: [],
      capstoneShared: false,
    });
  });
});
