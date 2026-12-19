import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';
import * as LocalAuthentication from 'expo-local-authentication';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { ClipboardPaste } from 'lucide-react-native';
import React, { useEffect, useRef, useState } from 'react';
import {
    ActivityIndicator,
    Alert,
    KeyboardAvoidingView,
    Platform,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    TouchableOpacity,
    View,
} from 'react-native';
import { Colors } from '../../constants/colors';
import type { User } from '@supabase/supabase-js';
import { clearSignupCredentials, takeSignupPassword } from '../../lib/pendingSignup';
import { supabase } from '../../lib/supabase';

const VerifyOtpScreen = () => {
  const router = useRouter();
  const { email, displayName, dateOfBirth, phoneNumber } = useLocalSearchParams<{
    email: string;
    displayName: string;
    dateOfBirth: string;
    phoneNumber: string;
  }>();
  const [otp, setOtp] = useState('');
  const [loading, setLoading] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(60);
  const [accountVerified, setAccountVerified] = useState(false);
  const verifiedUser = useRef<User | null>(null);
  const requestInProgress = useRef(false);
  const otpInput = useRef<TextInput | null>(null);

  useEffect(() => {
    if (resendCooldown > 0) {
      const timer = setInterval(() => setResendCooldown(resendCooldown - 1), 1000);
      return () => clearInterval(timer);
    }
  }, [resendCooldown]);

  useEffect(() => () => clearSignupCredentials(), []);

  // Manual clipboard paste button
  const handlePasteFromClipboard = async () => {
    if (loading || accountVerified) return;
    try {
      const text = await Clipboard.getStringAsync();
      const otpMatch = text.match(/\b\d{6}\b/);
      
      if (otpMatch) {
        const code = otpMatch[0];
        setOtp(code);
        otpInput.current?.blur();
        Alert.alert('Success', 'Code pasted from clipboard!');
      } else {
        Alert.alert('No Code Found', 'Clipboard does not contain a 6-digit code.');
      }
    } catch {
      Alert.alert('Error', 'Failed to read clipboard.');
    }
  };

  const handleOtpChange = (text: string) => {
    // One native input receives typing, clipboard paste and keyboard autofill.
    // The six visible boxes are only a display of this complete value.
    setOtp(text.replace(/\D/g, '').slice(0, 6));
  };

  const handleVerify = async () => {
    if (requestInProgress.current) return;
    if (!email) {
      Alert.alert('Error', 'Email not found. Please go back and start signup again.');
      return;
    }
    if (!verifiedUser.current && otp.length !== 6) {
      Alert.alert('Error', 'Please enter the complete 6-digit code.');
      return;
    }

    requestInProgress.current = true;
    setLoading(true);
    try {
      // Once verified, retry profile setup without consuming the OTP again.
      if (!verifiedUser.current) {
        const { data, error } = await supabase.auth.verifyOtp({ email, token: otp, type: 'signup' });
        if (error) throw error;
        if (!data.user || !data.session) throw new Error('Verification did not create a session. Please try again.');
        verifiedUser.current = data.user;
        setAccountVerified(true);
      }
      const user = verifiedUser.current;
      const name = displayName || user.user_metadata.full_name || null;
      const dob = dateOfBirth || user.user_metadata.date_of_birth || null;
      const phone = phoneNumber || user.user_metadata.phone_number || null;
      const { data: profileResult, error: profileError } = await supabase.rpc('update_user_profile_after_signup', {
        user_id: user.id,
        p_display_name: name,
        p_phone_number: phone,
        p_age: null, // The server calculates age from the date of birth.
        p_date_of_birth: dob,
      });
      if (profileError || !profileResult?.success) {
        throw new Error(profileError?.message || profileResult?.message || 'Could not save your profile. Please try again.');
      }

      // Claim anonymous guest incidents via SECURITY DEFINER RPC (direct UPDATE is blocked by RLS).
      // Keep the guest identifier if linking fails so the operation can be retried.
      try {
        const guestSessionId = await AsyncStorage.getItem('@guest_session_id');
        if (guestSessionId && guestSessionId !== user.id) {
          const { error: linkError } = await supabase.rpc('claim_guest_incidents', {
            p_guest_user_id: guestSessionId,
          });
          if (linkError) console.warn('Could not link guest reports:', linkError.message);
          else await AsyncStorage.removeItem('@guest_session_id');
        }
      } catch (error) {
        console.warn('Could not link guest reports:', error);
      }

      // This password was kept only in memory during signup, never in a route.
      const signupPassword = takeSignupPassword(email);
      try {
        const supported = await LocalAuthentication.hasHardwareAsync();
        const preference = await AsyncStorage.getItem('biometric_enabled');
        if (supported && preference !== 'false' && signupPassword) {
          await SecureStore.setItemAsync('biometric_email', email.trim().toLowerCase());
          await SecureStore.setItemAsync('biometric_password', signupPassword);
          await AsyncStorage.setItem('biometric_enabled', 'true');
        }
      } catch (error) {
        console.warn('Could not enable biometric login:', error);
      }
      // AuthProvider/AppContent handles session state and push registration.
      router.replace('/(tabs)');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Please try again.';
      Alert.alert(verifiedUser.current ? 'Finish Account Setup' : 'Verification Failed', message,
        verifiedUser.current ? [
          { text: 'Try Again' },
          { text: 'Edit Profile', onPress: () => router.replace('/(tabs)/profile') },
        ] : undefined);
    } finally {
      requestInProgress.current = false;
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (requestInProgress.current || resendCooldown > 0 || accountVerified) return;
    if (!email) {
      Alert.alert('Error', 'Email not found. Please go back and start signup again.');
      return;
    }
    requestInProgress.current = true;
    setLoading(true);
    try {
      const { error } = await supabase.auth.resend({ type: 'signup', email });
      if (error) throw error;
      setOtp('');
      setResendCooldown(60);
      Alert.alert('Code Sent', 'A new verification code has been sent to your email.');
    } catch (error) {
      Alert.alert('Could Not Resend', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      requestInProgress.current = false;
      setLoading(false);
    }
  };
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      style={styles.container}
    >
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <Text style={styles.title}>{accountVerified ? 'Finish Account Setup' : 'Verify Your Email'}</Text>
        <Text style={styles.subtitle}>
          {accountVerified ? 'Your email is verified. Tap Finish Setup to retry saving your profile.' : `Enter the 6-digit code sent to ${email}`}
        </Text>

        <View style={styles.otpContainer}>
          {Array.from({ length: 6 }, (_, index) => (
            <View
              key={index}
              style={styles.otpInput}
              accessible={false}
              pointerEvents="none"
            >
              <Text style={styles.otpDigit}>{otp[index] || ''}</Text>
            </View>
          ))}
          <TextInput
            ref={otpInput}
            style={styles.otpNativeInput}
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete={Platform.OS === 'android' ? 'sms-otp' : 'one-time-code'}
            autoCorrect={false}
            caretHidden
            selectTextOnFocus
            accessibilityLabel="6-digit email verification code"
            onChangeText={handleOtpChange}
            value={otp}
            editable={!loading && !accountVerified}
          />
        </View>

        <TouchableOpacity
          style={[styles.button, styles.primaryButton]}
          onPress={handleVerify}
          disabled={loading}
        >
          {loading ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.buttonText}>{accountVerified ? 'Finish Setup' : 'Verify Account'}</Text>
          )}
        </TouchableOpacity>

        <View style={styles.actionButtons}>
          <TouchableOpacity onPress={handlePasteFromClipboard} style={styles.pasteButton} disabled={loading || accountVerified}>
            <ClipboardPaste size={16} color={Colors.white} />
            <Text style={styles.pasteButtonText}>Paste Code</Text>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={handleResend}
            disabled={loading || resendCooldown > 0 || accountVerified}
            style={styles.resendButton}
          >
            <Text style={[styles.resendText, resendCooldown > 0 && styles.resendDisabledText]}>
              {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend Code'}
            </Text>
          </TouchableOpacity>
        </View>

        <TouchableOpacity onPress={() => router.back()} style={styles.backButton}>
            <Text style={styles.backButtonText}>← Go Back </Text>
        </TouchableOpacity>

      </ScrollView>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  title: {
    fontSize: 28,
    fontWeight: 'bold',
    color: Colors.primary,
    marginBottom: 12,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 16,
    color: Colors.text.secondary,
    marginBottom: 32,
    textAlign: 'center',
    paddingHorizontal: 20,
  },
  otpContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    width: '100%',
    gap: 8,
    marginBottom: 32,
  },
  otpInput: {
    flex: 1,
    minWidth: 0,
    height: 56,
    borderWidth: 1,
    borderColor: Colors.secondary,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.white,
  },
  otpDigit: {
    fontSize: 22,
    fontWeight: '600',
    color: Colors.text.primary,
  },
  otpNativeInput: {
    ...StyleSheet.absoluteFillObject,
    // Android can paint composing/autofill text despite a transparent color.
    // Hide the whole native layer; the six boxes above display its value.
    opacity: 0,
    color: 'transparent',
    backgroundColor: 'transparent',
    fontSize: 22,
  },
  button: {
    borderRadius: 12,
    padding: 16,
    alignItems: 'center',
    width: '100%',
  },
  primaryButton: {
    backgroundColor: Colors.primary,
  },
  buttonText: {
    color: Colors.white,
    fontSize: 16,
    fontWeight: '600',
  },
  actionButtons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    justifyContent: 'space-between',
    alignItems: 'center',
    width: '100%',
    marginTop: 24,
  },
  pasteButton: {
    minHeight: 44,
    paddingVertical: 12,
    paddingHorizontal: 16,
    backgroundColor: Colors.secondary,
    borderRadius: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  pasteButtonText: {
    color: Colors.white,
    fontSize: 14,
    fontWeight: '600',
  },
  resendText: {
    color: Colors.primary,
    fontSize: 15,
    textDecorationLine: 'underline',
  },
  resendButton: {
    minHeight: 44,
    justifyContent: 'center',
    marginLeft: 'auto',
  },
  resendDisabledText: {
    color: Colors.text.secondary,
    textDecorationLine: 'none',
  },
  backButton: {
    marginTop: 32,
  },
  backButtonText: {
    fontSize: 16,
    color: Colors.text.secondary,
  }
});

export default VerifyOtpScreen;
