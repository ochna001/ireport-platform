import type { ImagePickerAsset } from 'expo-image-picker';
import type { PhotoProvenance } from './photoProvenance';

export const MAX_VIDEO_SECONDS = 10;
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

export interface VideoAttachment {
  readonly uri: string;
  readonly durationMs: number;
  readonly mimeType: 'video/mp4' | 'video/quicktime';
  readonly extension: 'mp4' | 'mov';
  readonly mediaId: string;
  readonly photoProvenance?: PhotoProvenance;
}

export function videoAttachmentFromAsset(asset: ImagePickerAsset, photoProvenance?: PhotoProvenance): VideoAttachment {
  if (!asset.duration || !Number.isFinite(asset.duration) || asset.duration <= 0 || asset.duration > MAX_VIDEO_SECONDS * 1000) {
    throw new Error('Record a video no longer than 10 seconds.');
  }
  if (asset.fileSize != null && asset.fileSize > MAX_VIDEO_BYTES) {
    throw new Error('Record a video under 50 MB.');
  }
  const extension = (asset.fileName || asset.uri.split('?')[0]).split('.').pop()?.toLowerCase();
  const type = asset.mimeType?.toLowerCase();
  const format = type === 'video/mp4' ? 'mp4'
    : type === 'video/quicktime' || type === 'video/mov' ? 'mov'
      : ['mp4', 'mov'].includes(extension || '') ? extension as 'mp4' | 'mov' : null;
  if (!format) throw new Error('The camera recording must be in MP4 or MOV format.');
  return {
    uri: asset.uri, durationMs: asset.duration, extension: format,
    mimeType: format === 'mov' ? 'video/quicktime' : 'video/mp4',
    mediaId: `video_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`,
    ...(photoProvenance ? { photoProvenance } : {}),
  };
}
