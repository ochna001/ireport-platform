// Group testing packages explicitly opt into the PIN-protected hidden switcher.
const { readFileSync } = require('fs');
const keyFile = process.env.IREPORT_DATASET_API_KEY_FILE;
const datasetApiKey = keyFile ? readFileSync(keyFile, 'utf8').trim() : undefined;
if (keyFile && !/^[A-Za-z0-9_-]{43}$/.test(datasetApiKey)) {
  throw new Error('The shared dataset service key is invalid.');
}

module.exports = {
  ...require('./package.json').build,
  extraMetadata: {
    ireportTestTools: true,
    ...(datasetApiKey ? { ireportDatasetApiKey: datasetApiKey } : {}),
  },
  afterPack: async ({ appOutDir }) => {
    const { extractFile } = require('@electron/asar');
    const { join } = require('path');
    const metadata = JSON.parse(extractFile(join(appOutDir, 'resources', 'app.asar'), 'package.json').toString('utf8'));
    if (metadata.ireportTestTools !== true) {
      throw new Error('Testing package is missing the hidden role switcher flag.');
    }
    if (datasetApiKey && metadata.ireportDatasetApiKey !== datasetApiKey) {
      throw new Error('Testing package is missing the shared dataset API access.');
    }
    console.log(`Verified test tools enabled in packaged Admin ${metadata.version}`);
  },
};
