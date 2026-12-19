import { expect, it, vi } from 'vitest';
import { SyncManager } from '../../main/sync';

const cloud = vi.hoisted(() => ({
  pull: vi.fn(),
  subscribe: vi.fn(),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({ select: () => ({ gte: () => ({ order: cloud.pull }) }) }),
    channel: () => ({ on: () => ({ subscribe: cloud.subscribe }) }),
    removeAllChannels: vi.fn(),
  }),
}));

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../../main/database', () => ({
  getDatabase: () => ({
    prepare: () => ({ get: () => ({ count: 0 }), all: () => [], run: () => undefined }),
  }),
}));

it('keeps the last sync result independent of Realtime and updates both on recovery', async () => {
  cloud.pull.mockResolvedValue({ data: [], error: null });
  const manager = new SyncManager('https://example.test', 'test-key');
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await manager.start();
    const onRealtime = cloud.subscribe.mock.calls[0][0];
    onRealtime('CHANNEL_ERROR');
    expect(manager.getStatus()).toMatchObject({ connected: true, realtime: 'unavailable' });
    expect(await manager.syncNow()).toBe(true);
    expect(manager.getStatus()).toMatchObject({ connected: true, realtime: 'unavailable' });

    cloud.pull.mockResolvedValueOnce({ data: null, error: { code: '42501' } });
    expect(await manager.syncNow()).toBe(false);
    onRealtime('SUBSCRIBED');
    expect(manager.getStatus()).toMatchObject({ connected: false, realtime: 'connected', syncFailure: 'Downloading incidents or saving them on this PC failed (42501).' });

    expect(await manager.syncNow()).toBe(true);
    expect(manager.getStatus()).toMatchObject({ connected: true, realtime: 'connected', syncFailure: null });
  } finally {
    consoleError.mockRestore();
    await manager.stop();
  }
});

it('still polls when Realtime cannot initialize', async () => {
  vi.useFakeTimers();
  cloud.pull.mockClear().mockResolvedValue({ data: [], error: null });
  cloud.subscribe.mockImplementationOnce(() => { throw new Error('Realtime failed to start'); });
  const manager = new SyncManager('https://example.test', 'test-key');
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await manager.start();
    expect(manager.getStatus()).toMatchObject({ connected: true, realtime: 'unavailable' });
    await vi.advanceTimersByTimeAsync(30000);
    expect(cloud.pull).toHaveBeenCalledTimes(2);
  } finally {
    await manager.stop();
    consoleError.mockRestore();
    vi.useRealTimers();
  }
});
