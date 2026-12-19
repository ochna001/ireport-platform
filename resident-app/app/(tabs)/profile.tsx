import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { Calendar, CheckSquare, X } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  RefreshControl,
  ScrollView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View
} from 'react-native';
import AppHeader from '../../components/AppHeader';
import { AccRow, MiniCard } from '../../components/design';
import { Colors } from '../../constants/colors';
import { Design, DesignStatus } from '../../constants/designTokens';
import { Type } from '../../constants/theme';
import { useAuth } from '../../contexts/AuthProvider';
import { useLanguage } from '../../contexts/LanguageProvider';
import {
  checkNotificationPermissions,
  registerForPushNotifications,
  removeAllUserTokens,
  removeDevicePushTokens,
  removePushToken
} from '../../lib/notifications';
import {
  formatPhilippineMobileNumber,
  getPhoneValidationMessage,
  isValidPersonName,
  isValidPhilippineMobileNumber,
  normalizePhilippineMobileNumber,
  sanitizeName
} from '../../lib/inputValidation';
import { useResidentDesignScale } from '../../hooks/useResidentDesignScale';
import { supabase } from '../../lib/supabase';

export default function ProfileScreen() {
  const router = useRouter();
  const { session, isAnonymous, isGuestMode, exitGuestMode } = useAuth();
  const { language, setLanguage, t } = useLanguage();
  const { value, font } = useResidentDesignScale();
  const [showLanguageModal, setShowLanguageModal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [email, setEmail] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState<Date | null>(null);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [selectedYear, setSelectedYear] = useState<number>(2000);
  const [selectedMonth, setSelectedMonth] = useState<number>(0);
  const [selectedDay, setSelectedDay] = useState<number>(1);
  const [pickerStep, setPickerStep] = useState<'year' | 'month' | 'day'>('year');
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const [biometricEnabled, setBiometricEnabled] = useState(true); // On by default
  const [personalDetailsExpanded, setPersonalDetailsExpanded] = useState(false);
  const [preferencesExpanded, setPreferencesExpanded] = useState(false);
  const [showNotificationsModal, setShowNotificationsModal] = useState(false);
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  const [savingPreferences, setSavingPreferences] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notificationPermissionGranted, setNotificationPermissionGranted] = useState(false);
  const [checkingPermissions, setCheckingPermissions] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [phoneTouched, setPhoneTouched] = useState(false);
  const [nameTouched, setNameTouched] = useState(false);

  useEffect(() => {
    if (session?.user) {
      fetchProfile();
    } else {
      setLoading(false);
    }
  }, [session]);

  const fetchProfile = async () => {
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', session?.user?.id)
        .single();

      if (error && error.code !== 'PGRST116') {
        throw error;
      }

      if (data) {
        setDisplayName(data.display_name || '');
        setPhoneNumber(formatPhilippineMobileNumber(data.phone_number || ''));
        setEmail(data.email || session?.user?.email || '');
        if (data.date_of_birth) {
          setDateOfBirth(new Date(data.date_of_birth));
        }
        // Get preferences from metadata - default to hidden (must be explicitly true)
        const metadata = session?.user?.user_metadata;
        setNotificationsEnabled(metadata?.notifications_enabled !== false);
      } else {
        setEmail(session?.user?.email || '');
      }
      
      // Load biometric preference - default ON if not set yet
      const biometricPref = await AsyncStorage.getItem('biometric_enabled');
      if (biometricPref === null) {
        await AsyncStorage.setItem('biometric_enabled', 'true');
        setBiometricEnabled(true);
      } else {
        setBiometricEnabled(biometricPref === 'true');
      }
      
      // Check notification permissions
      const permStatus = await checkNotificationPermissions();
      setNotificationPermissionGranted(permStatus.granted);
      
    } catch (error: any) {
      console.error('Error fetching profile:', error);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await fetchProfile();
  };

  const calculateAge = (dob: Date | null): number | null => {
    if (!dob) return null;
    const birthDate = new Date(dob);
    const today = new Date();
    // Use UTC methods for consistent age calculation
    let age = today.getFullYear() - birthDate.getUTCFullYear();
    const monthDiff = today.getMonth() - birthDate.getUTCMonth();
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getUTCDate())) {
      age--;
    }
    return age;
  };

  const generateYears = () => {
    const currentYear = new Date().getFullYear();
    const years = [];
    for (let year = currentYear; year >= 1900; year--) {
      years.push(year);
    }
    return years;
  };

  const generateMonths = () => [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  const generateDays = () => {
    const daysInMonth = new Date(selectedYear, selectedMonth + 1, 0).getDate();
    const days = [];
    for (let day = 1; day <= daysInMonth; day++) {
      days.push(day);
    }
    return days;
  };

  const handleYearSelect = (year: number) => {
    setSelectedYear(year);
    setPickerStep('month');
  };

  const handleMonthSelect = (month: number) => {
    setSelectedMonth(month);
    setPickerStep('day');
  };

  const handleDaySelect = (day: number) => {
    setSelectedDay(day);
    // Create date at noon UTC to avoid timezone issues
    const dateString = `${selectedYear}-${String(selectedMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}T12:00:00.000Z`;
    const date = new Date(dateString);
    setDateOfBirth(date);
    setShowDatePicker(false);
    setPickerStep('year');
  };

  const handleOpenDatePicker = () => {
    if (dateOfBirth) {
      // Use UTC methods to get correct date values
      setSelectedYear(dateOfBirth.getUTCFullYear());
      setSelectedMonth(dateOfBirth.getUTCMonth());
      setSelectedDay(dateOfBirth.getUTCDate());
    }
    setPickerStep('year');
    setShowDatePicker(true);
  };

  const handleCloseDatePicker = () => {
    setShowDatePicker(false);
    setPickerStep('year');
  };

  const formatDateDisplay = (date: Date | null) => {
    if (!date) return '';
    // Use UTC methods to avoid timezone shifts
    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');
    return `${month}/${day}/${year}`;
  };

  const handleSavePersonalDetails = async (): Promise<boolean> => {
    if (!session?.user?.id) return false;

    // Validate display name
    const trimmedName = sanitizeName(displayName);
    if (trimmedName.length > 0 && !isValidPersonName(trimmedName)) {
      setNameError('Name must be between 2 and 100 characters');
      setNameTouched(true);
      return false;
    }
    setNameError('');

    // Validate phone number
    const digits = normalizePhilippineMobileNumber(phoneNumber);
    if (digits.length > 0 && !isValidPhilippineMobileNumber(digits)) {
      const msg = getPhoneValidationMessage(phoneNumber);
      setPhoneError(msg || 'Enter a valid Philippine mobile number (09XX XXX XXXX)');
      setPhoneTouched(true);
      return false;
    }
    setPhoneError('');

    // Validate date of birth if provided
    if (dateOfBirth) {
      if (dateOfBirth > new Date()) {
        Alert.alert('Invalid Date', 'Please enter a valid date of birth');
        return false;
      }
      
      // Check if age is at least 13
      const age = calculateAge(dateOfBirth);
      if (age !== null && age < 13) {
        Alert.alert('Age Restriction', 'You must be at least 13 years old to use this app');
        return false;
      }
    }

    try {
      setSaving(true);

      // Calculate age from DOB
      const calculatedAge = dateOfBirth ? calculateAge(dateOfBirth) : null;

      // Store raw digits for phone number (09XXXXXXXXX format)
      const cleanPhone = digits.length > 0 ? digits : null;

      const { error } = await supabase
        .from('profiles')
        .update({
          display_name: trimmedName || null,
          phone_number: cleanPhone || null,
          age: calculatedAge,
          date_of_birth: dateOfBirth ? dateOfBirth.toISOString().split('T')[0] : null,
        })
        .eq('id', session.user.id);

      if (error) throw error;

      // Also update user metadata
      await supabase.auth.updateUser({
        data: {
          full_name: displayName.trim() || null,
          date_of_birth: dateOfBirth ? dateOfBirth.toISOString().split('T')[0] : null,
        }
      });

      Alert.alert('Success', 'Personal details updated successfully');
      return true;
    } catch (error: any) {
      console.error('Error saving profile:', error);
      Alert.alert('Error', 'Failed to save personal details');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleNotificationToggle = async () => {
    const newValue = !notificationsEnabled;
    
    // Check permissions first if enabling
    if (newValue) {
      setCheckingPermissions(true);
      const permStatus = await checkNotificationPermissions();
      setCheckingPermissions(false);
      
      if (!permStatus.available) {
        Alert.alert(
          'Not Available',
          'Push notifications are only available on physical devices.'
        );
        return;
      }
      
      if (!permStatus.granted) {
        Alert.alert(
          'Permission Required',
          'Please enable notifications in your device settings to receive updates about your reports.',
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Enable',
              onPress: async () => {
                // Try to register - this will request permission
                const result = await registerForPushNotifications(
                  session?.user?.id,
                  await AsyncStorage.getItem('@device_id') || undefined
                );
                
                if (result.success) {
                  const { error } = await supabase.auth.updateUser({ data: { notifications_enabled: true } });
                  if (error) { Alert.alert('Could not save preference', 'Please retry.'); return; }
                  setNotificationsEnabled(true);
                  setNotificationPermissionGranted(true);
                  Alert.alert('Success', 'Notifications enabled! You\'ll receive updates about your reports.');
                } else {
                  Alert.alert('Failed', result.error || 'Could not enable notifications');
                }
              }
            }
          ]
        );
        return;
      }
    }
    
    try {
      if (!newValue && session?.user?.id) {
        if (!await removeAllUserTokens(session.user.id)) throw new Error('Could not disable push alerts');
      } else if (newValue) {
        const result = await registerForPushNotifications(session?.user?.id, await AsyncStorage.getItem('@device_id') || undefined);
        if (!result.success) throw new Error(result.error || 'Could not enable push alerts');
      }
      const { error } = await supabase.auth.updateUser({ data: { notifications_enabled: newValue } });
      if (error) throw error;
      setNotificationsEnabled(newValue);
      Alert.alert(newValue ? 'Enabled' : 'Disabled', newValue ? 'You will receive report updates.' : 'Push notifications disabled.');
    } catch {
      Alert.alert('Could not update notifications', 'Please check your connection and try again.');
    }

  };

  const handleSavePreferences = async () => {
    if (!session?.user?.id) return;

    try {
      setSavingPreferences(true);

      // Update user metadata with preferences
      await supabase.auth.updateUser({
        data: {
          notifications_enabled: notificationsEnabled,
        }
      });

      // Save biometric preference
      await AsyncStorage.setItem('biometric_enabled', biometricEnabled.toString());
      
      // If biometric is being disabled, clear saved credentials from secure storage
      if (!biometricEnabled) {
        await SecureStore.deleteItemAsync('biometric_email');
        await SecureStore.deleteItemAsync('biometric_password');
      }

      Alert.alert('Success', 'Preferences updated successfully');
    } catch (error: any) {
      console.error('Error saving preferences:', error);
      Alert.alert('Error', 'Failed to save preferences');
    } finally {
      setSavingPreferences(false);
    }
  };

  const handleLogout = async () => {
    // For guest mode without session, just clear guest mode and redirect
    if (isGuestMode && !session) {
      Alert.alert(
        t('profile.exitGuest') || 'Exit Guest Mode',
        t('profile.exitGuestMessage') || 'Are you sure you want to exit guest mode?',
        [
          { text: t('common.cancel'), style: 'cancel' },
          {
            text: t('common.confirm') || 'Confirm',
            onPress: async () => {
              try {
                await exitGuestMode();
                router.replace('/screens/LoginScreen');
              } catch {
                Alert.alert('Could Not Exit', 'Please try again.');
              }
            },
          },
        ]
      );
      return;
    }

    // Different message for anonymous vs authenticated users
    const title = isAnonymous ? 'Logout as Guest' : 'Logout';
    const message = isAnonymous 
      ? 'Your reports will be permanently lost if you logout. Guest accounts cannot be recovered. Are you sure?'
      : 'Are you sure you want to logout?';
    
    Alert.alert(
      title,
      message,
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: 'Logout',
          style: 'destructive',
          onPress: async () => {
            try {
              // Logging out of this phone must not remove other devices' tokens.
              const token = await AsyncStorage.getItem('@expo_push_token');
              const deviceId = await AsyncStorage.getItem('@device_id');
              if (deviceId && session?.user?.id && !await removeDevicePushTokens(deviceId, session.user.id)) throw new Error('Could not remove this device alerts');
              if (token && !await removePushToken(token)) throw new Error('Could not remove this device push token');
              const { error } = await supabase.auth.signOut({ scope: 'local' });
              if (error) throw error;
              await AsyncStorage.removeItem('@expo_push_token');
              await exitGuestMode();
              router.replace('/screens/LoginScreen');
            } catch (error) {
              Alert.alert('Could Not Log Out', error instanceof Error ? error.message : 'Please try again.');
            }
          },
        },
      ]
    );
  };

  const handleUpgradeAccount = () => {
    router.push('/screens/SignUpScreen');
  };

  if (loading) {
    return (
      <View style={styles.centerContainer}>
        <ActivityIndicator size="large" color={Colors.primary} />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <StatusBar barStyle="dark-content" />
      
      <AppHeader title="Account" subtitle="Details & preferences" />
      
      <ScrollView
        testID="account-compact-screen"
        contentContainerStyle={{ paddingHorizontal: value(14), paddingBottom: value(18) }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[Design.accent]} tintColor={Design.accent} />
        }
      >
        <MiniCard>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: value(8) }}>
            <View style={{ width: value(44), height: value(44), borderRadius: 999, backgroundColor: DesignStatus.teal.bg, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: DesignStatus.teal.fg, fontSize: font(13), fontWeight: '700' }}>
                {(displayName || email || 'R').trim().charAt(0).toUpperCase()}
              </Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: font(13), lineHeight: font(17), fontWeight: '600', color: Design.ink }} numberOfLines={1}>
                {displayName || (isAnonymous || isGuestMode ? 'Guest resident' : 'Resident')}
              </Text>
              <Text style={{ fontSize: font(10), color: Design.muted, marginTop: value(2) }}>
                {isAnonymous || isGuestMode ? 'Guest account · device only' : 'Resident account · verified'}
              </Text>
            </View>
            <TouchableOpacity onPress={() => setPersonalDetailsExpanded(true)} accessibilityRole="button">
              <Text style={{ fontSize: font(10), color: Design.accent, fontWeight: '700' }}>Edit</Text>
            </TouchableOpacity>
          </View>
        </MiniCard>

        <MiniCard onPress={() => setPersonalDetailsExpanded(true)} accessibilityLabel="Emergency contact">
          <Text style={{ fontSize: font(11), fontWeight: '700', color: Design.brand, marginBottom: value(4) }}>Emergency contact</Text>
          <Text style={{ fontSize: font(10), color: Design.muted }}>
            {phoneNumber ? `${displayName || 'Resident'} · ${phoneNumber}` : 'Not set · add a phone number'}
          </Text>
        </MiniCard>

        <AccRow label="Personal details" onPress={() => setPersonalDetailsExpanded(true)} />
        <AccRow label="Preferences" onPress={() => setPreferencesExpanded(true)} />
        <AccRow label="Language / Wika" value={language === 'tl' ? 'Tagalog' : 'English'} onPress={() => setShowLanguageModal(true)} />
        <AccRow label="Notifications" value={notificationsEnabled ? 'On' : 'Off'} onPress={() => setShowNotificationsModal(true)} />
        <AccRow label="Data & privacy" onPress={() => setShowPrivacyModal(true)} />

        {(isAnonymous || isGuestMode) && (
          <MiniCard testID="account-guest-state">
            <Text style={{ fontSize: font(11), fontWeight: '600', color: Design.brand }}>{t('profile.guestAccount')}</Text>
            <Text style={{ fontSize: font(10), lineHeight: font(14), color: Design.muted, marginTop: value(4) }}>{t('profile.guestWarning')}</Text>
            <TouchableOpacity style={{ minHeight: 44, justifyContent: 'center', marginTop: value(6) }} onPress={handleUpgradeAccount}>
              <Text style={{ fontSize: font(10), fontWeight: '700', color: Design.accent }}>{t('profile.createAccount')} ›</Text>
            </TouchableOpacity>
          </MiniCard>
        )}

        <TouchableOpacity style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center' }} onPress={handleLogout} accessibilityRole="button">
          <Text style={{ fontSize: font(13), fontWeight: '700', color: Design.ink }}>{'Sign out '}</Text>
        </TouchableOpacity>
        <Text style={{ fontSize: font(10), color: Design.muted, textAlign: 'center' }}>iReport Camarines Norte · v{Constants.expoConfig?.version ?? '—'}</Text>
      </ScrollView>

      {/* Existing editors remain behaviorally intact behind compact row-triggered sheets. */}
      <Modal visible={personalDetailsExpanded} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setPersonalDetailsExpanded(false)}>
        <ScrollView contentContainerStyle={{ padding: 20 }}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Personal details</Text>
            <TouchableOpacity onPress={() => setPersonalDetailsExpanded(false)} style={styles.closeButton} accessibilityRole="button" accessibilityLabel="Close personal details"><X size={18} color={Colors.text.secondary} /></TouchableOpacity>
          </View>
          <View style={styles.formSection}>
            <Text style={styles.label}>Display Name</Text>
            <TextInput style={[styles.input, nameTouched && nameError ? styles.inputError : null]} placeholder="Enter your name" value={displayName} onChangeText={setDisplayName} editable={!saving} />
            {nameTouched && nameError ? <Text style={styles.errorText}>{nameError}</Text> : null}
          </View>
          <View style={styles.formSection}>
            <Text style={styles.label}>Email</Text>
            <TextInput style={[styles.input, styles.inputDisabled]} value={email} editable={false} />
          </View>
          <View style={styles.formSection}>
            <Text style={styles.label}>Phone Number</Text>
            <TextInput style={[styles.input, phoneTouched && phoneError ? styles.inputError : null]} placeholder="09XX XXX XXXX" value={phoneNumber} onChangeText={(text) => setPhoneNumber(formatPhilippineMobileNumber(text))} keyboardType="phone-pad" maxLength={13} editable={!saving} />
            {phoneTouched && phoneError ? <Text style={styles.errorText}>{phoneError}</Text> : null}
          </View>
          <View style={styles.formSection}>
            <Text style={styles.label}>Date of Birth</Text>
            <TouchableOpacity style={styles.datePickerButton} onPress={handleOpenDatePicker} disabled={saving}>
              <Text style={[styles.datePickerText, !dateOfBirth && styles.datePickerPlaceholder]}>{dateOfBirth ? formatDateDisplay(dateOfBirth) : 'Select Date of Birth'}</Text>
              <Calendar size={20} color={Colors.text.secondary} />
            </TouchableOpacity>
          </View>
          <TouchableOpacity style={[styles.saveButton, saving && styles.buttonDisabled]} onPress={async () => { const saved = await handleSavePersonalDetails(); if (saved) setPersonalDetailsExpanded(false); }} disabled={saving}>
            {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.saveButtonText}>Save Personal Details</Text>}
          </TouchableOpacity>
        </ScrollView>
      </Modal>

      {/* Date Picker Modal */}
            <Modal
              visible={showDatePicker}
              transparent={true}
              animationType="fade"
              onRequestClose={handleCloseDatePicker}
            >
              <View style={styles.modalOverlay}>
                <View style={styles.modalContent}>
                  <View style={styles.modalHeader}>
                    <View style={styles.modalTitleContainer}>
                      <Text style={styles.modalTitle}>
                        {pickerStep === 'year' && 'Select Year'}
                        {pickerStep === 'month' && 'Select Month'}
                        {pickerStep === 'day' && 'Select Day'}
                      </Text>
                      <Text style={styles.modalSubtitle}>
                        {pickerStep === 'year' && 'Choose your birth year'}
                        {pickerStep === 'month' && `Year: ${selectedYear}`}
                        {pickerStep === 'day' && `${generateMonths()[selectedMonth]} ${selectedYear}`}
                      </Text>
                    </View>
                    <TouchableOpacity onPress={handleCloseDatePicker} style={styles.closeButton} accessibilityRole="button" accessibilityLabel="Close date picker">
                      <X size={18} color={Colors.text.secondary} />
                    </TouchableOpacity>
                  </View>

                  <View style={styles.progressContainer}>
                    <TouchableOpacity 
                      style={[styles.progressDot, pickerStep === 'year' && styles.progressDotActive]}
                      onPress={() => setPickerStep('year')}
                    >
                      <Text style={styles.progressLabel}>Y</Text>
                    </TouchableOpacity>
                    <View style={[styles.progressLine, (pickerStep === 'month' || pickerStep === 'day') && styles.progressLineActive]} />
                    <TouchableOpacity 
                      style={[styles.progressDot, (pickerStep === 'month' || pickerStep === 'day') && styles.progressDotActive]}
                      onPress={() => setPickerStep('month')}
                    >
                      <Text style={styles.progressLabel}>M</Text>
                    </TouchableOpacity>
                    <View style={[styles.progressLine, pickerStep === 'day' && styles.progressLineActive]} />
                    <TouchableOpacity 
                      style={[styles.progressDot, pickerStep === 'day' && styles.progressDotActive]}
                      onPress={() => setPickerStep('day')}
                    >
                      <Text style={styles.progressLabel}>D</Text>
                    </TouchableOpacity>
                  </View>

                  <View style={styles.pickerContainer}>
                    {pickerStep === 'year' && (
                      <FlatList
                        data={generateYears()}
                        keyExtractor={(item) => item.toString()}
                        renderItem={({ item }) => (
                          <TouchableOpacity
                            style={[styles.pickerItem, selectedYear === item && styles.pickerItemSelected]}
                            onPress={() => handleYearSelect(item)}
                          >
                            <Text style={[styles.pickerItemText, selectedYear === item && styles.pickerItemTextSelected]}>
                              {item}
                            </Text>
                          </TouchableOpacity>
                        )}
                        showsVerticalScrollIndicator={true}
                        style={styles.pickerList}
                      />
                    )}

                    {pickerStep === 'month' && (
                      <FlatList
                        data={generateMonths()}
                        keyExtractor={(item, index) => index.toString()}
                        renderItem={({ item, index }) => (
                          <TouchableOpacity
                            style={[styles.pickerItem, selectedMonth === index && styles.pickerItemSelected]}
                            onPress={() => handleMonthSelect(index)}
                          >
                            <Text style={[styles.pickerItemText, selectedMonth === index && styles.pickerItemTextSelected]}>
                              {item}
                            </Text>
                          </TouchableOpacity>
                        )}
                        showsVerticalScrollIndicator={true}
                        style={styles.pickerList}
                      />
                    )}

                    {pickerStep === 'day' && (
                      <FlatList
                        data={generateDays()}
                        keyExtractor={(item) => item.toString()}
                        renderItem={({ item }) => (
                          <TouchableOpacity
                            style={[styles.pickerItem, selectedDay === item && styles.pickerItemSelected]}
                            onPress={() => handleDaySelect(item)}
                          >
                            <Text style={[styles.pickerItemText, selectedDay === item && styles.pickerItemTextSelected]}>
                              {item}
                            </Text>
                          </TouchableOpacity>
                        )}
                        showsVerticalScrollIndicator={true}
                        style={styles.pickerList}
                      />
                    )}
                  </View>

                  <View style={styles.helperTextContainer}>
                    <Text style={styles.pickerHelperText}>
                      {pickerStep === 'year' && 'Scroll to find your birth year'}
                      {pickerStep === 'month' && 'Select the month you were born'}
                      {pickerStep === 'day' && 'Select the day you were born'}
                    </Text>
                  </View>
                </View>
              </View>
            </Modal>

      <Modal visible={preferencesExpanded} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setPreferencesExpanded(false)}>
        <View style={{ flex: 1, padding: 20 }}>
          <View style={styles.modalHeader}><Text style={styles.modalTitle}>Preferences</Text><TouchableOpacity onPress={() => setPreferencesExpanded(false)} style={styles.closeButton}><X size={18} color={Colors.text.secondary} /></TouchableOpacity></View>
          <View style={styles.preferenceRow}><View style={styles.preferenceInfo}><Text style={styles.preferenceLabel}>Biometric Login</Text><Text style={styles.preferenceDescription}>Save credentials for biometric login.</Text></View><Switch value={biometricEnabled} onValueChange={setBiometricEnabled} trackColor={{ false: Colors.border, true: Design.accent }} thumbColor="#fff" /></View>
          <TouchableOpacity style={[styles.saveButton, savingPreferences && styles.buttonDisabled]} onPress={async () => { await handleSavePreferences(); setPreferencesExpanded(false); }} disabled={savingPreferences}>{savingPreferences ? <ActivityIndicator color="#fff" /> : <Text style={styles.saveButtonText}>Save Preferences</Text>}</TouchableOpacity>
        </View>
      </Modal>

      <Modal visible={showNotificationsModal} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setShowNotificationsModal(false)}>
        <View style={{ flex: 1, padding: 20 }}>
          <View style={styles.modalHeader}><Text style={styles.modalTitle}>Notifications</Text><TouchableOpacity onPress={() => setShowNotificationsModal(false)} style={styles.closeButton}><X size={18} color={Colors.text.secondary} /></TouchableOpacity></View>
          <View style={styles.preferenceRow}><View style={styles.preferenceInfo}><Text style={styles.preferenceLabel}>Report notifications</Text><Text style={styles.preferenceDescription}>{notificationPermissionGranted ? 'Receive updates about your reports.' : 'Device permission may be required.'}</Text></View><Switch value={notificationsEnabled} onValueChange={handleNotificationToggle} disabled={checkingPermissions} trackColor={{ false: Colors.border, true: Design.accent }} thumbColor="#fff" /></View>
        </View>
      </Modal>

      <Modal visible={showPrivacyModal} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setShowPrivacyModal(false)}>
        <View style={{ flex: 1 }}>
          <View style={styles.modalHeader}><Text style={styles.modalTitle}>Data & privacy</Text><TouchableOpacity onPress={() => setShowPrivacyModal(false)} style={styles.closeButton}><X size={18} color={Colors.text.secondary} /></TouchableOpacity></View>
          <Text style={styles.privacyDescription}>Your profile and submitted reports are used to route incidents and send report updates. Guest reports remain tied to the current anonymous account.</Text>
        </View>
      </Modal>

      {/* Language Selection Modal */}
      <Modal
        visible={showLanguageModal}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setShowLanguageModal(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.languageModalContent}>
            <Text style={styles.languageModalTitle}>{t('language.select')}</Text>
            
            <View style={styles.languageOptionsContainer}>
              <TouchableOpacity
                style={[
                  styles.languageOption,
                  language === 'tl' && styles.languageOptionSelected,
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: language === 'tl' }}
                onPress={() => {
                  setLanguage('tl');
                  setShowLanguageModal(false);
                }}
              >
                <View style={styles.languageOptionContent}>
                  <View style={styles.languageTextContainer}>
                    <Text style={[
                      styles.languageOptionText,
                      language === 'tl' && styles.languageOptionTextSelected,
                    ]}>
                      {t('language.tagalog')}
                    </Text>
                    <Text style={styles.languageSubtext}>Filipino / Tagalog</Text>
                  </View>
                </View>
                {language === 'tl' && (
                  <CheckSquare size={22} color={Colors.primary} />
                )}
              </TouchableOpacity>
              
              <TouchableOpacity
                style={[
                  styles.languageOption,
                  language === 'en' && styles.languageOptionSelected,
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: language === 'en' }}
                onPress={() => {
                  setLanguage('en');
                  setShowLanguageModal(false);
                }}
              >
                <View style={styles.languageOptionContent}>
                  <View style={styles.languageTextContainer}>
                    <Text style={[
                      styles.languageOptionText,
                      language === 'en' && styles.languageOptionTextSelected,
                    ]}>
                      {t('language.english')}
                    </Text>
                    <Text style={styles.languageSubtext}>English (US)</Text>
                  </View>
                </View>
                {language === 'en' && (
                  <CheckSquare size={22} color={Colors.primary} />
                )}
              </TouchableOpacity>
            </View>
            
            <TouchableOpacity
              style={styles.languageCloseButton}
              accessibilityRole="button"
              onPress={() => setShowLanguageModal(false)}
            >
              <Text style={styles.languageCloseButtonText}>{t('common.cancel')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  scrollContent: {
    paddingBottom: 18,
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: Colors.background,
  },
  header: {
    backgroundColor: Colors.white,
    paddingHorizontal: 24,
    paddingTop: 20,
    paddingBottom: 20,
    borderBottomWidth: 1,
    borderBottomColor: Colors.secondary,
  },
  headerTitle: {
    fontSize: 28,
    fontWeight: 'bold',
    color: Colors.primary,
  },
  guestBadge: {
    backgroundColor: '#fef3c7',
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
    marginTop: 8,
    alignSelf: 'flex-start',
  },
  guestBadgeText: {
    fontSize: 12,
    color: '#92400e',
    fontWeight: '600',
  },
  upgradeCard: {
    backgroundColor: '#fef3c7',
    margin: 16,
    padding: 20,
    borderRadius: 12,
    borderLeftWidth: 4,
    borderLeftColor: '#f59e0b',
  },
  upgradeTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#92400e',
    marginBottom: 8,
  },
  upgradeText: {
    fontSize: 14,
    color: '#78350f',
    marginBottom: 16,
    lineHeight: 20,
  },
  upgradeButton: {
    backgroundColor: '#f59e0b',
    padding: 14,
    borderRadius: 8,
    alignItems: 'center',
  },
  upgradeButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
  formContainer: {
    padding: 16,
  },
  formSection: {
    marginBottom: 20,
  },
  label: {
    ...Type.b2Emphasized,
    color: Colors.text.primary,
    marginBottom: 8,
  },
  input: {
    backgroundColor: Colors.white,
    borderRadius: 8,
    padding: 14,
    ...Type.t2,
    color: Colors.text.primary,
    borderWidth: 1,
    borderColor: Colors.secondary,
  },
  inputDisabled: {
    backgroundColor: '#f5f5f5',
    color: Colors.text.secondary,
  },
  helperText: {
    ...Type.c1,
    color: Colors.text.secondary,
    marginTop: 4,
  },
  errorText: {
    ...Type.c1,
    color: '#D32F2F',
    marginTop: 4,
  },
  inputError: {
    borderColor: '#D32F2F',
    borderWidth: 1.5,
  },
  saveButton: {
    backgroundColor: Colors.primary,
    padding: 16,
    borderRadius: 8,
    alignItems: 'center',
    marginTop: 8,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  saveButtonText: {
    color: '#fff',
    ...Type.b1Emphasized,
  },
  signOutButton: {
    margin: 16,
    padding: 16,
    borderRadius: 8,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#dc2626',
  },
  signOutText: {
    color: '#dc2626',
    ...Type.b1Emphasized,
  },
  appInfo: {
    padding: 16,
    alignItems: 'center',
    width: '100%',
  },
  appInfoText: {
    ...Type.c1,
    color: Colors.text.secondary,
    marginBottom: 4,
    textAlign: 'center',
    width: '100%',
  },
  divider: {
    height: 1,
    backgroundColor: Colors.secondary,
    marginVertical: 24,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 52,
    paddingVertical: 10,
    marginBottom: 8,
  },
  sectionTitle: {
    ...Type.t2Emphasized,
    color: Colors.text.primary,
  },
  preferenceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: Colors.white,
    padding: 16,
    borderRadius: 8,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: Colors.secondary,
  },
  preferenceInfo: {
    flex: 1,
    marginRight: 16,
  },
  preferenceLabel: {
    ...Type.t2Emphasized,
    color: Colors.text.primary,
    marginBottom: 4,
  },
  preferenceDescription: {
    ...Type.b2,
    color: Colors.text.secondary,
  },
  privacyDescription: {
    ...Type.b1,
    color: Colors.text.primary,
    marginHorizontal: 24,
    marginTop: 8,
  },
  datePickerButton: {
    backgroundColor: Colors.white,
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: Colors.secondary,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  datePickerText: {
    fontSize: 16,
    color: Colors.text.primary,
    flex: 1,
    marginRight: 8,
  },
  datePickerPlaceholder: {
    color: Colors.text.secondary,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalContent: {
    backgroundColor: Colors.white,
    borderRadius: 24,
    width: '100%',
    maxWidth: 400,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    padding: 24,
    paddingBottom: 16,
  },
  modalTitleContainer: {
    flex: 1,
  },
  modalTitle: {
    fontSize: 22,
    fontWeight: 'bold',
    color: Colors.primary,
    marginBottom: 4,
  },
  modalSubtitle: {
    fontSize: 14,
    color: Colors.text.secondary,
    marginTop: 4,
  },
  closeButton: {
    padding: 4,
    marginLeft: 12,
  },
  modalClose: {
    fontSize: 28,
    color: Colors.text.secondary,
    fontWeight: '300',
  },
  progressContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    marginBottom: 20,
  },
  progressDot: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: Colors.secondary,
    justifyContent: 'center',
    alignItems: 'center',
  },
  progressDotActive: {
    backgroundColor: Colors.primary,
    width: 40,
    height: 40,
    borderRadius: 20,
  },
  progressLabel: {
    fontSize: 12,
    fontWeight: 'bold',
    color: Colors.white,
  },
  progressLine: {
    width: 40,
    height: 2,
    backgroundColor: Colors.secondary,
    marginHorizontal: 8,
  },
  progressLineActive: {
    backgroundColor: Colors.primary,
  },
  pickerContainer: {
    backgroundColor: '#F8F9FA',
    marginHorizontal: 16,
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: Colors.primary,
    height: 250,
  },
  pickerList: {
    flex: 1,
  },
  pickerItem: {
    paddingVertical: 16,
    paddingHorizontal: 20,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  pickerItemSelected: {
    backgroundColor: Colors.primary,
  },
  pickerItemText: {
    fontSize: 18,
    color: Colors.text.primary,
    textAlign: 'center',
    fontWeight: '500',
  },
  pickerItemTextSelected: {
    color: Colors.white,
    fontWeight: 'bold',
  },
  helperTextContainer: {
    padding: 20,
    paddingTop: 16,
    alignItems: 'center',
  },
  pickerHelperText: {
    fontSize: 13,
    color: Colors.text.secondary,
    fontStyle: 'italic',
    textAlign: 'center',
  },
  languageValue: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  languageValueText: {
    fontSize: 14,
    color: Colors.text.secondary,
  },
  chevron: {
    fontSize: 12,
    color: Colors.text.secondary,
  },
  languageModalContent: {
    backgroundColor: Colors.white,
    borderRadius: 20,
    padding: 24,
    width: '90%',
    maxWidth: 340,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 12,
    elevation: 10,
  },
  languageModalTitle: {
    fontSize: 22,
    fontWeight: 'bold',
    color: Colors.text.primary,
    textAlign: 'center',
    marginBottom: 20,
  },
  languageOptionsContainer: {
    gap: 12,
  },
  languageOption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 16,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: Design.line,
    backgroundColor: Colors.background,
  },
  languageOptionSelected: {
    borderColor: Colors.primary,
    backgroundColor: Colors.primary + '08',
  },
  languageOptionContent: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  languageFlag: {
    fontSize: 28,
    marginRight: 14,
  },
  languageTextContainer: {
    flex: 1,
  },
  languageOptionText: {
    fontSize: 17,
    fontWeight: '600',
    color: Colors.text.primary,
  },
  languageOptionTextSelected: {
    color: Colors.primary,
  },
  languageSubtext: {
    fontSize: 13,
    color: Colors.text.secondary,
    marginTop: 2,
  },
  languageCloseButton: {
    marginTop: 20,
    padding: 14,
    borderRadius: 10,
    backgroundColor: Colors.white,
    borderWidth: 1,
    borderColor: Design.line,
    alignItems: 'center',
  },
  languageCloseButtonText: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.text.primary,
  },
  modalCancelButton: {
    padding: 14,
    borderRadius: 8,
    alignItems: 'center',
    backgroundColor: Colors.secondary,
    marginTop: 8,
  },
  modalCancelText: {
    color: Colors.text.primary,
    fontSize: 15,
    fontWeight: '600',
  },
  diagnosticsContainer: {
    backgroundColor: '#f0f9ff',
    padding: 16,
    borderRadius: 8,
    marginTop: 12,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#bfdbfe',
  },
  diagnosticsTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#1e40af',
    marginBottom: 12,
  },
  statusContainer: {
    backgroundColor: '#fff',
    padding: 12,
    borderRadius: 6,
    marginBottom: 12,
  },
  statusRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
  },
  statusLabel: {
    fontSize: 13,
    color: Colors.text.secondary,
    fontWeight: '500',
  },
  statusValue: {
    fontSize: 13,
    fontWeight: '600',
  },
  statusSuccess: {
    color: '#10b981',
  },
  statusError: {
    color: '#ef4444',
  },
  statusValueSmall: {
    fontSize: 11,
    color: Colors.text.secondary,
    fontFamily: 'monospace',
    flex: 1,
    textAlign: 'right',
  },
  checkStatusButton: {
    backgroundColor: Colors.primary,
    padding: 12,
    borderRadius: 6,
    alignItems: 'center',
  },
  checkStatusButtonText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
  },
});
