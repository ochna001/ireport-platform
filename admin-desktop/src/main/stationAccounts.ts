import { app, safeStorage } from 'electron';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { join } from 'path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const STANDARD_STATION_ACCOUNTS = [
  { username: 'bfpdesk', stationId: 5, agency: 'BFP', role: 'Desk Officer' },
  { username: 'bfpchief', stationId: 5, agency: 'BFP', role: 'Chief' },
  { username: 'pnpdesk', stationId: 6, agency: 'PNP', role: 'Desk Officer' },
  { username: 'pnpchief', stationId: 6, agency: 'PNP', role: 'Chief' },
  { username: 'mdrrmodesk', stationId: 7, agency: 'MDRRMO', role: 'Desk Officer' },
  { username: 'mdrrmochief', stationId: 7, agency: 'MDRRMO', role: 'Chief' },
] as const;

interface SavedAccount { username: string; userId: string; email: string; stationId: number; role: string; encryptedPassword: string }
const vaultPath = () => join(app.getPath('userData'), 'station-role-credentials.json');
export function readStationAccountVault(): SavedAccount[] {
  if (!existsSync(vaultPath())) return [];
  const vault = JSON.parse(readFileSync(vaultPath(), 'utf8'));
  if (vault.version !== 1 || !Array.isArray(vault.accounts)) throw new Error('The saved station logins could not be read. Register them again.');
  return vault.accounts;
}
function saveStationAccountVault(accounts: SavedAccount[]) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows credential encryption is unavailable.');
  const path = vaultPath();
  writeFileSync(`${path}.tmp`, JSON.stringify({ version: 1, accounts }), { encoding: 'utf8', mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}
export function savedStationCredential(username: string) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows credential encryption is unavailable.');
  const saved = readStationAccountVault().find(account => account.username === username);
  if (!saved) throw new Error('Register the station logins on this PC first.');
  try { return { ...saved, password: safeStorage.decryptString(Buffer.from(saved.encryptedPassword, 'base64')) }; }
  catch { throw new Error('These logins belong to a different Windows user. Register them again on this PC.'); }
}

/** Called explicitly during setup. The switcher itself never creates accounts. */
export async function provisionStandardStationAccounts(client: SupabaseClient, password: string) {
  if (!password || password.length < 8) throw new Error('Provide a station password of at least eight characters.');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows credential encryption is unavailable.');
  const { data: actor, error: actorError } = await client.from('profiles').select('id').eq('email', 'pin-admin@system.ireport.local').single();
  if (actorError || !actor) throw new Error('The system Admin profile could not be resolved.');
  const accounts: SavedAccount[] = [];
  for (const specification of STANDARD_STATION_ACCOUNTS) {
    const { data: station, error: stationError } = await client.from('agency_stations').select('id,agency_id,agencies(short_name)').eq('id', specification.stationId).single();
    const agency = Array.isArray(station?.agencies) ? station.agencies[0] : station?.agencies;
    if (stationError || agency?.short_name !== specification.agency) throw new Error(`Station configuration changed for ${specification.username}.`);
    const email = `${specification.username}@accounts.ireport.local`;
    const { data: existing, error: existingError } = await client.from('profiles').select('id').eq('email', email).maybeSingle();
    if (existingError) throw new Error(existingError.message);
    let userId: string;
    if (existing) {
      const { data, error } = await client.auth.admin.getUserById(existing.id);
      if (error || data.user?.app_metadata?.ireport_station_account !== true) throw new Error(`The email for ${specification.username} already belongs to another account.`);
      const { error: updateError } = await client.auth.admin.updateUserById(existing.id, { password, ban_duration: 'none' });
      if (updateError) throw new Error(updateError.message);
      userId = existing.id;
    } else {
      const { data, error } = await client.auth.admin.createUser({ email, password, email_confirm: true,
        user_metadata: { full_name: specification.username, role: specification.role }, app_metadata: { ireport_station_account: true } });
      if (error || !data.user) throw new Error(error?.message || `Could not create ${specification.username}.`);
      userId = data.user.id;
    }
    const { error: profileError } = await client.from('profiles').upsert({ id: userId, email, display_name: specification.username,
      login_username: specification.username, role: specification.role, agency_id: station!.agency_id, station_id: specification.stationId,
      account_disabled: false, disabled_at: null, disabled_reason: null, ...(!existing ? { status: 'off_duty' } : {}) }, { onConflict: 'id' });
    if (profileError) throw new Error(profileError.message);
    accounts.push({ username: specification.username, userId, email, role: specification.role, stationId: specification.stationId,
      encryptedPassword: safeStorage.encryptString(password).toString('base64') });
  }
  // Save access before retiring any old account, so a partial setup remains recoverable.
  saveStationAccountVault(accounts);
  const { data: result, error } = await client.rpc('standardize_station_accounts', { p_actor_id: actor.id, p_account_ids: accounts.map(account => account.userId) });
  if (error) throw new Error(error.message);
  const { data: disabled, error: disabledError } = await client.from('profiles').select('id').eq('account_disabled', true).in('role', ['Chief', 'Desk Officer']).neq('email', 'pin-admin@system.ireport.local');
  if (disabledError) throw new Error(disabledError.message);
  for (const old of disabled || []) {
    const { error: banError } = await client.auth.admin.updateUserById(old.id, { ban_duration: '876000h' });
    if (banError) throw new Error(`The old profile is disabled, but its Auth sign-in ban could not be saved: ${banError.message}`);
  }
  return { accounts: accounts.map(({ encryptedPassword: _secret, ...account }) => account), disabledCount: (disabled || []).length, changedCount: result?.disabled_count, vaultPath: vaultPath() };
}

export async function registerStationLogins(client: SupabaseClient, url: string, key: string, password: string) {
  if (!password) throw new Error('Enter the station account password.');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows credential encryption is unavailable.');
  const accounts: SavedAccount[] = [];
  for (const specification of STANDARD_STATION_ACCOUNTS) {
    const { data: profile, error } = await client.from('profiles').select('id,email,role,station_id,login_username,account_disabled').eq('login_username', specification.username).single();
    if (error || !profile || profile.account_disabled || profile.role !== specification.role || profile.station_id !== specification.stationId) throw new Error(`The ${specification.username} account is not available.`);
    const loginClient = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: login, error: loginError } = await loginClient.auth.signInWithPassword({ email: profile.email, password });
    if (loginError || login.user?.id !== profile.id) throw new Error(`Could not verify the password for ${specification.username}.`);
    await loginClient.auth.signOut({ scope: 'local' });
    accounts.push({ username: specification.username, userId: profile.id, email: profile.email, role: profile.role, stationId: profile.station_id,
      encryptedPassword: safeStorage.encryptString(password).toString('base64') });
  }
  saveStationAccountVault(accounts);
  return { registered: accounts.length };
}
