import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Alert, FlatList, StyleSheet, Text, TouchableOpacity } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import VerifyOtpScreen from '../../../app/screens/VerifyOtpScreen';
import LoginScreen from '../../../app/screens/LoginScreen';
import SignUpScreen from '../../../app/screens/SignUpScreen';
import AuthCallbackScreen from '../../../app/auth/callback';
import { AuthProvider, useAuth } from '../../../contexts/AuthProvider';
import { completeOAuthSignIn } from '../../../lib/oauthSession';
import { clearSignupCredentials, rememberSignupCredentials, takeSignupPassword } from '../../../lib/pendingSignup';
import { supabase } from '../../../lib/supabase';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
let mockParams: Record<string, string> = { email: 'resident@example.com' };
let mockIncomingUrl: string | null = null;
let mockAuthListener: (event: string, session: any) => void = () => {};
const mockUser = { id: 'resident-id', email: 'resident@example.com', user_metadata: {
  full_name: 'Resident Example', date_of_birth: '2000-01-01', phone_number: '09171234567',
} };
const mockQuery: any = {
  select: jest.fn(() => mockQuery), eq: jest.fn(() => mockQuery), limit: jest.fn(() => mockQuery),
  maybeSingle: jest.fn(), update: jest.fn(() => mockQuery),
};

jest.mock('expo-router', () => ({
  useRouter: () => mockRouter, useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: any) => jest.requireActual<typeof import('react')>('react').useEffect(effect, [effect]),
}));
jest.mock('expo-clipboard', () => ({ getStringAsync: jest.fn() }));
jest.mock('expo-linking', () => ({
  useURL: () => mockIncomingUrl,
  parse: (url: string) => ({ queryParams: Object.fromEntries(new URL(url).searchParams) }),
}));
jest.mock('expo-local-authentication', () => ({ hasHardwareAsync: jest.fn(), authenticateAsync: jest.fn() }));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: jest.fn(), openAuthSessionAsync: jest.fn() }));
jest.mock('lucide-react-native', () => Object.fromEntries(
  ['Calendar', 'CheckSquare', 'Eye', 'EyeOff', 'Square', 'X', 'Fingerprint', 'Globe', 'ClipboardPaste'].map(name => [name, () => null]),
));
jest.mock('react-native-svg', () => ({ __esModule: true, default: () => null, Path: () => null }));
jest.mock('../../../lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      verifyOtp: jest.fn(), resend: jest.fn(), signInWithPassword: jest.fn(), signUp: jest.fn(),
      setSession: jest.fn(), exchangeCodeForSession: jest.fn(), getSession: jest.fn(),
      onAuthStateChange: jest.fn((listener) => {
        mockAuthListener = listener;
        return { data: { subscription: { unsubscribe: jest.fn() } } };
      }),
    },
    rpc: jest.fn(), from: () => mockQuery,
  },
}));
jest.mock('../../../contexts/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'en', setLanguage: jest.fn(), t: (key: string) => key }),
}));

const mockAuth = supabase.auth as unknown as Record<string, jest.Mock>;
const mockRpc = supabase.rpc as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { email: 'resident@example.com' };
  mockIncomingUrl = null;
  clearSignupCredentials();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  (LocalAuthentication.hasHardwareAsync as jest.Mock).mockResolvedValue(false);
  (LocalAuthentication.authenticateAsync as jest.Mock).mockResolvedValue({ success: true });
  (SecureStore.getItemAsync as jest.Mock).mockResolvedValue(null);
  (SecureStore.setItemAsync as jest.Mock).mockResolvedValue(undefined);
  mockAuth.verifyOtp.mockResolvedValue({ data: { user: mockUser, session: { user: mockUser } }, error: null });
  mockAuth.resend.mockResolvedValue({ error: null });
  mockAuth.signInWithPassword.mockResolvedValue({ data: { session: { user: mockUser } }, error: null });
  mockAuth.getSession.mockResolvedValue({ data: { session: null }, error: null });
  mockAuth.setSession.mockResolvedValue({ error: null });
  mockAuth.exchangeCodeForSession.mockResolvedValue({ error: null });
  mockRpc.mockResolvedValue({ data: { success: true }, error: null });
  mockQuery.maybeSingle.mockResolvedValue({ data: null, error: null });
});

afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

test('native paste and Paste Code both keep all six OTP digits', async () => {
  const screen = render(<VerifyOtpScreen />);
  const input = screen.getByLabelText('6-digit email verification code');
  expect(StyleSheet.flatten(input.props.style).opacity).toBe(0);
  fireEvent.changeText(input, '123456');
  expect(input.props.value).toBe('123456');
  (Clipboard.getStringAsync as jest.Mock).mockResolvedValue('Your code is 654321.');
  fireEvent.press(screen.getByText('Paste Code'));
  await waitFor(() => expect(input.props.value).toBe('654321'));
  for (const digit of '654321') expect(screen.getByText(digit)).toBeTruthy();
  fireEvent.press(screen.getByText('Verify Account'));
  await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)'));
  expect(mockAuth.verifyOtp).toHaveBeenCalledWith({ email: 'resident@example.com', token: '654321', type: 'signup' });
  expect(mockRpc).toHaveBeenCalledWith('update_user_profile_after_signup', expect.objectContaining({
    p_display_name: 'Resident Example', p_phone_number: '09171234567', p_date_of_birth: '2000-01-01',
  }));
});

test('a failed profile save retries without consuming the OTP twice', async () => {
  mockRpc.mockResolvedValueOnce({ data: { success: false, message: 'Try again' }, error: null });
  const screen = render(<VerifyOtpScreen />);
  fireEvent.changeText(screen.getByLabelText('6-digit email verification code'), '123456');
  fireEvent.press(screen.getByText('Verify Account'));
  await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Finish Account Setup', 'Try again', expect.any(Array)));
  fireEvent.press(screen.getByText('Finish Setup'));
  await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)'));
  expect(mockAuth.verifyOtp).toHaveBeenCalledTimes(1);
  expect(mockRpc).toHaveBeenCalledTimes(2);
});

test('an OTP network failure releases loading and allows another attempt', async () => {
  mockAuth.verifyOtp.mockRejectedValueOnce(new Error('Network unavailable'));
  const screen = render(<VerifyOtpScreen />);
  fireEvent.changeText(screen.getByLabelText('6-digit email verification code'), '123456');
  fireEvent.press(screen.getByText('Verify Account'));
  await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Verification Failed', 'Network unavailable', undefined));
  fireEvent.press(screen.getByText('Verify Account'));
  await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)'));
  expect(mockAuth.verifyOtp).toHaveBeenCalledTimes(2);
});

test('an incomplete OTP never reaches the verification API', () => {
  const screen = render(<VerifyOtpScreen />);
  fireEvent.changeText(screen.getByLabelText('6-digit email verification code'), '123');
  fireEvent.press(screen.getByText('Verify Account'));
  expect(mockAuth.verifyOtp).not.toHaveBeenCalled();
});

function fillLogin(screen: ReturnType<typeof render>) {
  fireEvent.changeText(screen.getByPlaceholderText('login.email'), ' Resident@Example.com ');
  fireEvent.changeText(screen.getByPlaceholderText('login.password'), 'secret-password');
}

test('normal login recovers after a rejected request and normalizes the email', async () => {
  mockAuth.signInWithPassword.mockRejectedValueOnce(new Error('Network unavailable'));
  const screen = render(<LoginScreen />);
  fillLogin(screen);
  fireEvent.press(screen.getByText('login.signIn'));
  await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('login.failed', 'Network unavailable'));
  fireEvent.press(screen.getByText('login.signIn'));
  await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)'));
  expect(mockAuth.signInWithPassword).toHaveBeenLastCalledWith({ email: 'resident@example.com', password: 'secret-password' });
});

test('biometric storage failure does not block a successful password login', async () => {
  (LocalAuthentication.hasHardwareAsync as jest.Mock).mockResolvedValue(true);
  (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('Storage unavailable'));
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const screen = render(<LoginScreen />);
  fillLogin(screen);
  fireEvent.press(screen.getByText('login.signIn'));
  await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)'));
  expect(warn).toHaveBeenCalled();
});

test('an unconfirmed email can resend a code and resume signup', async () => {
  mockAuth.signInWithPassword.mockResolvedValueOnce({ data: {}, error: { code: 'email_not_confirmed' } });
  const screen = render(<LoginScreen />);
  fillLogin(screen);
  fireEvent.press(screen.getByText('login.signIn'));
  await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Verify Your Email', expect.any(String), expect.any(Array)));
  const buttons = (Alert.alert as jest.Mock).mock.calls.at(-1)[2];
  await act(async () => { await buttons.find((button: any) => button.text === 'Send Code').onPress(); });
  expect(mockAuth.resend).toHaveBeenCalledWith({ type: 'signup', email: 'resident@example.com' });
  expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/screens/VerifyOtpScreen', params: { email: 'resident@example.com' } });
});

test('a biometric network error keeps saved credentials', async () => {
  await AsyncStorage.setItem('biometric_enabled', 'true');
  (LocalAuthentication.hasHardwareAsync as jest.Mock).mockResolvedValue(true);
  (SecureStore.getItemAsync as jest.Mock).mockImplementation(async (key: string) => key === 'biometric_email' ? 'resident@example.com' : 'saved-password');
  mockAuth.signInWithPassword.mockResolvedValueOnce({ data: {}, error: Object.assign(new Error('Network unavailable'), { code: 'fetch_error' }) });
  const screen = render(<LoginScreen />);
  fireEvent.press(await screen.findByText('login.biometric'));
  await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('login.failed', 'Network unavailable'));
  expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
});

test('browser and deep-link versions of one OAuth code exchange it once', async () => {
  await Promise.all([
    completeOAuthSignIn('ireportv1://auth/callback?code=single-use-test-code'),
    completeOAuthSignIn('ireportv1://auth/callback#code=single-use-test-code'),
  ]);
  expect(mockAuth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
});

test('an OAuth callback without credentials is rejected', async () => {
  await expect(completeOAuthSignIn('ireportv1://auth/callback')).rejects.toThrow('did not include a session');
});

test('an empty callback screen accepts sign-in already completed by the browser', async () => {
  mockParams = {};
  mockAuth.getSession.mockResolvedValue({ data: { session: { user: mockUser } }, error: null });
  render(<AuthCallbackScreen />);
  await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)'));
  expect(Alert.alert).not.toHaveBeenCalled();
});

test('the callback waits for delayed deep-link credentials instead of showing failure', async () => {
  mockParams = {};
  const screen = render(<AuthCallbackScreen />);
  await act(async () => {});
  expect(Alert.alert).not.toHaveBeenCalled();
  mockIncomingUrl = 'ireportv1://auth/callback?code=delayed-screen-code';
  mockAuth.getSession.mockResolvedValue({ data: { session: { user: mockUser } }, error: null });
  screen.rerender(<AuthCallbackScreen />);
  await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)'));
  expect(mockAuth.exchangeCodeForSession).toHaveBeenCalledWith('delayed-screen-code');
  expect(Alert.alert).not.toHaveBeenCalled();
});

test('a browser sign-in completing while the empty callback waits succeeds silently', async () => {
  mockParams = {};
  render(<AuthCallbackScreen />);
  await act(async () => {});
  act(() => mockAuthListener('SIGNED_IN', { user: mockUser }));
  expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)');
  expect(Alert.alert).not.toHaveBeenCalled();
});

test('an empty callback with no successful sign-in eventually reports failure', async () => {
  jest.useFakeTimers();
  mockParams = {};
  render(<AuthCallbackScreen />);
  await act(async () => {});
  expect(Alert.alert).not.toHaveBeenCalled();
  await act(async () => { jest.advanceTimersByTime(5000); });
  expect(Alert.alert).toHaveBeenCalledWith('Sign in failed', expect.any(String));
  expect(mockRouter.replace).toHaveBeenCalledWith('/screens/LoginScreen');
});

test('an unmounted callback cannot show a stale failure alert', async () => {
  mockParams = { code: 'unmounted-screen-code' };
  let rejectExchange!: (error: Error) => void;
  mockAuth.exchangeCodeForSession.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectExchange = reject; }));
  const screen = render(<AuthCallbackScreen />);
  screen.unmount();
  await act(async () => { rejectExchange(new Error('Late failure')); });
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(mockRouter.replace).not.toHaveBeenCalled();
});

test('signup password stays in memory and can only be taken once for the matching email', () => {
  rememberSignupCredentials(' Resident@Example.com ', 'secret');
  expect(takeSignupPassword('resident@example.com')).toBe('secret');
  expect(takeSignupPassword('resident@example.com')).toBeUndefined();
  rememberSignupCredentials('resident@example.com', 'secret');
  expect(takeSignupPassword('other@example.com')).toBeUndefined();
});

function GuestProbe() {
  const auth = useAuth();
  return <>
    <Text>{auth.loading ? 'restoring' : auth.isGuestMode ? 'guest' : 'not guest'}</Text>
    <TouchableOpacity onPress={auth.exitGuestMode}><Text>Exit guest</Text></TouchableOpacity>
  </>;
}

test('INITIAL_SESSION with no session preserves guest browsing, and exit clears context', async () => {
  await AsyncStorage.setItem('@guest_mode', 'true');
  const screen = render(<AuthProvider><GuestProbe /></AuthProvider>);
  await screen.findByText('guest');
  act(() => mockAuthListener('INITIAL_SESSION', null));
  expect(screen.getByText('guest')).toBeTruthy();
  expect(await AsyncStorage.getItem('@guest_mode')).toBe('true');
  fireEvent.press(screen.getByText('Exit guest'));
  await screen.findByText('not guest');
  expect(await AsyncStorage.getItem('@guest_mode')).toBeNull();
});

test('signup keeps profile details and excludes the password from navigation', async () => {
  mockAuth.signUp.mockResolvedValue({ data: { user: { ...mockUser, identities: [{ provider: 'email' }] }, session: null }, error: null });
  const screen = render(<SignUpScreen />);
  fireEvent.changeText(screen.getByPlaceholderText('Full Name'), 'Resident Example');
  fireEvent.changeText(screen.getByPlaceholderText('Email'), 'Resident@Example.com');
  fireEvent.changeText(screen.getByPlaceholderText('Phone Number (09XX-XXX-XXXX)'), '09171234567');
  fireEvent.changeText(screen.getByPlaceholderText('Password'), 'secret-password');
  fireEvent.changeText(screen.getByPlaceholderText('Confirm Password'), 'secret-password');
  fireEvent.press(screen.getByText('Date of Birth'));
  // Invoke the picker row callback directly because FlatList virtualizes old years.
  const list = screen.UNSAFE_getByType(FlatList);
  act(() => list.props.renderItem({ item: 2000 }).props.onPress());
  fireEvent.press(screen.getByText('January'));
  fireEvent.press(screen.getByText('1'));
  fireEvent.press(screen.getByText(/I agree to the/));
  fireEvent.press(screen.getByText('Sign Up'));
  await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
  const params = mockRouter.push.mock.calls[0][0].params;
  expect(params).toEqual({ email: 'resident@example.com', displayName: 'Resident Example', dateOfBirth: '2000-01-01', phoneNumber: '09171234567' });
  expect(mockAuth.signUp).toHaveBeenCalledWith(expect.objectContaining({ options: { data: {
    full_name: 'Resident Example', date_of_birth: '2000-01-01', phone_number: '09171234567',
  } } }));
});
