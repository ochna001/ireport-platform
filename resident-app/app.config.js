// Dynamic Expo config that reads from environment variables
// This replaces hardcoded values in app.json with env variables
const { withAndroidManifest, withAppBuildGradle } = require('@expo/config-plugins');

const isLocalHttpEndpoint = (value) => {
  if (!value) return false;

  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    const isPrivateAddress =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '10.0.2.2' ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host);

    return url.protocol === 'http:' && isPrivateAddress;
  } catch {
    return false;
  }
};

export default ({ config }) => {
  const usesLocalHttp = isLocalHttpEndpoint(
    process.env.EXPO_PUBLIC_AGENT_K_VERSION === 'v2'
      ? process.env.EXPO_PUBLIC_AGENT_K_V2_URL
      : process.env.EXPO_PUBLIC_AI_WORKER_URL,
  );

  const withLocalHttpPolicy = (pluginConfig) =>
    withAndroidManifest(pluginConfig, (manifestConfig) => {
      manifestConfig.modResults.manifest.application[0].$['android:usesCleartextTraffic'] =
        usesLocalHttp ? 'true' : 'false';
      return manifestConfig;
    });

  // Keep the local incremental-build fix when Expo regenerates android/.
  const withFreshEmbeddedUpdate = (pluginConfig) => withAppBuildGradle(pluginConfig, (gradleConfig) => {
    const marker = '// iReport: refresh embedded Expo update metadata for each release';
    if (!gradleConfig.modResults.contents.includes(marker)) {
      gradleConfig.modResults.contents += `\n${marker}\ntasks.matching { it.name == 'createReleaseUpdatesResources' }.configureEach {\n    outputs.upToDateWhen { false }\n}\n`;
    }
    return gradleConfig;
  });

  return {
    ...config,
    plugins: [
      ...(config.plugins || []),
      'expo-web-browser',
      withLocalHttpPolicy,
      withFreshEmbeddedUpdate,
    ],
    android: {
      ...config.android,
      config: {
        ...config.android?.config,
        googleMaps: {
          apiKey: process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY || '',
        },
      },
    },
    ios: {
      ...config.ios,
      config: {
        ...config.ios?.config,
        googleMapsApiKey: process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY || '',
      },
    },
  };
};
