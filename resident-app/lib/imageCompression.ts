import { Image } from 'react-native';

// NOTE: expo-image-manipulator is a *native* module. If the running dev build
// was compiled before the package was added (or under Expo Go), importing it at
// module top-level throws `Cannot find native module 'ExpoImageManipulator'`
// during require — which crashes any screen that imports this file. We therefore
// load it lazily inside the function and degrade gracefully to the original URI.
type ImageManipulatorModule = typeof import('expo-image-manipulator');

let manipulatorModule: ImageManipulatorModule | null | undefined;

const getManipulator = (): ImageManipulatorModule | null => {
  if (manipulatorModule !== undefined) {
    return manipulatorModule;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    manipulatorModule = require('expo-image-manipulator') as ImageManipulatorModule;
  } catch (error) {
    console.warn('expo-image-manipulator native module unavailable; skipping compression:', error);
    manipulatorModule = null;
  }
  return manipulatorModule;
};

export interface CompressedImage {
  uri: string;
  width?: number;
  height?: number;
  compressed: boolean;
}

const DEFAULT_MAX_DIMENSION = 1024;
const DEFAULT_QUALITY = 0.6;

const getImageSize = (uri: string): Promise<{ width: number; height: number }> => {
  return new Promise((resolve, reject) => {
    Image.getSize(uri, (width, height) => resolve({ width, height }), reject);
  });
};

export async function compressImageForUpload(
  uri: string,
  options: { maxDimension?: number; quality?: number } = {}
): Promise<CompressedImage> {
  const maxDimension = options.maxDimension ?? DEFAULT_MAX_DIMENSION;
  const quality = options.quality ?? DEFAULT_QUALITY;

  const manipulator = getManipulator();
  if (!manipulator) {
    // Native module missing (e.g. stale dev build / Expo Go) — never block upload.
    return { uri, compressed: false };
  }

  try {
    const { width, height } = await getImageSize(uri);
    const longestSide = Math.max(width, height);
    const resize =
      longestSide > maxDimension
        ? width >= height
          ? { width: maxDimension }
          : { height: maxDimension }
        : undefined;

    const result = await manipulator.manipulateAsync(
      uri,
      resize ? [{ resize }] : [],
      {
        compress: quality,
        format: manipulator.SaveFormat.JPEG,
      }
    );

    return {
      uri: result.uri,
      width: result.width,
      height: result.height,
      compressed: result.uri !== uri || Boolean(resize),
    };
  } catch (error) {
    console.warn('Image compression failed, using original image:', error);
    return { uri, compressed: false };
  }
}

export async function compressMediaItemsForUpload<T extends { uri: string; type: 'image' | 'video' }>(
  items: T[]
): Promise<T[]> {
  const compressed = await Promise.all(
    items.map(async (item) => {
      if (item.type !== 'image') {
        return item;
      }

      const result = await compressImageForUpload(item.uri);
      return {
        ...item,
        uri: result.uri,
      };
    })
  );

  return compressed;
}
