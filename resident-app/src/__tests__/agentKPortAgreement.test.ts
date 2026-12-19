/** Cross-project contract: resident v2 examples must match the canonical API. */

import * as fs from 'node:fs';
import * as path from 'node:path';

const residentRoot = path.resolve(__dirname, '../..');
const read = (...parts: string[]) => fs.readFileSync(path.join(residentRoot, ...parts), 'utf8');

describe('Agent K v2 local-port agreement', () => {
  it('keeps resident defaults and examples aligned with the canonical backend', () => {
    const config = read('lib', 'agentKConfig.ts');
    const envExample = read('.env.example');
    const localExample = read('.env.local.example');
    const backendExample = fs.readFileSync(
      path.resolve(residentRoot, '..', 'ireportAi-agentK-v1', '.env.example'),
      'utf8',
    );

    expect(config).toContain('const DEFAULT_V2_URL = `http://${ANDROID_EMULATOR_HOST}:8011`;');
    expect(config).toContain('`http://127.0.0.1:8011` automatically');
    expect(envExample).toContain('EXPO_PUBLIC_AGENT_K_V2_URL=http://10.0.2.2:8011');
    expect(localExample).toContain('EXPO_PUBLIC_AGENT_K_V2_URL=http://10.0.2.2:8011');
    expect(envExample).toContain('http://192.168.1.20:8011');
    expect(localExample).toContain('http://192.168.1.20:8011');
    expect(backendExample).toMatch(/^AGENT_K_PORT=8011$/m);
  });
});
