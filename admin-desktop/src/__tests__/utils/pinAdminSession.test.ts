import { describe, expect, it, vi } from 'vitest';
import { establishPinAdminSession, PIN_ADMIN_EMAIL } from '../../main/pinAdminSession';

function fixture() {
  const user = { id: 'pin-admin', email: PIN_ADMIN_EMAIL, app_metadata: { existing: true } };
  const admin = {
    getUserById: vi.fn().mockResolvedValue({ data: { user } }),
    updateUserById: vi.fn().mockResolvedValue({ error: null }),
    generateLink: vi.fn().mockResolvedValue({ data: { user, properties: { hashed_token: 'one-use-hash' } } }),
  };
  const auth = {
    verifyOtp: vi.fn().mockResolvedValue({ data: { user, session: { access_token: 'temporary-session' } } }),
    signOut: vi.fn().mockResolvedValue({ error: null }),
  };
  const options = { issuer: { auth: { admin } } as any, sessionClient: { auth } as any, profileId: user.id };
  return { user, admin, auth, options };
}

describe('portable PIN Admin authentication', () => {
  it('exchanges the dedicated system identity for a user token without an Agent K key', async () => {
    const { admin, auth, options } = fixture();
    await expect(establishPinAdminSession(options)).resolves.toBe('temporary-session');
    expect(admin.updateUserById).toHaveBeenCalledWith('pin-admin', { app_metadata: { existing: true, ireport_pin_admin: true } });
    expect(admin.generateLink).toHaveBeenCalledWith({ type: 'magiclink', email: PIN_ADMIN_EMAIL });
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: 'magiclink', token_hash: 'one-use-hash' });
  });

  it('rejects a different identity before creating any sign-in link', async () => {
    const { user, admin, auth, options } = fixture();
    user.email = 'another@example.com';
    await expect(establishPinAdminSession(options)).rejects.toThrow('identity could not be verified');
    expect(admin.generateLink).not.toHaveBeenCalled();
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it('fails closed if the privileged marker cannot be provisioned', async () => {
    const { admin, auth, options } = fixture();
    admin.updateUserById.mockResolvedValue({ error: { message: 'internal detail' } });
    await expect(establishPinAdminSession(options)).rejects.toThrow('online access could not be prepared');
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it('clears an unexpected session identity instead of using it', async () => {
    const { auth, options } = fixture();
    auth.verifyOtp.mockResolvedValue({ data: { user: { id: 'wrong-user' }, session: { access_token: 'wrong-token' } } });
    await expect(establishPinAdminSession(options)).rejects.toThrow('sign-in could not be verified');
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
});
