import * as ImagePicker from 'expo-image-picker';
import { launchLiveCamera } from '../lib/liveCamera';
import { useRouter } from 'expo-router';
import { Camera } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
    Alert,
    Image,
    StyleSheet,
    Text,
    TouchableOpacity,
    View,
} from 'react-native';
import { Colors } from '../constants/colors';
import { useLanguage } from '../contexts/LanguageProvider';
import { useLocation } from '../contexts/LocationProvider';
import { useReportDraft } from '../contexts/ReportDraftProvider';

const FastReportScreen = () => {
  const router = useRouter();
  const { t } = useLanguage();
  const { location: globalLocation, permissionDenied, refreshLocation } = useLocation();
  const { draft, addMedia, removeMedia, setLocation: setDraftLocation, setReporterLocation, setIsFastReport, clearDraft } = useReportDraft();

  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setIsFastReport(true);
    const init = async () => {
      const cameraStatus = await ImagePicker.requestCameraPermissionsAsync();
      if (cameraStatus.status !== 'granted') {
        Alert.alert('Permission Required', 'Camera permission is required to capture evidence.');
        return;
      }
      if (permissionDenied) {
        await refreshLocation();
      }
      // Auto-open camera when screen loads (only if no media yet)
      if (draft.media.length === 0) {
        handleTakePhoto();
      }
    };
    init();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleTakePhoto = async () => {
    try {
      setLoading(true);
      const result = await launchLiveCamera({
        mediaTypes: 'images',
        allowsEditing: false,
        quality: 0.8,
        exif: true,
      });

      if (!result.canceled && result.assets[0]) {
        addMedia([{ uri: result.assets[0].uri, type: 'image' }]);
      }
    } catch (error) {
      Alert.alert('Error', 'Failed to capture photo');
    } finally {
      setLoading(false);
    }
  };

  const handleTakeVideo = async () => {
    try {
      setLoading(true);
      const result = await launchLiveCamera({
        mediaTypes: 'videos',
        allowsEditing: false,
        quality: 0.8,
        videoMaxDuration: 30,
      });

      if (!result.canceled && result.assets[0]) {
        addMedia([{ uri: result.assets[0].uri, type: 'video' }]);
      }
    } catch (error) {
      Alert.alert('Error', 'Failed to capture video');
    } finally {
      setLoading(false);
    }
  };

  const handleContinue = async () => {
    if (draft.media.length === 0) {
      Alert.alert('No Media', 'Please capture at least one photo or video as evidence.');
      return;
    }

    const reportLocation = globalLocation || await refreshLocation();
    if (!reportLocation) {
      Alert.alert(
        'Location Required',
        'Location is required to submit a report. Please enable location access.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Enable Location', onPress: () => { void handleContinue(); } },
        ]
      );
      return;
    }

    setDraftLocation(reportLocation.coords.latitude, reportLocation.coords.longitude);
    setReporterLocation(reportLocation.coords.latitude, reportLocation.coords.longitude);

    router.push({
      pathname: '/fast-report-summary',
    });
  };

  const handleBack = async () => {
    await clearDraft();
    router.back();
  };

  return (
    <View style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={handleBack} style={styles.backButton}>
          <Text style={styles.backButtonText}>{t('common.back')}</Text>
        </TouchableOpacity>
        <Camera size={32} color="#fff" style={styles.headerIcon} />
        <Text style={styles.headerTitle}>{t('fastReport.title')}</Text>
        <Text style={styles.headerSubtitle}>{t('fastReport.subtitle')}</Text>
      </View>

      <View style={styles.content}>
        {/* Media Preview */}
        {draft.media.length > 0 && (
          <View style={styles.mediaSection}>
            <Text style={styles.sectionTitle}>{t('camera.capturedMedia')} ({draft.media.length})</Text>
            <View style={styles.mediaGrid}>
              {draft.media.map((item, index) => (
                <View key={index} style={styles.mediaItem}>
                  <Image source={{ uri: item.uri }} style={styles.mediaThumbnail} />
                  <TouchableOpacity
                    style={styles.removeButton}
                    onPress={() => removeMedia(index)}
                  >
                    <Text style={styles.removeButtonText}>×</Text>
                  </TouchableOpacity>
                  {item.type === 'video' && (
                    <View style={styles.videoBadge}>
                      <Text style={styles.videoBadgeText}>VIDEO</Text>
                    </View>
                  )}
                </View>
              ))}
            </View>
          </View>
        )}

        {/* Camera Buttons */}
        <View style={styles.buttonSection}>
          <TouchableOpacity
            style={[styles.cameraButton, { backgroundColor: Colors.primary }]}
            onPress={handleTakePhoto}
          >
            <Text style={styles.cameraButtonText}>{t('fastReport.retake')}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.cameraButton, styles.secondaryButton]}
            onPress={handleTakeVideo}
          >
            <Text style={styles.secondaryButtonText}>{t('camera.takeVideo')}</Text>
          </TouchableOpacity>
        </View>

        {/* Continue Button */}
        {draft.media.length > 0 && (
          <TouchableOpacity
            style={[styles.continueButton, { backgroundColor: Colors.primary }]}
            onPress={handleContinue}
          >
            <Text style={styles.continueButtonText}>{t('fastReport.continue')}</Text>
          </TouchableOpacity>
        )}
      </View>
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
    alignItems: 'center',
  },
  backButton: {
    alignSelf: 'flex-start',
    marginBottom: 12,
  },
  backButtonText: {
    color: '#fff',
    fontSize: 16,
  },
  headerIcon: {
    marginBottom: 8,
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
    textAlign: 'center',
  },
  content: {
    flex: 1,
    padding: 24,
  },
  mediaSection: {
    marginBottom: 24,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.text.primary,
    marginBottom: 12,
  },
  mediaGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  mediaItem: {
    width: 100,
    height: 100,
    borderRadius: 8,
    overflow: 'hidden',
    position: 'relative',
  },
  mediaThumbnail: {
    width: '100%',
    height: '100%',
  },
  removeButton: {
    position: 'absolute',
    top: 4,
    right: 4,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeButtonText: {
    color: '#fff',
    fontSize: 18,
    fontWeight: 'bold',
  },
  videoBadge: {
    position: 'absolute',
    bottom: 4,
    left: 4,
    backgroundColor: 'rgba(0, 0, 0, 0.7)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  videoBadgeText: {
    color: '#fff',
    fontSize: 10,
    fontWeight: 'bold',
  },
  buttonSection: {
    gap: 12,
    marginBottom: 24,
  },
  cameraButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    borderRadius: 12,
    gap: 8,
  },
  cameraButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
  secondaryButton: {
    backgroundColor: Colors.white,
    borderWidth: 2,
    borderColor: Colors.secondary,
  },
  secondaryButtonText: {
    color: Colors.text.primary,
    fontSize: 16,
    fontWeight: '600',
  },
  continueButton: {
    padding: 18,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 8,
  },
  continueButtonText: {
    color: '#fff',
    fontSize: 18,
    fontWeight: 'bold',
  },
});

export default FastReportScreen;
