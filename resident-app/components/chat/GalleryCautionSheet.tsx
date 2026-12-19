import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Design } from '../../constants/designTokens';
import { GALLERY_REASONS, type GalleryReason } from '../../lib/photoProvenance';

const copy = {
  en: {
    photosTitle: 'Attach photos from gallery',
    videoTitle: 'Attach a video from gallery',
    photoVerification: 'A live photo can help dispatchers verify the incident faster. Dispatchers review gallery photos manually, and iReport records their source with your report.',
    videoVerification: 'An iReport camera recording may be easier to assess. Dispatchers can see that a video came from the gallery, and iReport records its source with your report.',
    legal: 'Knowingly false emergency reports may have legal consequences under applicable Philippine law.',
    photoQuestion: 'Where did these photos come from?',
    videoQuestion: 'Where did this video come from?',
    reasons: GALLERY_REASONS,
    cancel: 'Cancel',
    open: 'Open gallery',
  },
  tl: {
    photosTitle: 'Maglakip ng mga litrato mula sa gallery',
    videoTitle: 'Maglakip ng video mula sa gallery',
    photoVerification: 'Mas mabilis masusuri ng dispatcher ang insidente kung kukunan ito ng litrato gamit ang iReport. Susuriin ng dispatcher ang mga litrato mula sa gallery, at itatala ang pinagmulan ng mga ito sa iyong report.',
    videoVerification: 'Maaaring mas madaling masuri ang video kung ire-record ito sa iReport. Makikita ng dispatcher na mula sa gallery ang video, at itatala ng iReport ang pinagmulan nito sa iyong report.',
    legal: 'Ang sadyang maling pag-uulat ng emerhensiya ay maaaring may pananagutan sa ilalim ng mga batas ng Pilipinas.',
    photoQuestion: 'Saan galing ang mga litratong ito?',
    videoQuestion: 'Saan galing ang video na ito?',
    reasons: {
      taken_earlier: 'Kinuha ko kanina sa aking cellphone',
      witness: 'Mula sa saksi o kapamilya',
      cctv_dashcam: 'CCTV o dashcam',
      other: 'Iba pang pinagmulan',
    },
    cancel: 'Kanselahin',
    open: 'Buksan ang gallery',
  },
};

export default function GalleryCautionSheet({ language, mediaKind = 'photos', onCancel, onContinue }: {
  language: 'en' | 'tl';
  mediaKind?: 'photos' | 'video';
  onCancel: () => void;
  onContinue: (reason: GalleryReason) => void;
}) {
  const [reason, setReason] = useState<GalleryReason | null>(null);
  const labels = copy[language];
  const isVideo = mediaKind === 'video';

  return (
    <View style={styles.sheet}>
      <Text accessibilityRole="header" style={styles.title}>{isVideo ? labels.videoTitle : labels.photosTitle}</Text>
      <Text style={styles.body}>{isVideo ? labels.videoVerification : labels.photoVerification}</Text>
      <Text style={styles.body}>{labels.legal}</Text>
      <Text style={styles.label}>{isVideo ? labels.videoQuestion : labels.photoQuestion}</Text>
      <View accessibilityRole="radiogroup" style={styles.reasons}>
        {(Object.keys(GALLERY_REASONS) as GalleryReason[]).map((option) => (
          <Pressable key={option} accessibilityRole="radio" accessibilityState={{ checked: reason === option }}
            style={[styles.option, reason === option && styles.selected]} onPress={() => setReason(option)}>
            <Text style={styles.label}>{labels.reasons[option]}</Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" style={styles.action} onPress={onCancel}>
          <Text style={styles.label}>{labels.cancel}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={[styles.action, styles.continue, !reason && styles.disabled]}
          disabled={!reason} onPress={() => { if (reason) onContinue(reason); }}>
          <Text style={styles.continueText}>{labels.open}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { backgroundColor: Design.card, padding: 16, gap: 10 },
  title: { color: Design.ink, fontSize: 18, fontWeight: '700' },
  body: { color: Design.muted, fontSize: 14, lineHeight: 20 },
  label: { color: Design.ink, fontSize: 14, fontWeight: '600' },
  reasons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  option: { minHeight: 44, justifyContent: 'center', borderColor: Design.line, borderWidth: 1, borderRadius: 10, paddingHorizontal: 10 },
  selected: { borderColor: Design.accent, backgroundColor: Design.input },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  action: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 10 },
  continue: { backgroundColor: Design.accent },
  continueText: { color: '#fff', fontWeight: '700' },
  disabled: { opacity: 0.45 },
});
