/**
 * Fail-closed preflight for the Agent K values that Expo embeds in a build.
 *
 * Usage:
 *   npm run check:agent-k-config -- --expect v1
 *   npm run check:agent-k-config -- --expect v2 --env-file .env.local
 *
 * The script prints only the selected version and an endpoint class. It never
 * prints URLs, tokens, keys, or resident data.
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseEnvFiles } from '@expo/env';

const args = process.argv.slice(2);
const expectIndex = args.indexOf('--expect');
const expected = expectIndex >= 0 ? args[expectIndex + 1] : undefined;
const envFileIndex = args.indexOf('--env-file');
const envFileArg = envFileIndex >= 0 ? args[envFileIndex + 1] : undefined;

if (
  (expected !== 'v1' && expected !== 'v2') ||
  (envFileIndex >= 0 && (!envFileArg || envFileArg.startsWith('--')))
) {
  console.error('Usage: npm run check:agent-k-config -- --expect v1|v2 [--env-file <path>]');
  process.exit(2);
}

let config = process.env;
if (envFileArg) {
  const envFile = path.resolve(process.cwd(), envFileArg);
  if (!fs.existsSync(envFile) || !fs.statSync(envFile).isFile()) {
    console.error('Agent K build config rejected: the requested env file was not found.');
    process.exit(1);
  }
  // Expo's own parser provides the same dotenv quoting and variable-expansion
  // behavior as the resident build. Explicit profile values win over ambient
  // shell values so a stale shell cannot silently select v1.
  const discovered = parseEnvFiles([envFile], { systemEnv: {} });
  const expansionEnv = { ...process.env };
  for (const name of Object.keys(discovered.env)) {
    delete expansionEnv[name];
  }
  const parsed = parseEnvFiles([envFile], { systemEnv: expansionEnv });
  config = { ...process.env, ...parsed.env };
}

const rawVersion = config.EXPO_PUBLIC_AGENT_K_VERSION;
const resolvedVersion = rawVersion === 'v2' ? 'v2' : 'v1';
if (resolvedVersion !== expected) {
  console.error(`Agent K build config rejected: expected ${expected}, resolved ${resolvedVersion}.`);
  process.exit(1);
}

const forbiddenPublicSecrets = [
  'EXPO_PUBLIC_SUPABASE_SERVICE_ROLE_KEY',
  'EXPO_PUBLIC_AGENT_K_API_KEY',
  'EXPO_PUBLIC_AI_WORKER_API_KEY',
  'EXPO_PUBLIC_AI_WORKER_INTERNAL_KEY',
];
for (const name of forbiddenPublicSecrets) {
  if ((config[name] || '').trim()) {
    console.error(`Agent K build config rejected: forbidden public variable ${name} is set.`);
    process.exit(1);
  }
}

let endpointClass = 'preserved v1 endpoint';
if (resolvedVersion === 'v2') {
  const rawV2 = (config.EXPO_PUBLIC_AGENT_K_V2_URL || '').trim().replace(/\/+$/, '');
  const rawV1 = (config.EXPO_PUBLIC_AI_WORKER_URL || '').trim().replace(/\/+$/, '');
  if (!rawV2) {
    console.error('Agent K build config rejected: EXPO_PUBLIC_AGENT_K_V2_URL is required for v2 builds.');
    process.exit(1);
  }
  let parsed;
  try {
    parsed = new URL(rawV2);
  } catch {
    console.error('Agent K build config rejected: the v2 URL is invalid.');
    process.exit(1);
  }
  const host = parsed.hostname.toLowerCase();
  const localHosts = new Set(['localhost', '127.0.0.1', '10.0.2.2']);
  const local = localHosts.has(host) || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  if ((rawV1 && rawV1.toLowerCase() === rawV2.toLowerCase()) || host === 'agent-k.example.com') {
    console.error('Agent K build config rejected: the v2 URL resolves to the preserved v1 endpoint.');
    process.exit(1);
  }
  if (!local && parsed.protocol !== 'https:') {
    console.error('Agent K build config rejected: a remote v2 endpoint must use HTTPS.');
    process.exit(1);
  }
  endpointClass = local ? 'local development endpoint' : 'remote HTTPS endpoint';
}

console.log(`Agent K build config OK: version=${resolvedVersion}; endpoint=${endpointClass}.`);
