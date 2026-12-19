jest.mock('../../lib/supabase', () => ({ supabase: { auth: { getSession: jest.fn() } } }));

import { getAuthenticatedCallUserId } from '../../lib/callSessions';
import { supabase } from '../../lib/supabase';

describe('call caller identity', () => {
  beforeEach(() => jest.clearAllMocks());

  it('uses the current signed-in caller without creating another guest', async () => {
    const signIn = jest.fn();
    expect(await getAuthenticatedCallUserId('resident-id', false, signIn)).toBe('resident-id');
    expect(signIn).not.toHaveBeenCalled();
  });

  it('reads the authenticated guest created by sign-in instead of stale React session state', async () => {
    const signIn = jest.fn(async () => {});
    (supabase.auth.getSession as jest.Mock).mockResolvedValue({ data: { session: { user: { id: 'fresh-guest' } } }, error: null });
    expect(await getAuthenticatedCallUserId(undefined, true, signIn)).toBe('fresh-guest');
    expect(signIn).toHaveBeenCalledTimes(1);
  });

  it('does not create a callerless call when anonymous sign-in produces no session', async () => {
    (supabase.auth.getSession as jest.Mock).mockResolvedValue({ data: { session: null }, error: null });
    await expect(getAuthenticatedCallUserId(undefined, true, async () => {})).rejects.toThrow('Guest sign-in did not create');
  });

  it('requires sign-in when the user has not selected guest mode', async () => {
    await expect(getAuthenticatedCallUserId(undefined, false, async () => {})).rejects.toThrow('Please sign in');
  });
});
