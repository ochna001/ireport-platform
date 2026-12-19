import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

// Expo's web camera action uses a file input. Use the native capture path only.
export function launchLiveCamera(options: ImagePicker.ImagePickerOptions) {
  if (Platform.OS === 'web') throw new Error('Open the Resident mobile app to capture live photos or video.');
  return ImagePicker.launchCameraAsync(options);
}
