import { uploadVideo } from '../../lib/uploadVideo';
import type { VideoAttachment } from '../../lib/videoAttachment';

const video: VideoAttachment = { uri: 'file:///clip.mp4', durationMs: 5000, mimeType: 'video/mp4', extension: 'mp4', mediaId: 'video-1' };
const url = 'https://example.supabase.co/storage/v1/object/public/incident-media/video-1.mp4';
const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; jest.useRealTimers(); });

it('uploads the video bytes with their MIME and never overwrites evidence', async () => {
  const mock = jest.fn().mockResolvedValueOnce({ arrayBuffer: async () => new ArrayBuffer(4) }).mockResolvedValueOnce({ ok: true });
  global.fetch = mock;
  await uploadVideo(video, url, 'test-token', 'test-key');
  expect(mock.mock.calls[1][0]).toBe(url.replace('/object/public/', '/object/'));
  expect(mock.mock.calls[1][1].headers['Content-Type']).toBe('video/mp4');
  expect(mock.mock.calls[1][1].headers['x-upsert']).toBe('false');
});

it('recovers a committed upload whose previous response was lost', async () => {
  global.fetch = jest.fn().mockResolvedValueOnce({ arrayBuffer: async () => new ArrayBuffer(4) })
    .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({}) })
    .mockResolvedValueOnce({ ok: true, headers: { get: () => '4' } });
  await expect(uploadVideo(video, url, 'token', 'key')).resolves.toBeUndefined();
});

it('aborts a stalled request so the composer can recover', async () => {
  jest.useFakeTimers();
  global.fetch = jest.fn((_url, options) => new Promise((_resolve, reject) => {
    options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
  })) as typeof fetch;
  const promise = expect(uploadVideo(video, url, 'token', 'key')).rejects.toThrow('timed out');
  await jest.advanceTimersByTimeAsync(60000);
  await promise;
});
