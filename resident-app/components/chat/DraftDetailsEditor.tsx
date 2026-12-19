import { useRef, useState } from 'react';
import { ActivityIndicator, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StatusBar, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Check, ChevronDown, ChevronUp, Camera, MapPin, Search, X } from 'lucide-react-native';
import * as Location from 'expo-location';
import * as ImagePicker from 'expo-image-picker';
import { launchLiveCamera } from '../../lib/liveCamera';
import { Design, DesignStatus } from '../../constants/designTokens';
import { useLanguage } from '../../contexts/LanguageProvider';
import type { DraftDetails } from '../../lib/agentKV2Session';
import { assignMediaIds } from '../../lib/agentKV2Controller';
import { isInsideCamarinesNorte } from '../../lib/geofence';
import { reverseGeocodeWithOSM, formatPhilippineAddress, isCoordinateAddress } from '../../lib/geocoding';
import { draftEditorCopy, type DraftEditorCopyKey } from './draftEditorCopy';
import ActionLabel from '../ActionLabel';
import { hasUsableLocationText, isValidReportDescription, REPORT_DESCRIPTION_MAX } from '../../lib/inputValidation';

const maps = Platform.OS === 'web' ? null : require('react-native-maps');
const MapView = maps?.default;
const Marker = maps?.Marker;

export default function DraftDetailsEditor({ initial, initialPinConfirmed, onCancel, onSave, firstLocation = false, initialPage, focusDescription = false }: {
  initial: DraftDetails;
  initialPinConfirmed: boolean;
  firstLocation?: boolean;
  initialPage?: 'location' | 'details';
  focusDescription?: boolean;
  onCancel: () => void;
  onSave: (details: DraftDetails) => Promise<void>;
}) {
  const { language } = useLanguage();
  const copy = draftEditorCopy[language];
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const compact = width < 600;
  const [page, setPage] = useState<'location' | 'details'>(initialPage || (firstLocation || !initialPinConfirmed ? 'location' : 'details'));
  const [description, setDescription] = useState(focusDescription && initial.description.toLowerCase().includes('no written description') ? '' : initial.description);
  const [address, setAddress] = useState(initial.address);
  const [when, setWhen] = useState(initial.occurredAtText === 'Not specified' ? '' : initial.occurredAtText);
  const [lat, setLat] = useState(Number.isFinite(initial.latitude) ? String(initial.latitude) : '');
  const [lon, setLon] = useState(Number.isFinite(initial.longitude) ? String(initial.longitude) : '');
  const [confirmed, setConfirmed] = useState(initialPinConfirmed);
  const [addressResolved, setAddressResolved] = useState(Boolean(initial.address.trim()));
  const [showMap, setShowMap] = useState(!initial.address || !Number.isFinite(initial.latitude));
  const [media, setMedia] = useState([...initial.media]);
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<DraftEditorCopyKey | null>(null);
  const geoRevision = useRef(0);
  const pinWasPicked = useRef(initialPinConfirmed);
  const mapRef = useRef<any>(null);
  const scrollRef = useRef<ScrollView>(null);
  const isVideoItem = (item: DraftDetails['media'][number]) => /\.(mp4|mov|webm)(?:\?|$)/i.test(item.remoteUrl || item.localUri);
  const hasVideo = media.some(isVideoItem);
  const remainingPhotoSlots = Math.max(0, 4 - media.length);
  const validPin = lat.trim() !== '' && lon.trim() !== '' && Number.isFinite(Number(lat)) && Number.isFinite(Number(lon))
    && isInsideCamarinesNorte(Number(lat), Number(lon));
  const busy = saving || picking;
  const canAddPhotos = !busy && !hasVideo && remainingPhotoSlots > 0;
  const usableAddress = hasUsableLocationText(address) && address !== 'Address not found' && !isCoordinateAddress(address);
  const readyLocation = validPin && addressResolved && usableAddress && !locating;
  const validDescription = isValidReportDescription(description);
  const readySave = confirmed && readyLocation && validDescription && !busy;
  const moveMap = (latitude: number, longitude: number) => mapRef.current?.animateToRegion({ latitude, longitude, latitudeDelta: 0.012, longitudeDelta: 0.012 }, 300);
  const choosePin = async (latitude: number, longitude: number) => {
    const revision = ++geoRevision.current;
    setLat(String(latitude)); setLon(String(longitude)); setConfirmed(false); setAddress('');
    pinWasPicked.current = true;
    setAddressResolved(true);
    if (!isInsideCamarinesNorte(latitude, longitude)) { setError('invalidPlace'); setLocating(false); return; }
    setLocating(true); setError(null);
    try {
      const result = await reverseGeocodeWithOSM(latitude, longitude);
      if (revision === geoRevision.current) {
        const resolved = formatPhilippineAddress(result.formattedAddress);
        if (!hasUsableLocationText(resolved) || resolved === 'Address not found' || isCoordinateAddress(resolved)) {
          setError('pinAddress'); return;
        }
        setAddress(resolved);
      }
    } catch { if (revision === geoRevision.current) setError('pinAddress'); }
    finally { if (revision === geoRevision.current) setLocating(false); }
  };
  const search = async () => {
    const revision = ++geoRevision.current;
    setAddressResolved(false);
    pinWasPicked.current = false;
    setLocating(true); setConfirmed(false); setError(null); setShowMap(true);
    try {
      const query = /\bcamarines\s+norte\b/i.test(address) ? address : `${address}, Camarines Norte, Philippines`;
      const results = await Location.geocodeAsync(query);
      if (revision !== geoRevision.current) return;
      const result = results.find(item => isInsideCamarinesNorte(item.latitude, item.longitude));
      if (!result) throw new Error('No matching location');
      const resolved = formatPhilippineAddress((await reverseGeocodeWithOSM(result.latitude, result.longitude)).formattedAddress);
      if (revision !== geoRevision.current) return;
      if (!hasUsableLocationText(resolved) || resolved === 'Address not found' || isCoordinateAddress(resolved)) throw new Error('Address could not be verified');
      setLat(String(result.latitude)); setLon(String(result.longitude));
      setAddress(resolved);
      setAddressResolved(true);
      moveMap(result.latitude, result.longitude);
    } catch { if (revision === geoRevision.current) setError('searchFailed'); }
    finally { if (revision === geoRevision.current) setLocating(false); }
  };
  const takePhoto = async () => {
    if (!canAddPhotos) return;
    setPicking(true); setError(null);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) { setError('cameraPermission'); return; }
      const result = await launchLiveCamera({ mediaTypes: ['images'], quality: 0.8, exif: true });
      if (result.canceled || !result.assets[0]) return;
      const { uri } = result.assets[0];
      const selected = assignMediaIds([uri], undefined, {
        [uri]: { photoSource: 'live_capture', capturedAt: new Date().toISOString() },
      });
      setMedia(current => current.some(isVideoItem) || current.length >= 4 ? current : [...current, ...selected]);
    } catch { setError('photosFailed'); }
    finally { setPicking(false); }
  };
  const changePage = (next: 'location' | 'details') => {
    setPage(next); setError(null); scrollRef.current?.scrollTo({ y: 0, animated: false });
  };
  const save = async () => {
    if (!readySave) return;
    setSaving(true); setError(null);
    try { await onSave({ description: description.trim(), address: address.trim(), latitude: Number(lat), longitude: Number(lon), occurredAtText: when.trim(), media }); }
    catch { setError('saveFailed'); }
    finally { setSaving(false); }
  };
  const buttonLabel = saving ? copy.saving : page === 'location' ? copy.confirmPlace : firstLocation ? copy.save : copy.saveChanges;
  const disabled = busy || (page === 'location' ? !readyLocation : !readySave);
  const back = () => {
    if (!busy) page === 'details' && firstLocation ? changePage('location') : onCancel();
  };

  return <Modal testID="draft-details-editor" transparent animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={back}>
    <StatusBar barStyle="dark-content" />
    <KeyboardAvoidingView style={[styles.overlay, { paddingTop: insets.top + (compact ? 0 : 16), paddingBottom: insets.bottom + (compact ? 0 : 16), paddingHorizontal: compact ? 0 : 24 }]} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <View style={[styles.sheet, { maxHeight: Math.max(160, height - insets.top - insets.bottom - (compact ? 0 : 32)), borderRadius: compact ? 0 : 24 }]} accessibilityViewIsModal>
        <View style={styles.header}>
          <View style={styles.headerText}>
            {firstLocation && <Text style={styles.eyebrow}>{page === 'location' ? copy.stepLocation : copy.stepDetails}</Text>}
            <Text accessibilityRole="header" style={styles.title}>{page === 'location' ? copy.locationTitle : firstLocation ? copy.detailsTitle : copy.editTitle}</Text>
          </View>
          <Pressable disabled={busy} onPress={onCancel} accessibilityRole="button" accessibilityLabel={copy.close} style={styles.iconButton}><X size={22} color={Design.muted} /></Pressable>
        </View>
        <ScrollView ref={scrollRef} style={styles.body} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}>
          {page === 'location' ? <>
            <Text style={styles.hint}>{copy.locationIntro}</Text>
            <View style={styles.section}>
              <Text style={styles.label}>{copy.address}</Text>
              <TextInput accessibilityLabel={copy.address} value={address} editable={!busy} multiline maxLength={500} style={styles.input}
                onChangeText={value => { ++geoRevision.current; setLocating(false); setAddress(value); setAddressResolved(pinWasPicked.current); setConfirmed(false); setShowMap(true); setError(null); }} placeholder={copy.addressPlaceholder} placeholderTextColor={Design.placeholder} />
              <Pressable accessibilityRole="button" disabled={busy || locating || !address.trim()} onPress={search} style={[styles.outlineButton, (busy || locating || !address.trim()) && styles.disabled]}>
                {locating ? <ActivityIndicator color={Design.accent} /> : <Search size={18} color={Design.accent} />}
                <ActionLabel style={styles.buttonText}>{locating ? copy.finding : copy.search}</ActionLabel>
              </Pressable>
            </View>
            <View style={styles.mapSection}>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: showMap }} disabled={busy} onPress={() => setShowMap(value => !value)} style={styles.mapToggle}>
                <MapPin size={20} color={Design.accent} /><ActionLabel style={[styles.buttonText, styles.grow]}>{showMap ? copy.hideMap : copy.showMap}</ActionLabel>{showMap ? <ChevronUp size={18} color={Design.muted} /> : <ChevronDown size={18} color={Design.muted} />}
              </Pressable>
              {showMap && <>
                {MapView && Marker ? <MapView ref={mapRef} style={{ height: Math.max(160, Math.min(230, height * 0.3)) }}
                  initialRegion={{ latitude: validPin ? Number(lat) : 14.1122, longitude: validPin ? Number(lon) : 122.9553, latitudeDelta: 0.025, longitudeDelta: 0.025 }}
                  onPress={(event: any) => { if (!busy) void choosePin(event.nativeEvent.coordinate.latitude, event.nativeEvent.coordinate.longitude); }}>
                  {validPin && <Marker coordinate={{ latitude: Number(lat), longitude: Number(lon) }} title={copy.marker} />}
                </MapView> : <View style={styles.coordinates}>
                  <TextInput accessibilityLabel={copy.latitude} placeholder={copy.latitude} value={lat} editable={!busy} style={styles.input} onChangeText={v => { setLat(v); setConfirmed(false); pinWasPicked.current = true; setAddressResolved(true); }} />
                  <TextInput accessibilityLabel={copy.longitude} placeholder={copy.longitude} value={lon} editable={!busy} style={styles.input} onChangeText={v => { setLon(v); setConfirmed(false); pinWasPicked.current = true; setAddressResolved(true); }} />
                </View>}
                <Text style={[styles.hint, styles.mapHelp]}>{copy.mapHint}</Text>
              </>}
            </View>
            {!validPin && <Text style={styles.error}>{copy.invalidPlace}</Text>}
            <Text style={styles.privacy}>{copy.privacy}</Text>
          </> : <>
            <Text style={styles.hint}>{copy.detailsIntro}</Text>
            <View style={styles.locationSummary}>
              <View style={styles.row}><MapPin size={18} color={Design.accent} /><Text style={[styles.label, styles.grow]}>{copy.location}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={copy.changeAddress} disabled={busy} onPress={() => changePage('location')} style={({ pressed }) => [styles.smallButton, pressed && styles.changePressed, busy && styles.disabled]}><ActionLabel style={styles.changeText}>{copy.change}</ActionLabel></Pressable>
              </View>
              <Text style={styles.addressText}>{address}</Text>
              {confirmed && <View style={styles.row}><Check size={14} color={Design.accent} /><ActionLabel style={styles.confirmed}>{copy.confirmedPlace}</ActionLabel></View>}
            </View>
            <View style={styles.section}>
              <Text style={styles.label}>{copy.description}</Text>
              <TextInput accessibilityLabel={copy.description} autoFocus={focusDescription} value={description} onChangeText={setDescription} multiline editable={!busy} maxLength={REPORT_DESCRIPTION_MAX} style={[styles.input, styles.description]} placeholder={copy.descriptionPlaceholder} placeholderTextColor={Design.placeholder} />
              {!validDescription && <Text accessibilityLiveRegion="polite" style={styles.error}>{copy.completeDescription}</Text>}
            </View>
            <View style={styles.section}>
              <Text style={styles.label}>{copy.when} <Text style={styles.optional}>· {copy.optional}</Text></Text>
              <View style={styles.chips}>{[copy.now, copy.earlier, copy.yesterday].map(value => <Pressable key={value} accessibilityRole="button" accessibilityLabel={value} accessibilityState={{ selected: when === value }} disabled={busy} onPress={() => setWhen(value)} style={[styles.chip, when === value && styles.chipSelected]}><ActionLabel style={[styles.chipText, when === value && styles.link]}>{value}</ActionLabel></Pressable>)}</View>
              <TextInput accessibilityLabel={copy.when} value={when} onChangeText={setWhen} editable={!busy} multiline maxLength={300} style={styles.input} placeholder={copy.whenPlaceholder} placeholderTextColor={Design.placeholder} />
            </View>
            <View style={styles.section}>
              <Text style={styles.label}>{copy.media} ({media.length})</Text>
              {!!media.length && <View style={styles.mediaGrid}>{media.map(item => <View key={item.mediaId} style={styles.mediaItem}>
                {/\.(mp4|mov|webm)(?:\?|$)/i.test(item.remoteUrl || item.localUri) ? <View style={[styles.photo, styles.video]}><Text style={styles.hint}>{copy.video}</Text></View> : <Image source={{ uri: item.localUri || item.remoteUrl || '' }} style={styles.photo} />}
                <Pressable accessibilityRole="button" disabled={busy} onPress={() => setMedia(items => items.filter(candidate => candidate.mediaId !== item.mediaId))} style={styles.remove} accessibilityLabel={copy.removeLabel}><X size={14} color={DesignStatus.red.fg} /><ActionLabel style={styles.removeText}>{copy.remove}</ActionLabel></Pressable>
              </View>)}</View>}
              {!media.length && <Text style={styles.hint}>{copy.emptyMedia}</Text>}
              <Pressable accessibilityRole="button" disabled={!canAddPhotos} onPress={takePhoto} style={[styles.outlineButton, !canAddPhotos && styles.disabled]}>{picking ? <ActivityIndicator color={Design.accent} /> : <Camera size={18} color={Design.accent} />}<ActionLabel style={styles.buttonText}>{copy.takePhoto}</ActionLabel></Pressable>
            </View>
          </>}
        </ScrollView>
        <View style={styles.footer}>
          {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.error}>{copy[error]}</Text>}
          <Text style={styles.footerHint}>{page === 'location' && !readyLocation ? copy.completeLocation : copy.notSent}</Text>
          <Pressable accessibilityRole="button" accessibilityState={{ disabled, busy: saving }} onPress={() => {
            if (page === 'location') { if (readyLocation) { setConfirmed(true); changePage('details'); } } else void save();
          }} disabled={disabled} style={[styles.primary, disabled && styles.disabled]}>
            {saving && <ActivityIndicator color={Design.card} />}<ActionLabel style={styles.primaryText}>{buttonLabel}</ActionLabel>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={busy} onPress={back} style={styles.cancel}>
            {page === 'details' && firstLocation && <ArrowLeft size={16} color={Design.muted} />}<ActionLabel style={styles.cancelText}>{page === 'details' && firstLocation ? copy.back : copy.cancel}</ActionLabel>
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: Design.evidence, alignItems: 'center', justifyContent: 'center' },
  sheet: { flex: 1, width: '100%', maxWidth: 600, backgroundColor: Design.card, overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1, borderColor: Design.line },
  headerText: { flex: 1, minWidth: 0, gap: 4 }, eyebrow: { fontSize: 12, lineHeight: 18, color: Design.accent, fontWeight: '600' },
  title: { fontSize: 22, lineHeight: 29, fontWeight: '700', color: Design.ink, flexShrink: 1 },
  iconButton: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  body: { flex: 1 }, content: { padding: 20, gap: 20, paddingBottom: 24 },
  hint: { fontSize: 14, lineHeight: 21, color: Design.muted, flexShrink: 1 },
  section: { gap: 10 }, label: { fontSize: 16, lineHeight: 23, fontWeight: '600', color: Design.ink, flexShrink: 1 },
  optional: { fontSize: 13, fontWeight: '400', color: Design.muted },
  input: { minHeight: 52, paddingHorizontal: 14, paddingVertical: 12, borderWidth: 1, borderColor: Design.line, borderRadius: 12, color: Design.ink, fontSize: 16, lineHeight: 23, textAlignVertical: 'top', backgroundColor: Design.card },
  description: { minHeight: 110 },
  outlineButton: { minHeight: 48, paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderWidth: 1, borderColor: Design.line, borderRadius: 12, backgroundColor: Design.bg },
  buttonText: { flexShrink: 1, fontSize: 15, lineHeight: 22, color: Design.accent, fontWeight: '600', textAlign: 'center' },
  mapSection: { borderWidth: 1, borderColor: Design.line, borderRadius: 14, overflow: 'hidden' },
  mapToggle: { minHeight: 52, padding: 14, gap: 10, flexDirection: 'row', alignItems: 'center', backgroundColor: Design.bg },
  mapHelp: { padding: 12 }, coordinates: { padding: 12, gap: 10 }, privacy: { fontSize: 12, lineHeight: 18, color: Design.muted },
  locationSummary: { backgroundColor: Design.bg, borderWidth: 1, borderColor: Design.line, borderRadius: 14, padding: 14, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 }, grow: { flex: 1, minWidth: 0 },
  smallButton: { minHeight: 44, paddingHorizontal: 12, paddingVertical: 8, justifyContent: 'center', alignItems: 'center', flexShrink: 0, borderRadius: 10, backgroundColor: Design.accent },
  changeText: { fontSize: 14, lineHeight: 21, fontWeight: '600', color: Design.card, textAlign: 'center' }, changePressed: { backgroundColor: Design.brand },
  link: { color: Design.accent, fontWeight: '600' },
  addressText: { fontSize: 15, lineHeight: 23, color: Design.ink }, confirmed: { color: Design.accent, fontSize: 12, lineHeight: 18 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, chip: { minHeight: 44, maxWidth: '100%', paddingHorizontal: 14, paddingVertical: 10, borderWidth: 1, borderColor: Design.line, borderRadius: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  chipSelected: { borderColor: Design.accent, backgroundColor: DesignStatus.teal.bg }, chipText: { fontSize: 13, lineHeight: 20, color: Design.muted, textAlign: 'center' },
  mediaGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 }, mediaItem: { width: 112, gap: 4 }, photo: { width: '100%', height: 88, borderRadius: 10, backgroundColor: Design.control }, video: { padding: 10, justifyContent: 'center' },
  remove: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 }, removeText: { fontSize: 13, lineHeight: 20, color: DesignStatus.red.fg, flexShrink: 1 },
  footer: { paddingHorizontal: 20, paddingTop: 10, paddingBottom: 4, gap: 8, borderTopWidth: 1, borderColor: Design.line, backgroundColor: Design.card }, footerHint: { textAlign: 'center', color: Design.muted, fontSize: 12, lineHeight: 18 },
  primary: { minHeight: 50, paddingVertical: 14, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, backgroundColor: Design.accent, borderRadius: 12 },
  primaryText: { flexShrink: 1, color: Design.card, textAlign: 'center', fontSize: 16, lineHeight: 23, fontWeight: '700' },
  cancel: { minHeight: 44, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }, cancelText: { flexShrink: 1, color: Design.muted, fontSize: 14, lineHeight: 21 },
  disabled: { opacity: 0.45 }, error: { color: DesignStatus.red.fg, fontSize: 13, lineHeight: 20 },
});
