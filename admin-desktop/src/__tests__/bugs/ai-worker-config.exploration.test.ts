import { describe, expect, it } from 'vitest';
import { resolveWorkerUrls, type SettingRow } from '../../main/aiWorkerConfig';

describe('AI worker configuration bug exploration', () => {
  it('does not silently snap VPS mode with an empty VPS URL back to localhost', () => {
    const rows: SettingRow[] = [
      { setting_key: 'ai_worker_mode', setting_value: 'vps' },
      { setting_key: 'ai_worker_local_url', setting_value: 'http://192.168.1.20:8000/' },
      { setting_key: 'ai_worker_vps_url', setting_value: '' },
    ];

    const resolved = resolveWorkerUrls(rows, {});

    expect(resolved.workerUrl).toBe('http://192.168.1.20:8000');
    expect(resolved.source).toBe('database-local-fallback');
    expect(resolved.warnings).toContain(
      'VPS mode is selected but ai_worker_vps_url is empty; using the local URL instead.',
    );
  });

  it('treats the currently missing fallback row as fallback disabled', () => {
    const resolved = resolveWorkerUrls(
      [
        { setting_key: 'ai_worker_mode', setting_value: 'vps' },
        { setting_key: 'ai_worker_vps_url', setting_value: 'https://agent-k.example.test/' },
      ],
      {},
    );

    expect(resolved.workerUrl).toBe('https://agent-k.example.test');
    expect(resolved.fallbackUrl).toBe('');
  });
});
