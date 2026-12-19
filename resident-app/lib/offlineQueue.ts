import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as FileSystem from 'expo-file-system/legacy';
import { assertInsideCamarinesNorte } from './geofence';
import { supabase } from './supabase';
import { uploadVideo } from './uploadVideo';
import { photoReportContext, type PhotoProvenance } from './photoProvenance';

const QUEUE_KEY = '@incident_queue';
const OFFLINE_MEDIA_SUBDIR = 'offline_queue_media/';
let inFlightProcessPromise: Promise<{ successful: number; failed: number }> | null = null;
let rerunRequested = false;
let queueMutationChain: Promise<void> = Promise.resolve();

function serializeQueueMutation<T>(fn: () => Promise<T>): Promise<T> {
  const run = queueMutationChain.then(fn, fn);
  queueMutationChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function getOfflineMediaDir(): string | null {
  try {
    const docDir = FileSystem?.documentDirectory;
    if (!docDir || typeof docDir !== 'string') return null;
    return `${docDir}${OFFLINE_MEDIA_SUBDIR}`;
  } catch {
    return null;
  }
}

function isLocalFileUri(uri: string): boolean {
  return uri.startsWith('file://') || uri.startsWith('content://');
}

function inferExtension(uri: string, mediaType?: string): string {
  const cleaned = uri.split('?')[0];
  const candidate = cleaned.split('.').pop()?.toLowerCase() || '';
  if (/^[a-z0-9]{2,5}$/.test(candidate)) return candidate;
  return mediaType === 'video' ? 'mp4' : 'jpg';
}

async function persistQueuedMediaUris(mediaUrisJson: string): Promise<string> {
  const mediaDir = getOfflineMediaDir();
  if (!mediaDir || typeof FileSystem?.copyAsync !== 'function') {
    return mediaUrisJson;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(mediaUrisJson);
  } catch {
    return mediaUrisJson;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return mediaUrisJson;
  }

  let dirReady = false;
  const ensureDir = async () => {
    if (dirReady) return;
    if (typeof FileSystem.makeDirectoryAsync === 'function') {
      await FileSystem.makeDirectoryAsync(mediaDir, { intermediates: true });
    }
    dirReady = true;
  };

  let changed = false;
  const updated = await Promise.all(
    parsed.map(async (item) => {
      const uri = typeof item === 'string' ? item : item?.uri;
      if (typeof uri !== 'string' || !isLocalFileUri(uri) || uri.startsWith(mediaDir)) {
        return item;
      }
      try {
        await ensureDir();
        const ext = inferExtension(uri, typeof item === 'object' ? item?.type : undefined);
        const dest = `${mediaDir}queued_${Date.now()}_${Math.random().toString(36).slice(2, 10)}.${ext}`;
        await FileSystem.copyAsync({ from: uri, to: dest });
        changed = true;
        return typeof item === 'string' ? dest : { ...item, uri: dest };
      } catch (error) {
        console.warn('Could not persist queued media locally, keeping original URI:', error);
        return item;
      }
    }),
  );

  return changed ? JSON.stringify(updated) : mediaUrisJson;
}

async function cleanupOfflineMediaForIncident(incident: QueuedIncident): Promise<void> {
  const mediaDir = getOfflineMediaDir();
  if (!mediaDir || typeof FileSystem?.deleteAsync !== 'function') return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(incident.mediaUris);
  } catch {
    return;
  }
  if (!Array.isArray(parsed)) return;

  await Promise.all(
    parsed.map(async (item) => {
      const uri = typeof item === 'string' ? item : item?.uri;
      if (typeof uri === 'string' && uri.startsWith(mediaDir)) {
        await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
      }
    }),
  );
}

function isMissingLocalFileError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /enoent|no such file|file not found|does not exist|no longer available/i.test(message);
}

async function tryCompressImage(uri: string): Promise<{ uri: string; compressed: boolean }> {
  try {
    // Lazy-loaded so pure node Jest tests without react-native Image do not fail at import time.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('./imageCompression') as typeof import('./imageCompression');
    if (typeof mod?.compressImageForUpload === 'function') {
      const result = await mod.compressImageForUpload(uri);
      if (result?.uri) {
        return { uri: result.uri, compressed: Boolean(result.compressed) };
      }
    }
  } catch (error) {
    console.warn('Could not compress queued image, uploading original:', error);
  }
  return { uri, compressed: false };
}

export interface QueuedIncident {
  id: string;
  agency: string;
  name: string;
  age: string;
  description: string;
  latitude: string;
  longitude: string;
  reporterLatitude?: string;
  reporterLongitude?: string;
  address: string;
  mediaUris: string;
  casualtiesCategory?: string;
  casualtiesCount?: string;
  isFastReport?: boolean;
  reporterPhone?: string;
  idempotencyKey?: string;
  timestamp: number;
  retryCount: number;
}

// Add incident to offline queue
export async function addToQueue(incident: Omit<QueuedIncident, 'id' | 'timestamp' | 'retryCount'>): Promise<void> {
  try {
    const persistedMediaUris = await persistQueuedMediaUris(incident.mediaUris);
    await serializeQueueMutation(async () => {
      const queue = await getQueue();
      const newIncident: QueuedIncident = {
        ...incident,
        mediaUris: persistedMediaUris,
        id: `offline_${Date.now()}_${Math.random().toString(36).substring(7)}`,
        timestamp: Date.now(),
        retryCount: 0,
      };
      queue.push(newIncident);
      await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
    });
  } catch (error) {
    console.error('Error adding to queue:', error);
    throw error;
  }
}

// Get all queued incidents
export async function getQueue(): Promise<QueuedIncident[]> {
  try {
    const queueJson = await AsyncStorage.getItem(QUEUE_KEY);
    return queueJson ? JSON.parse(queueJson) : [];
  } catch (error) {
    console.error('Error getting queue:', error);
    return [];
  }
}

// Remove incident from queue
export async function removeFromQueue(id: string): Promise<void> {
  try {
    const removed = await serializeQueueMutation(async () => {
      const queue = await getQueue();
      const targets = queue.filter(item => item.id === id);
      const filtered = queue.filter(item => item.id !== id);
      await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(filtered));
      return targets;
    });
    await Promise.all(removed.map((incident) => cleanupOfflineMediaForIncident(incident)));
  } catch (error) {
    console.error('Error removing from queue:', error);
  }
}

// Update retry count
export async function incrementRetryCount(id: string): Promise<void> {
  try {
    await serializeQueueMutation(async () => {
      const queue = await getQueue();
      const updated = queue.map(item =>
        item.id === id ? { ...item, retryCount: item.retryCount + 1 } : item
      );
      await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(updated));
    });
  } catch (error) {
    console.error('Error updating retry count:', error);
  }
}

// Reset retryCount to 0 on all items so a manual retry can re-attempt dead-lettered reports
export async function resetQueueRetries(): Promise<void> {
  try {
    await serializeQueueMutation(async () => {
      const queue = await getQueue();
      if (queue.length === 0) return;
      const updated = queue.map(item =>
        item.retryCount === 0 ? item : { ...item, retryCount: 0 }
      );
      await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(updated));
    });
  } catch (error) {
    console.error('Error resetting queue retries:', error);
  }
}

// Clear entire queue
export async function clearQueue(): Promise<void> {
  try {
    const previous = await serializeQueueMutation(async () => {
      const queue = await getQueue();
      await AsyncStorage.removeItem(QUEUE_KEY);
      return queue;
    });
    await Promise.all(previous.map((incident) => cleanupOfflineMediaForIncident(incident)));
  } catch (error) {
    console.error('Error clearing queue:', error);
  }
}

// Check if online
export async function isOnline(): Promise<boolean> {
  const state = await NetInfo.fetch();
  return state.isConnected === true && state.isInternetReachable !== false;
}

// Process queue when back online (serialized via module-level mutex)
export async function processQueue(
  onProgress?: (current: number, total: number) => void,
  onSuccess?: (id: string) => void,
  onError?: (id: string, error: any) => void
): Promise<{ successful: number; failed: number }> {
  if (inFlightProcessPromise) {
    rerunRequested = true;
    return inFlightProcessPromise;
  }

  inFlightProcessPromise = (async () => {
    let successful = 0;
    let failed = 0;

    do {
      rerunRequested = false;
      const queue = await getQueue();

      for (let i = 0; i < queue.length; i++) {
        const incident = queue[i];
        onProgress?.(i + 1, queue.length);

        try {
          // Skip if too many retries
          if (incident.retryCount >= 3) {
            console.log(`Skipping incident ${incident.id} - max retries reached`);
            failed++;
            continue;
          }

          const latitude = parseFloat(incident.latitude);
          const longitude = parseFloat(incident.longitude);
          assertInsideCamarinesNorte(latitude, longitude);

          // Ensure an authenticated session exists before uploading/inserting so
          // offline-queued browsing guests get a valid JWT and reporter_id (RLS).
          let { data: sessionData } = await supabase.auth.getSession();
          if (!sessionData?.session) {
            const deviceId = await AsyncStorage.getItem('@device_id').catch(() => null);
            const { data: anonData, error: anonError } = await supabase.auth.signInAnonymously({
              options: { data: { device_id: deviceId } },
            });
            if (anonError) {
              console.warn('Could not sign in anonymously for queued incident:', anonError);
            }
            if (anonData?.session) {
              sessionData = { session: anonData.session };
              await AsyncStorage.setItem('@guest_session_id', anonData.session.user.id).catch(() => undefined);
              await AsyncStorage.removeItem('@guest_mode').catch(() => undefined);
            } else {
              const refreshed = await supabase.auth.getSession();
              sessionData = refreshed.data;
            }
          }

          // Upload media
          const uploadedMediaUrls: string[] = [];
          const uploadedPhotoMetadata: { url: string; provenance: PhotoProvenance }[] = [];
          const media = JSON.parse(incident.mediaUris);
          const accessToken = sessionData?.session?.access_token || '';
          const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '';

          for (const mediaItem of media) {
            // Handle both string URIs and objects with uri/type
            const mediaUri = typeof mediaItem === 'string' ? mediaItem : mediaItem.uri;
            if (!mediaUri) continue;

            // Already uploaded to remote storage — keep URL as-is
            if (/^https?:\/\//i.test(mediaUri)) {
              uploadedMediaUrls.push(mediaUri);
              if (mediaItem.photoProvenance) uploadedPhotoMetadata.push({ url: mediaUri, provenance: mediaItem.photoProvenance });
              continue;
            }

            // Skip missing local files instead of blocking the entire report forever
            if (mediaUri.startsWith('file://') && typeof FileSystem?.getInfoAsync === 'function') {
              try {
                const info = await FileSystem.getInfoAsync(mediaUri);
                if (!info.exists) {
                  console.warn(`Queued media file missing on disk, skipping attachment: ${mediaUri}`);
                  continue;
                }
              } catch {
                // Fall through to normal read path if getInfoAsync is unavailable.
              }
            }

            const uriWithoutParams = mediaUri.split('?')[0];
            let fileExt = uriWithoutParams.split('.').pop()?.toLowerCase() || 'jpg';
            const inferredVideo = ['mp4', 'mov', 'avi', 'webm', '3gp', 'mkv'].includes(fileExt);
            const mediaType = typeof mediaItem === 'string'
              ? (inferredVideo ? 'video' : 'image')
              : (mediaItem.type || (inferredVideo ? 'video' : 'image'));

            // Determine content type based on media type
            let contentType: string;
            let uploadUri = mediaUri;
            if (mediaType === 'video') {
              const videoMimeTypes: Record<string, string> = {
                'mp4': 'video/mp4',
                'mov': 'video/quicktime',
                'avi': 'video/x-msvideo',
                'webm': 'video/webm',
                '3gp': 'video/3gpp',
              };
              contentType = videoMimeTypes[fileExt] || 'video/mp4';
              if (!['mp4', 'mov', 'avi', 'webm', '3gp'].includes(fileExt)) {
                fileExt = 'mp4';
              }
            } else {
              const compressed = await tryCompressImage(mediaUri);
              uploadUri = compressed.uri;
              if (compressed.compressed) {
                fileExt = 'jpg';
                contentType = 'image/jpeg';
              } else {
                const imageMimeTypes: Record<string, string> = {
                  'jpg': 'image/jpeg',
                  'jpeg': 'image/jpeg',
                  'png': 'image/png',
                  'gif': 'image/gif',
                  'webp': 'image/webp',
                };
                contentType = imageMimeTypes[fileExt] || 'image/jpeg';
                if (!['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(fileExt)) {
                  fileExt = 'jpg';
                }
              }
            }

            const fileName = `${Date.now()}_${Math.random().toString(36).substring(7)}.${fileExt}`;
            const filePath = `incidents/${fileName}`;

            if (mediaType === 'video' && accessToken && anonKey) {
              const { data: urlData } = supabase.storage
                .from('incident-media')
                .getPublicUrl(filePath);
              try {
                await uploadVideo(
                  {
                    uri: uploadUri,
                    mediaId: fileName.replace(/\.[^.]+$/, ''),
                    extension: fileExt as any,
                    mimeType: contentType as any,
                    sizeBytes: 0,
                    durationMs: 0,
                  } as any,
                  urlData.publicUrl,
                  accessToken,
                  anonKey,
                );
              } catch (videoError) {
                if (isMissingLocalFileError(videoError)) {
                  console.warn(`Queued video file missing, skipping attachment: ${uploadUri}`, videoError);
                  continue;
                }
                throw videoError;
              }
              uploadedMediaUrls.push(urlData.publicUrl);
              continue;
            }

            let fileData: Uint8Array;
            try {
              const response = await fetch(uploadUri);
              if (response && 'ok' in response && response.ok === false && response.status === 404) {
                console.warn(`Queued media file not found, skipping attachment: ${uploadUri}`);
                continue;
              }
              const arrayBuffer = await response.arrayBuffer();
              fileData = new Uint8Array(arrayBuffer);
            } catch (readError) {
              if (isMissingLocalFileError(readError)) {
                console.warn(`Queued media file could not be read, skipping attachment: ${uploadUri}`, readError);
                continue;
              }
              throw readError;
            }

            const { error: uploadError } = await supabase.storage
              .from('incident-media')
              .upload(filePath, fileData, {
                contentType: contentType,
                cacheControl: '3600',
              });

            if (uploadError) throw uploadError;

            const { data: urlData } = supabase.storage
              .from('incident-media')
              .getPublicUrl(filePath);

            uploadedMediaUrls.push(urlData.publicUrl);
            if (mediaItem.photoProvenance) uploadedPhotoMetadata.push({ url: urlData.publicUrl, provenance: mediaItem.photoProvenance });
          }

          // Create incident record
          const { data: user } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
          const reporterId = user?.user?.id || sessionData?.session?.user?.id || null;
          const isFast = incident.isFastReport === true;
          const incidentData: any = {
            agency_type: isFast ? 'unknown' : incident.agency.toLowerCase(),
            reporter_id: reporterId,
            reporter_name: incident.name,
            reporter_age: parseInt(incident.age) || 0,
            reporter_phone: incident.reporterPhone || null,
            description: incident.description,
            latitude,
            longitude,
            location_address: incident.address,
            media_urls: uploadedMediaUrls,
            ...(uploadedPhotoMetadata.length ? { report_context: photoReportContext(uploadedPhotoMetadata) } : {}),
            status: isFast ? 'ai_routing' : 'pending',
            is_fast_report: isFast,
            created_at: new Date(incident.timestamp).toISOString(),
            idempotency_key: incident.idempotencyKey || null,
          };

          // Add reporter location if available
          if (incident.reporterLatitude && incident.reporterLongitude) {
            incidentData.reporter_latitude = parseFloat(incident.reporterLatitude);
            incidentData.reporter_longitude = parseFloat(incident.reporterLongitude);
          }

          // Add casualties data for MDRRMO, PDRRMO, BFP, and PNP reports
          const agencyUpper = incident.agency.toUpperCase();
          if (agencyUpper === 'MDRRMO' || agencyUpper === 'PDRRMO' || agencyUpper === 'BFP' || agencyUpper === 'PNP') {
            if (incident.casualtiesCategory) {
              incidentData.casualties_category = incident.casualtiesCategory;
            }
            if (incident.casualtiesCount) {
              incidentData.casualties_count = parseInt(incident.casualtiesCount) || null;
            }
          }

          // Insert first to avoid ON CONFLICT DO UPDATE triggering FOR UPDATE RLS (42501) on retries.
          let createdIncident: any = null;
          const { data: insertedIncident, error: incidentError } = await supabase
            .from('incidents')
            .insert(incidentData)
            .select()
            .single();

          if (incidentError) {
            const isDuplicateKey = Boolean(incident.idempotencyKey) && (
              incidentError.code === '23505'
              || /duplicate key|idempotency_key/i.test(incidentError.message || '')
            );
            if (isDuplicateKey) {
              const { data: existingIncident, error: lookupError } = await supabase
                .from('incidents')
                .select()
                .eq('idempotency_key', incident.idempotencyKey)
                .maybeSingle();
              if (lookupError) throw lookupError;
              createdIncident = existingIncident;
            } else {
              throw incidentError;
            }
          } else {
            createdIncident = insertedIncident;
          }

          // Route to the nearest eligible desk inbox. This does not assign responders
          // or change Pending to assigned; the receiving desk must accept intake.
          try {
            if (createdIncident) {
              const { data: assignedStationId, error: assignError } = await supabase
                .rpc('assign_station_if_unset', { incident_id: createdIncident.id });

              if (assignError) {
                console.error('Failed to auto-assign queued incident to a station:', assignError);
                throw assignError;
              }

              if (assignedStationId) {
                console.log(`Queued incident auto-assigned to station id: ${assignedStationId}`);
              }
            }
          } catch (assignError) {
            console.warn('Auto-assignment failed for queued incident:', assignError);
          }

          // Success - remove from queue
          await removeFromQueue(incident.id);
          onSuccess?.(incident.id);
          successful++;

        } catch (error: any) {
          console.error(`Error processing incident ${incident.id}:`, error);
          let onlineNow = true;
          try {
            onlineNow = await isOnline();
          } catch {
            onlineNow = true;
          }
          if (onlineNow) {
            await incrementRetryCount(incident.id);
          }
          onError?.(incident.id, error);
          failed++;
        }
      }
    } while (rerunRequested);

    return { successful, failed };
  })();

  try {
    return await inFlightProcessPromise;
  } finally {
    inFlightProcessPromise = null;
  }
}

// Get queue count
export async function getQueueCount(): Promise<number> {
  const queue = await getQueue();
  return queue.length;
}

// Setup network listener to auto-process queue
export function setupNetworkListener(
  onQueueProcessed?: (successful: number, failed: number) => void
): () => void {
  const unsubscribe = NetInfo.addEventListener(async state => {
    if (state.isConnected === true && state.isInternetReachable !== false) {
      const count = await getQueueCount();
      if (count > 0) {
        console.log(`Network restored. Processing ${count} queued incidents...`);
        const result = await processQueue();
        onQueueProcessed?.(result.successful, result.failed);
      }
    }
  });

  return unsubscribe;
}

// Subscribe to network reconnect transitions without forcing callers to import NetInfo directly
export function subscribeNetworkReconnect(onReconnect: () => void): () => void {
  if (typeof NetInfo?.addEventListener !== 'function') {
    return () => {};
  }
  try {
    return NetInfo.addEventListener((state) => {
      if (state?.isConnected === true && state.isInternetReachable !== false) {
        onReconnect();
      }
    });
  } catch {
    return () => {};
  }
}
