import { useRouter } from 'expo-router';
import { Check } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Colors } from '../constants/colors';
import { useAuth } from '../contexts/AuthProvider';
import { useLanguage } from '../contexts/LanguageProvider';
import { useReportDraft } from '../contexts/ReportDraftProvider';
import { formatPhilippineAddress, reverseGeocodeWithOSM } from '../lib/geocoding';
import {
  hasUsableLocationText,
  isValidPersonName,
  isValidPhilippineMobileNumber,
  normalizePhilippineMobileNumber,
  sanitizeName,
} from '../lib/inputValidation';
import { addToQueue, isOnline } from '../lib/offlineQueue';
import { supabase } from '../lib/supabase';

const FastReportSummaryScreen = () => {
  const router = useRouter();
  const { session, isGuestMode, signInAnonymously } = useAuth();
  const { draft, clearDraft } = useReportDraft();
  const { t } = useLanguage();

  const { media, latitude, longitude, reporterLatitude, reporterLongitude, idempotencyKey } = draft;
  const mediaUris = JSON.stringify(media.map(m => m.uri));

  const [address, setAddress] = useState<string>('Loading address...');
  const [submitting, setSubmitting] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [note, setNote] = useState('');
  const [name, setName] = useState('');
  const [age, setAge] = useState('');
  const [phone, setPhone] = useState('');

  const isGuest = isGuestMode || !session;

  // Load address and pre-fill reporter info when session is ready
  useEffect(() => {
    loadAddress();
    loadReporterInfo();
  }, [session?.user?.id]);

  const loadAddress = async () => {
    try {
      if (!latitude || !longitude) {
        setAddress('Location not available');
        return;
      }
      const result = await reverseGeocodeWithOSM(latitude, longitude);
      setAddress(formatPhilippineAddress(result.formattedAddress));
    } catch (error) {
      setAddress('Address unavailable');
    }
  };

  const loadReporterInfo = async () => {
    if (!session?.user?.id) return;
    try {
      // Fetch from profiles table (canonical source)
      const { data, error } = await supabase
        .from('profiles')
        .select('display_name, phone_number, age')
        .eq('id', session.user.id)
        .single();

      if (data && !error) {
        if (data.display_name) setName(data.display_name);
        if (data.phone_number) setPhone(data.phone_number);
        if (data.age != null) setAge(String(data.age));
      } else {
        // Fallback: read from user_metadata with correct keys
        const meta = session.user.user_metadata;
        const fallbackName = meta?.display_name || meta?.displayName || meta?.full_name || '';
        const fallbackPhone = meta?.phone_number || meta?.phoneNumber || '';
        const fallbackAge = meta?.age ?? meta?.calculatedAge ?? null;
        if (fallbackName) setName(fallbackName);
        if (fallbackPhone) setPhone(fallbackPhone);
        if (fallbackAge != null) setAge(String(fallbackAge));
      }
    } catch (err) {
      // Silently ignore — guest mode or offline
    }
  };

  const validate = () => {
    if (!isValidPersonName(name)) {
      Alert.alert(t('common.required'), t('fastReport.nameRequired'));
      return false;
    }
    if (!latitude || !longitude || !hasUsableLocationText(address)) {
      Alert.alert(t('common.required'), 'Location is required. Please go back and enable location access.');
      return false;
    }
    if (isGuest) {
      if (!isValidPhilippineMobileNumber(phone)) {
        Alert.alert(t('common.required'), t('fastReport.phoneRequired'));
        return false;
      }
    } else if (phone.trim() && !isValidPhilippineMobileNumber(phone)) {
      Alert.alert(t('common.error'), t('fastReport.phoneInvalid'));
      return false;
    }
    if (!confirmed) {
      Alert.alert(t('common.required'), 'Please agree to the terms before submitting.');
      return false;
    }
    return true;
  };

  const handleSubmit = async () => {
    if (!validate() || submitting) return;

    try {
      setSubmitting(true);
      const online = await isOnline();

      if (!online) {
        Alert.alert(
          t('confirm.noInternet'),
          t('confirm.offlineMessage'),
          [
            {
              text: 'OK',
              onPress: async () => {
                await addToQueue({
                  agency: 'unknown',
                  name: sanitizeName(name),
                  age: age || '0',
                  description: note.trim() || 'Fast report — awaiting AI triage',
                  latitude: latitude?.toString() || '0',
                  longitude: longitude?.toString() || '0',
                  reporterLatitude: reporterLatitude?.toString(),
                  reporterLongitude: reporterLongitude?.toString(),
                  address,
                  mediaUris,
                  isFastReport: true,
                  reporterPhone: phone.trim() ? normalizePhilippineMobileNumber(phone) : undefined,
                  idempotencyKey,
                });
                await clearDraft();
                router.replace({
                  pathname: '/report-success',
                  params: {
                    incidentId: 'offline_queued',
                    offline: 'true',
                    fastReport: 'true',
                  },
                });
              }
            }
          ]
        );
        return;
      }

      // Validate media count
      if (media.length > 10) {
        Alert.alert(t('confirm.tooManyFiles'), t('confirm.maxFiles'));
        setSubmitting(false);
        return;
      }

      // Get or create reporter ID
      let reporterId = session?.user?.id || null;
      if (isGuestMode && !session) {
        await signInAnonymously();
        await new Promise(resolve => setTimeout(resolve, 500));
        const { data: { session: newSession }, error: sessionError } = await supabase.auth.getSession();
        if (sessionError || !newSession?.user?.id) {
          Alert.alert(t('confirm.error'), 'Failed to create user account for report.');
          throw new Error('Anonymous sign-in failed');
        }
        reporterId = newSession.user.id;
      }

      // Upload media
      const uploadedMediaUrls: string[] = [];
      for (const mediaItem of media) {
        const uriWithoutParams = mediaItem.uri.split('?')[0];
        let fileExt = uriWithoutParams.split('.').pop()?.toLowerCase() || 'jpg';
        if (fileExt === 'jpeg') fileExt = 'jpg';

        let contentType: string;
        if (mediaItem.type === 'video') {
          const videoMimeTypes: Record<string, string> = {
            'mp4': 'video/mp4', 'mov': 'video/quicktime', 'avi': 'video/x-msvideo',
            'webm': 'video/webm', '3gp': 'video/3gpp',
          };
          contentType = videoMimeTypes[fileExt] || 'video/mp4';
          if (!['mp4', 'mov', 'avi', 'webm', '3gp'].includes(fileExt)) fileExt = 'mp4';
        } else {
          const imageMimeTypes: Record<string, string> = {
            'jpg': 'image/jpeg', 'jpeg': 'image/jpeg', 'png': 'image/png',
            'gif': 'image/gif', 'webp': 'image/webp',
          };
          contentType = imageMimeTypes[fileExt] || 'image/jpeg';
          if (!['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(fileExt)) fileExt = 'jpg';
        }

        const fileName = `${Date.now()}_${Math.random().toString(36).substring(7)}.${fileExt}`;
        const filePath = `incidents/${fileName}`;

        const response = await fetch(mediaItem.uri);
        const arrayBuffer = await response.arrayBuffer();
        const fileData = new Uint8Array(arrayBuffer);

        const { error: uploadError } = await supabase.storage
          .from('incident-media')
          .upload(filePath, fileData, { contentType, cacheControl: '3600' });

        if (uploadError) throw uploadError;

        const { data: urlData } = supabase.storage.from('incident-media').getPublicUrl(filePath);
        uploadedMediaUrls.push(urlData.publicUrl);
      }

      // Create incident record
      const incidentData: any = {
        agency_type: 'unknown',
        reporter_id: reporterId,
        reporter_name: sanitizeName(name),
        reporter_age: parseInt(age) || 0,
        reporter_phone: phone.trim() ? normalizePhilippineMobileNumber(phone) : null,
        description: note.trim() || 'Fast report — awaiting AI triage',
        latitude: latitude,
        longitude: longitude,
        reporter_latitude: reporterLatitude,
        reporter_longitude: reporterLongitude,
        location_address: address,
        media_urls: uploadedMediaUrls,
        status: 'ai_routing',
        is_fast_report: true,
        created_at: new Date().toISOString(),
        idempotency_key: idempotencyKey,
      };

      const { data: incident, error: incidentError } = await supabase
        .from('incidents')
        .upsert(incidentData, { onConflict: 'idempotency_key' })
        .select()
        .single();

      if (incidentError) throw incidentError;

      await clearDraft();

      router.replace({
        pathname: '/report-success',
        params: {
          incidentId: incident.id,
          incidentReference: incident.incident_reference,
          fastReport: 'true',
        },
      });

    } catch (error: any) {
      console.error('Fast report submission error:', error);
      Alert.alert(t('confirm.submissionFailed'), error?.message || t('confirm.tryAgain'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backButton} disabled={submitting}>
          <Text style={styles.backButtonText}>{t('common.back')}</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{t('fastReport.title')}</Text>
        <Text style={styles.headerSubtitle}>{t('fastReport.subtitle')}</Text>
      </View>

      <ScrollView style={styles.content} contentContainerStyle={styles.scrollContent}>
        {/* Media */}
        {media.length > 0 && (
          <View style={styles.card}>
            <Text style={styles.cardLabel}>{t('confirm.evidence')}</Text>
            <View style={styles.mediaGrid}>
              {media.map((item, index) => (
                <Image key={index} source={{ uri: item.uri }} style={styles.mediaThumbnail} />
              ))}
            </View>
          </View>
        )}

        {/* Location */}
        <View style={styles.card}>
          <Text style={styles.cardLabel}>{t('confirm.location')}</Text>
          <Text style={styles.cardValue}>{address}</Text>
        </View>

        {/* Optional Note */}
        <View style={styles.card}>
          <Text style={styles.cardLabel}>{t('fastReport.noteLabel')}</Text>
          <TextInput
            style={styles.noteInput}
            placeholder={t('fastReport.notePlaceholder')}
            placeholderTextColor={Colors.text.secondary}
            value={note}
            onChangeText={setNote}
            multiline
            numberOfLines={3}
            editable={!submitting}
          />
        </View>

        {/* Reporter Info */}
        <View style={styles.card}>
          <Text style={styles.cardLabel}>{t('confirm.reporter')}</Text>
          <TextInput
            style={styles.input}
            placeholder={t('form.enterFullName')}
            placeholderTextColor={Colors.text.secondary}
            value={name}
            onChangeText={setName}
            editable={!submitting}
          />
          <TextInput
            style={styles.input}
            placeholder={t('form.enterAge')}
            placeholderTextColor={Colors.text.secondary}
            value={age}
            onChangeText={setAge}
            keyboardType="number-pad"
            editable={!submitting}
          />
          <TextInput
            style={styles.input}
            placeholder={t('signup.phonePlaceholder')}
            placeholderTextColor={Colors.text.secondary}
            value={phone}
            onChangeText={(value) => setPhone(normalizePhilippineMobileNumber(value).slice(0, 11))}
            keyboardType="phone-pad"
            maxLength={11}
            editable={!submitting}
          />
        </View>

        {/* Disclaimer */}
        <TouchableOpacity
          style={styles.confirmationRow}
          onPress={() => setConfirmed(!confirmed)}
          activeOpacity={0.7}
        >
          <View style={[styles.checkbox, confirmed && styles.checkboxChecked]}>
            {confirmed && <Check size={14} color="#fff" strokeWidth={3.5} />}
          </View>
          <Text style={styles.confirmationText}>
            {t('confirm.agreement')}
          </Text>
        </TouchableOpacity>

        {/* Submit */}
        <TouchableOpacity
          style={[
            styles.submitButton,
            { backgroundColor: Colors.primary },
            (!confirmed || submitting) && styles.submitButtonDisabled
          ]}
          onPress={handleSubmit}
          disabled={!confirmed || submitting}
        >
          {submitting ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.submitButtonText}>{t('fastReport.submit')}</Text>
          )}
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  header: {
    paddingHorizontal: 24,
    paddingTop: 48,
    paddingBottom: 24,
    backgroundColor: Colors.primary,
  },
  backButton: {
    marginBottom: 12,
  },
  backButtonText: {
    color: '#fff',
    fontSize: 16,
  },
  headerTitle: {
    fontSize: 24,
    fontWeight: 'bold',
    color: '#fff',
    marginBottom: 4,
  },
  headerSubtitle: {
    fontSize: 14,
    color: 'rgba(255, 255, 255, 0.9)',
  },
  content: {
    flex: 1,
  },
  scrollContent: {
    padding: 24,
    gap: 16,
  },
  card: {
    backgroundColor: Colors.white,
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    borderLeftWidth: 4,
    borderLeftColor: Colors.primary,
  },
  cardLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.text.secondary,
    marginBottom: 8,
  },
  cardValue: {
    fontSize: 14,
    color: Colors.text.primary,
  },
  mediaGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  mediaThumbnail: {
    width: 80,
    height: 80,
    borderRadius: 8,
  },
  noteInput: {
    backgroundColor: Colors.background,
    borderRadius: 8,
    padding: 12,
    fontSize: 14,
    color: Colors.text.primary,
    textAlignVertical: 'top',
    minHeight: 80,
  },
  input: {
    backgroundColor: Colors.background,
    borderRadius: 8,
    padding: 12,
    fontSize: 14,
    color: Colors.text.primary,
    marginBottom: 8,
  },
  confirmationRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: 'rgba(0, 0, 0, 0.05)',
    padding: 16,
    borderRadius: 12,
    marginBottom: 16,
  },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: Colors.text.secondary,
    marginRight: 12,
    marginTop: 2,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: Colors.white,
  },
  checkboxChecked: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  checkmark: {
    color: '#fff',
    fontSize: 14,
    fontWeight: 'bold',
  },
  confirmationText: {
    flex: 1,
    fontSize: 13,
    color: Colors.text.secondary,
    lineHeight: 20,
  },
  submitButton: {
    padding: 16,
    borderRadius: 12,
    alignItems: 'center',
    minHeight: 56,
    justifyContent: 'center',
  },
  submitButtonDisabled: {
    opacity: 0.5,
  },
  submitButtonText: {
    color: '#fff',
    fontSize: 18,
    fontWeight: 'bold',
  },
});

export default FastReportSummaryScreen;
