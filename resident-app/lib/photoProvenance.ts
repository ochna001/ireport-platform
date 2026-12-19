import type { ImagePickerAsset } from 'expo-image-picker';

export const GALLERY_REASONS = {
  taken_earlier: 'Taken earlier on my phone',
  witness: 'From a witness or family member',
  cctv_dashcam: 'CCTV or dashcam',
  other: 'Another source',
} as const;

export type GalleryReason = keyof typeof GALLERY_REASONS;
export type PhotoProvenance = {
  photoSource: 'live_capture' | 'gallery';
  capturedAt: string | null;
  galleryReason?: GalleryReason;
};

export function galleryPhotoProvenance(asset: ImagePickerAsset, galleryReason: GalleryReason): PhotoProvenance {
  const exif = asset.exif;
  const original = exif?.DateTimeOriginal ?? exif?.DateTimeDigitized;
  // EXIF without an offset uses Philippine local time for this reporting area.
  const offset = exif?.DateTimeOriginal ? exif.OffsetTimeOriginal : exif?.OffsetTimeDigitized;
  const zone = typeof offset === 'string' && /^[+-]\d{2}:\d{2}$/.test(offset) ? offset : '+08:00';
  const match = typeof original === 'string'
    ? /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(original.trim())
    : null;
  const localTimestamp = match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}` : '';
  const clockTime = Date.parse(`${localTimestamp}Z`);
  const parsed = Date.parse(`${localTimestamp}${zone}`);
  const valid = Number.isFinite(parsed) && Number.isFinite(clockTime)
    && new Date(clockTime).toISOString().startsWith(localTimestamp);
  return { photoSource: 'gallery', capturedAt: valid ? new Date(parsed).toISOString() : null, galleryReason };
}

export function photoReportContext(media: readonly { url: string; provenance?: PhotoProvenance }[]) {
  const media_sources_by_url: Record<string, PhotoProvenance['photoSource']> = {};
  const capture_times_by_url: Record<string, string> = {};
  const gallery_upload_reason: Record<string, GalleryReason> = {};
  for (const { url, provenance } of media) {
    if (!provenance) continue;
    media_sources_by_url[url] = provenance.photoSource;
    if (provenance.capturedAt) capture_times_by_url[url] = provenance.capturedAt;
    if (provenance.galleryReason) gallery_upload_reason[url] = provenance.galleryReason;
  }
  return { media_sources_by_url, capture_times_by_url, gallery_upload_reason };
}
