import { describe, expect, it } from 'vitest';

import {
  isLocalAIWorkerUrl,
  resolveWorkerUrls,
  type SettingRow,
} from '../../main/aiWorkerConfig';

const sharedSettings: SettingRow[] = [
  { setting_key: 'ai_worker_mode', setting_value: 'vps' },
  { setting_key: 'ai_worker_local_url', setting_value: 'http://127.0.0.1:8000' },
  { setting_key: 'ai_worker_vps_url', setting_value: 'https://agent-k.example.com' },
  { setting_key: 'ai_worker_fallback_url', setting_value: 'https://agent-k.example.com' },
];

describe('admin AI endpoint resolution', () => {
  it('uses shared system_settings when no environment override exists', () => {
    const resolved = resolveWorkerUrls(sharedSettings, {} as NodeJS.ProcessEnv);

    expect(resolved.workerUrl).toBe('https://agent-k.example.com');
    expect(resolved.source).toBe('database');
    expect(resolved.capstoneShared).toBe(false);
  });

  it('lets the environment override beat a cloud system_settings row', () => {
    const resolved = resolveWorkerUrls(sharedSettings, {
      AI_WORKER_URL: 'http://127.0.0.1:8000',
    } as NodeJS.ProcessEnv);

    expect(resolved.workerUrl).toBe('http://127.0.0.1:8000');
    expect(resolved.source).toBe('environment');
  });

  it('disables the cloud fallback during shared capstone testing', () => {
    const resolved = resolveWorkerUrls(sharedSettings, {
      IREPORT_ENV: 'capstone_shared',
      AI_WORKER_URL: 'http://127.0.0.1:8000',
    } as NodeJS.ProcessEnv);

    expect(resolved.workerUrl).toBe('http://127.0.0.1:8000');
    expect(resolved.fallbackUrl).toBe('');
    expect(resolved.capstoneShared).toBe(true);
    expect(resolved.warnings.join(' ')).toContain('disables the AI fallback URL');
  });

  it('warns when capstone mode has no explicit local override', () => {
    const resolved = resolveWorkerUrls(sharedSettings, {
      IREPORT_ENV: 'capstone_shared',
    } as NodeJS.ProcessEnv);

    expect(resolved.warnings.join(' ')).toContain('AI_WORKER_URL is unset');
  });

  it('warns when capstone mode resolves a non-local endpoint', () => {
    const resolved = resolveWorkerUrls(sharedSettings, {
      IREPORT_ENV: 'capstone_shared',
      AI_WORKER_URL: 'https://agent-k.example.com',
    } as NodeJS.ProcessEnv);

    expect(resolved.warnings.join(' ')).toContain('non-local AI endpoint');
  });

  it('keeps an explicitly empty fallback disabled outside capstone mode', () => {
    const resolved = resolveWorkerUrls(sharedSettings, {
      AI_FALLBACK_WORKER_URL: '',
    } as NodeJS.ProcessEnv);

    expect(resolved.fallbackUrl).toBe('');
  });

  it.each([
    ['http://127.0.0.1:8000', true],
    ['http://localhost:8000', true],
    ['http://10.0.2.2:8000', true],
    ['https://agent-k.example.com', false],
    ['', false],
  ])('classifies %s as local=%s', (url, expected) => {
    expect(isLocalAIWorkerUrl(url)).toBe(expected);
  });
});
