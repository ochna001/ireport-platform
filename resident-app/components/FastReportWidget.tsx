import { usePathname, useRouter } from 'expo-router';
import { Camera } from 'lucide-react-native';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors } from '../constants/colors';
import { useReportDraft } from '../contexts/ReportDraftProvider';

export default function FastReportWidget() {
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { clearDraft } = useReportDraft();

  if (pathname?.includes('chat-report')) return null;

  const handlePress = () => {
    clearDraft();
    router.push('/fast-report');
  };

  return (
    <TouchableOpacity
      style={[styles.widget, { bottom: Math.max(insets.bottom, 12) + 86 }]}
      onPress={handlePress}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel="Fast Report"
      accessibilityHint="Quickly submit a photo or video incident report"
    >
      <View style={styles.iconWrap}>
        <Camera size={24} color="white" />
      </View>
      <View style={styles.textWrap}>
        <Text style={styles.label}>Fast Report</Text>
        <Text style={styles.hint}>Photo / video</Text>
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  widget: {
    position: 'absolute',
    right: 18,
    minWidth: 172,
    minHeight: 62,
    borderRadius: 31,
    backgroundColor: Colors.primary,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 13,
    gap: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
    zIndex: 50,
  },
  iconWrap: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  textWrap: {
    paddingRight: 4,
  },
  label: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '800',
  },
  hint: {
    color: 'rgba(255, 255, 255, 0.85)',
    fontSize: 11,
    fontWeight: '600',
    marginTop: 1,
  },
});
