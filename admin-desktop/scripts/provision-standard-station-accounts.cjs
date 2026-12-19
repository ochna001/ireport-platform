// Explicit one-time setup; credentials are supplied in the process environment.
const { app } = require('electron');
const { join, resolve } = require('path');
const { buildSync } = require('esbuild');
const { createClient } = require('@supabase/supabase-js');
require('dotenv').config({ path: resolve(__dirname, '../.env'), quiet: true });
app.setName('ireport-admin');
app.setPath('userData', join(app.getPath('appData'), 'ireport-admin'));
app.whenReady().then(async () => {
  const compiled = join(app.getPath('temp'), `ireport-station-setup-${process.pid}.cjs`);
  try {
    if (!process.argv.includes('--apply')) throw new Error('This operation requires --apply.');
    const url = process.env.SUPABASE_URL || process.env.EXPO_PUBLIC_SUPABASE_URL || process.env.VITE_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
    if (!url || !key) throw new Error('Supabase configuration is missing.');
    buildSync({ entryPoints: [resolve(__dirname, '../src/main/stationAccounts.ts')], outfile: compiled, bundle: true, platform: 'node', format: 'cjs', external: ['electron'] });
    const { provisionStandardStationAccounts } = require(compiled);
    const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const result = await provisionStandardStationAccounts(client, process.env.IREPORT_STATION_PASSWORD);
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error.message); process.exitCode = 1;
  } finally {
    require('fs').rmSync(compiled, { force: true });
    app.exit(process.exitCode || 0);
  }
});
