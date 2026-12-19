import * as FileSystem from 'expo-file-system/legacy';
import { MAX_VIDEO_BYTES, type VideoAttachment } from './videoAttachment';

/** Stream from the native file system: do not materialize a 50 MB clip in JS. */
export async function uploadVideo(
  video: VideoAttachment,
  publicUrl: string,
  accessToken: string,
  anonKey: string,
  onProgress?: (percent: number) => void,
): Promise<void> {
  let temporaryUri: string | null = null;
  let task: ReturnType<typeof FileSystem.createUploadTask> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  try {
    let uri = video.uri;
    if (!uri.startsWith('file://')) {
      if (!FileSystem.cacheDirectory) throw new Error('Video storage is unavailable. Please reselect the clip.');
      temporaryUri = `${FileSystem.cacheDirectory}upload-${video.mediaId}.${video.extension}`;
      await FileSystem.copyAsync({ from: uri, to: temporaryUri });
      uri = temporaryUri;
    }
    const info = await FileSystem.getInfoAsync(uri);
    if (!info.exists || info.isDirectory || !info.size) throw new Error('The video file is no longer available. Please reselect it.');
    if (info.size > MAX_VIDEO_BYTES) throw new Error('Choose a video up to 50 MB.');
    task = FileSystem.createUploadTask(publicUrl.replace('/object/public/', '/object/'), uri, {
      httpMethod: 'POST', uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      sessionType: FileSystem.FileSystemSessionType?.BACKGROUND ?? FileSystem.FileSystemSessionType?.FOREGROUND,
      headers: {
        Authorization: `Bearer ${accessToken}`, apikey: anonKey,
        'Content-Type': video.mimeType, 'cache-control': 'max-age=3600', 'x-upsert': 'false',
      },
    }, (progress) => {
      if (progress.totalBytesExpectedToSend > 0) onProgress?.(Math.min(99,
        Math.round(progress.totalBytesSent / progress.totalBytesExpectedToSend * 100)));
    });
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        void task?.cancelAsync().catch(() => undefined);
        reject(new Error('Video upload timed out. Your clip is still attached; please retry.'));
      }, 180000);
    });
    await Promise.race([(async () => {
      const uploaded = await task!.uploadAsync();
      if (!uploaded) throw new Error('Video upload was interrupted. Please retry.');
      if (uploaded.status >= 200 && uploaded.status < 300) { onProgress?.(100); return; }
      let details: { statusCode?: string; error?: string } = {};
      try { details = JSON.parse(uploaded.body); } catch { /* HTTP status still available. */ }
      if (uploaded.status === 409 || String(details.statusCode) === '409' || details.error === 'Duplicate') {
        const existing = await fetch(publicUrl, { method: 'HEAD', signal: controller.signal });
        if (existing.ok && Number(existing.headers.get('content-length')) === info.size) { onProgress?.(100); return; }
      }
      if (uploaded.status === 401 || uploaded.status === 403) throw new Error('Your upload session was rejected. Please sign in again and retry.');
      if (uploaded.status === 413 || String(details.statusCode) === '413') throw new Error('Storage rejected the video size. Choose a clip up to 50 MB.');
      throw new Error(`Video upload failed (HTTP ${uploaded.status}). Your clip is still attached; please retry.`);
    })(), timedOut]);
  } finally {
    if (timer) clearTimeout(timer);
    if (temporaryUri) await FileSystem.deleteAsync(temporaryUri, { idempotent: true }).catch(() => undefined);
  }
}
