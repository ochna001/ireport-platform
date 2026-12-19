import * as ImagePicker from 'expo-image-picker';
import { useCallback, useState } from 'react';
import { Alert } from 'react-native';
import type { CameraEntryOutcome } from '../lib/cameraReportEntry';
import { compressImageForUpload } from '../lib/imageCompression';

/**
 * Capture outcome. Shares its shape with the pure navigation resolver in
 * `lib/cameraReportEntry` so the hook and the routing rule can never disagree.
 */
export type CameraCaptureResult = CameraEntryOutcome;

/**
 * Shared camera-first capture entry used by the Report home hero and the
 * persistent CameraFab. Handles permission request, camera launch, and
 * compression in one awaited sequence so callers never race permission and
 * camera launch.
 *
 * The returned URI is a local, compressed image ready to hand to guided
 * intake (chat-report) as a preattached image.
 */
export function useCameraCapture() {
  const [capturing, setCapturing] = useState(false);

  const capture = useCallback(async (): Promise<CameraCaptureResult> => {
    if (capturing) {
      return { status: 'cancelled' };
    }
    setCapturing(true);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (permission.status !== 'granted') {
        // Acceptance criterion: a denial must explain itself AND point at the
        // non-camera reporting path. Callers route to guided intake on 'denied'.
        Alert.alert(
          'Camera access is off',
          'iReport needs the camera to attach a photo of the incident. You can turn it on in your device settings — or continue without a photo and describe what happened instead.'
        );
        return { status: 'denied' };
      }

      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: 'images',
        allowsEditing: false,
        quality: 0.8,
        exif: true,
      });

      if (result.canceled || !result.assets[0]) {
        return { status: 'cancelled' };
      }

      const capturedAt = new Date().toISOString();
      const compressed = await compressImageForUpload(result.assets[0].uri);
      return { status: 'captured', uri: compressed.uri, capturedAt };
    } catch (error) {
      console.warn('Camera capture failed:', error);
      Alert.alert('Error', 'Failed to capture photo. Please try again.');
      return { status: 'error' };
    } finally {
      setCapturing(false);
    }
  }, [capturing]);

  return { capture, capturing };
}
