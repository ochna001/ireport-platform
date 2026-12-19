import type { SupabaseClient } from '@supabase/supabase-js';

export const PIN_ADMIN_EMAIL = 'pin-admin@system.ireport.local';

/** Exchange the desktop's existing privileged configuration for a temporary
 * user session. Neither the credential nor the one-use link reaches React. */
export async function establishPinAdminSession(options: {
  issuer: SupabaseClient;
  sessionClient: SupabaseClient;
  profileId: string;
}): Promise<string> {
  const { issuer, sessionClient, profileId } = options;
  const { data, error } = await issuer.auth.admin.getUserById(profileId);
  const user = data?.user;
  if (error || !user || user.id !== profileId || user.email !== PIN_ADMIN_EMAIL) {
    throw new Error('PIN Admin identity could not be verified.');
  }
  // app_metadata is only writable by privileged Auth administration.
  if (user.app_metadata?.ireport_pin_admin !== true) {
    const { error: markerError } = await issuer.auth.admin.updateUserById(profileId, {
      app_metadata: { ...user.app_metadata, ireport_pin_admin: true },
    });
    if (markerError) throw new Error('PIN Admin online access could not be prepared.');
  }
  const { data: link, error: linkError } = await issuer.auth.admin.generateLink({
    type: 'magiclink', email: PIN_ADMIN_EMAIL,
  });
  const tokenHash = link?.properties?.hashed_token;
  if (linkError || !tokenHash || link?.user?.id !== profileId) {
    throw new Error('PIN Admin online sign-in could not be started.');
  }
  // generateLink does not send email. Consume its one-use hash directly.
  const { data: login, error: loginError } = await sessionClient.auth.verifyOtp({
    type: 'magiclink', token_hash: tokenHash,
  });
  if (loginError || login?.user?.id !== profileId || !login?.session?.access_token) {
    await sessionClient.auth.signOut({ scope: 'local' });
    throw new Error('PIN Admin online sign-in could not be verified.');
  }
  return login.session.access_token;
}
