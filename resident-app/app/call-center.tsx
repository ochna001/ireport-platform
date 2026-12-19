import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Share,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLiveKitRoomNative } from './hooks/useLiveKitRoomNative';
import { Colors } from '../constants/colors';
import { useAuth } from '../contexts/AuthProvider';
import { useLocation } from '../contexts/LocationProvider';
import {
  addTranscriptLine,
  CallSession,
  createCallSession,
  getAuthenticatedCallUserId,
  getCallSessionById,
  listTranscriptLines,
  updateCallSessionStatus,
} from '../lib/callSessions';
import {
  hasUsableLocationText,
  isValidPersonName,
  isValidPhilippineMobileNumber,
  normalizePhilippineMobileNumber,
  sanitizeName,
} from '../lib/inputValidation';

// Optional: expo-av and expo-haptics for sound/haptic feedback. Silent fallback if not installed.
let Audio: any = null;
let Haptics: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  Audio = require('expo-av').Audio;
} catch {}
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  Haptics = require('expo-haptics');
} catch {}

function useCallSounds() {
  const ringRef = useRef<{ sound: any } | null>(null);
  const oneShotsRef = useRef<Set<any>>(new Set());
  const soundGenerationRef = useRef(0);

  const stop = useCallback(async () => {
    soundGenerationRef.current += 1;
    try {
      await ringRef.current?.sound?.stopAsync();
      await ringRef.current?.sound?.unloadAsync();
    } catch {}
    ringRef.current = null;
    for (const s of oneShotsRef.current) {
      try { await s?.unloadAsync?.(); } catch {}
    }
    oneShotsRef.current.clear();
  }, []);

  const playRing = useCallback(async () => {
    if (!Audio) return;
    const stopping = stop();
    const generation = soundGenerationRef.current;
    await stopping;
    if (generation !== soundGenerationRef.current) return;
    try {
      const { sound } = await Audio.Sound.createAsync(
        { uri: 'https://www.soundjay.com/misc/sounds/bell-ringing-01.wav' },
        { shouldPlay: false, isLooping: true, volume: 0.7 },
      );
      if (generation !== soundGenerationRef.current) {
        await sound.unloadAsync();
        return;
      }
      ringRef.current = { sound };
      await sound.playAsync();
    } catch {}
  }, [stop]);

  const playConnected = useCallback(async () => {
    if (!Audio) return;
    const generation = soundGenerationRef.current;
    try {
      const { sound } = await Audio.Sound.createAsync(
        { uri: 'https://www.soundjay.com/misc/sounds/ding-3.mp3' },
        { shouldPlay: false, volume: 0.5 },
      );
      if (generation !== soundGenerationRef.current) {
        await sound.unloadAsync();
        return;
      }
      oneShotsRef.current.add(sound);
      sound.setOnPlaybackStatusUpdate((status: any) => {
        if (status.didJustFinish) {
          sound.unloadAsync().catch(() => {});
          oneShotsRef.current.delete(sound);
        }
      });
      await sound.playAsync();
    } catch {}
  }, []);

  const playEnd = useCallback(async () => {
    if (!Audio) return;
    try {
      const { sound } = await Audio.Sound.createAsync(
        { uri: 'https://www.soundjay.com/phone/sounds/phone-hang-up-2.mp3' },
        { shouldPlay: true, volume: 0.5 },
      );
      oneShotsRef.current.add(sound);
      sound.setOnPlaybackStatusUpdate((status: any) => {
        if (status.didJustFinish) {
          sound.unloadAsync().catch(() => {});
          oneShotsRef.current.delete(sound);
        }
      });
    } catch {}
  }, []);

  return { playRing, playConnected, playEnd, stop };
}

function useCallHaptics() {
  const impact = useCallback((style: 'light' | 'medium' | 'heavy') => {
    try {
      if (Haptics?.impactAsync) {
        const styleMap: Record<string, any> = { light: 'Light', medium: 'Medium', heavy: 'Heavy' };
        const mapped = Haptics.ImpactFeedbackStyle?.[styleMap[style] || 'Medium'] ?? Haptics.ImpactFeedbackStyle?.Medium;
        Haptics.impactAsync(mapped);
      } else if (Haptics?.notificationAsync) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType?.Success);
      }
    } catch {}
  }, []);

  return { impact };
}

export default function CallCenterScreen() {
  const CALL_WEB_URL_KEY = '@call_web_base_url';
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { session, signInAnonymously, isGuestMode, isOffline } = useAuth();
  const { location } = useLocation();

  const [reporterName, setReporterName] = useState('');
  const [reporterPhone, setReporterPhone] = useState('');
  const [incidentLocation, setIncidentLocation] = useState('');
  const [initialMessage, setInitialMessage] = useState('');

  const [activeSession, setActiveSession] = useState<CallSession | null>(null);
  const [transcriptInput, setTranscriptInput] = useState('');
  const [transcripts, setTranscripts] = useState<{ id?: number; speaker?: string; text?: string }[]>([]);

  const [startingCall, setStartingCall] = useState(false);
  const [sendingLine, setSendingLine] = useState(false);
  const [endingCall, setEndingCall] = useState(false);
  const [callWebUrl, setCallWebUrl] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [callNotice, setCallNotice] = useState<string | null>(null);
  const locallyEndedRef = useRef(new Set<string>());
  const mountedRef = useRef(true);
  const startingRef = useRef(false);

  const callWebBaseUrl = (callWebUrl || process.env.EXPO_PUBLIC_CALL_WEB_URL || 'https://call-test.example.com').replace(/\/+$/, '');
  const { playRing, playConnected, playEnd, stop } = useCallSounds();
  const { impact } = useCallHaptics();

  // LiveKit native voice integration (prefer env/configured URL over hardcoded defaults)
  const liveKitServerUrl = (process.env.EXPO_PUBLIC_LIVEKIT_URL || 'wss://ireport-call-lxjaryqm.livekit.cloud').trim();
  const liveKitTokenUrl = (
    process.env.EXPO_PUBLIC_LIVEKIT_TOKEN_URL ||
    (callWebUrl.trim() ? `${callWebUrl.trim().replace(/\/+$/, '')}/token` : 'https://call.example.com/token')
  ).trim();
  const liveKit = useLiveKitRoomNative({
    serverUrl: liveKitServerUrl,
    tokenUrl: liveKitTokenUrl,
    roomName: activeSession?.room || '',
    role: 'caller',
  });

  // Screen state
  const screenState = useMemo(() => {
    if (!activeSession) return 'idle';
    switch (activeSession.status) {
      case 'initiated':
      case 'ringing':
        return 'calling';
      case 'active':
        return 'active';
      case 'ended':
      case 'failed':
        return 'ended';
      case 'cancelled':
        return 'declined';
      default:
        return 'idle';
    }
  }, [activeSession]);

  const isCallOpen = screenState === 'calling' || screenState === 'active';

  // Sound effects + LiveKit on status transitions
  const prevStatusRef = useRef(activeSession?.status);
  useEffect(() => {
    const prev = prevStatusRef.current;
    const curr = activeSession?.status;
    prevStatusRef.current = curr;

    if (prev === curr) return;

    if ((curr === 'initiated' || curr === 'ringing') && prev !== 'active') {
      playRing();
    } else if (curr === 'active') {
      stop();
      liveKit.connect();
    } else if (curr === 'ended' || curr === 'cancelled' || curr === 'failed') {
      stop().then(() => { playEnd(); });
      liveKit.disconnect();
    }
  }, [activeSession?.status, playRing, playEnd, stop, liveKit]);

  const voiceReady = liveKit.connected && liveKit.remoteAudioReady && liveKit.participants > 0 && !liveKit.reconnecting;
  const previousVoiceReadyRef = useRef(false);
  useEffect(() => {
    if (voiceReady && !previousVoiceReadyRef.current) {
      void playConnected();
      impact('heavy');
    }
    previousVoiceReadyRef.current = voiceReady;
  }, [voiceReady, playConnected, impact]);

  // Cleanup sounds on unmount
  useEffect(() => {
    return () => { stop(); };
  }, [stop]);

  useEffect(() => {
    const loadCallUrl = async () => {
      try {
        const saved = await AsyncStorage.getItem(CALL_WEB_URL_KEY);
        if (saved?.trim()) {
          setCallWebUrl(saved.trim().replace(/\/+$/, ''));
          return;
        }
      } catch {}
      setCallWebUrl((process.env.EXPO_PUBLIC_CALL_WEB_URL || 'https://call-test.example.com').replace(/\/+$/, ''));
    };
    loadCallUrl();
  }, []);

  const validateCallDetails = () => {
    if (isGuestMode || !session?.user?.id) {
      if (!isValidPersonName(reporterName)) {
        Alert.alert('Name required', 'Please enter your full name before starting an emergency call.');
        return null;
      }
      if (!isValidPhilippineMobileNumber(reporterPhone)) {
        Alert.alert('Invalid phone number', 'Please enter an 11-digit mobile number that starts with 09.');
        return null;
      }
    } else if (reporterPhone.trim() && !isValidPhilippineMobileNumber(reporterPhone)) {
      Alert.alert('Invalid phone number', 'Please enter an 11-digit mobile number that starts with 09.');
      return null;
    }

    // Voice must not wait for GPS permission, a fresh fix, or geocoding. The
    // existing device position is separate from the incident location the caller confirms.
    const reporterLocation = location && Number.isFinite(location.coords.latitude) && Number.isFinite(location.coords.longitude)
      ? location : null;
    const confirmedText = incidentLocation.trim();
    return { reporterLocation, incidentLocation: hasUsableLocationText(confirmedText) ? confirmedText : '' };
  };

  useEffect(() => {
    if (!activeSession?.id) return;
    const id = activeSession.id;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const latest = await getCallSessionById(id);
        if (!cancelled && latest && !locallyEndedRef.current.has(id)) setActiveSession(latest);
      } catch {}
    }, 3000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [activeSession?.id]);

  useEffect(() => {
    if (!activeSession?.id) return;
    const id = activeSession.id;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const lines = await listTranscriptLines(id);
        if (!cancelled && !locallyEndedRef.current.has(id)) setTranscripts(lines || []);
      } catch {}
    }, 2500);
    return () => { cancelled = true; clearInterval(timer); };
  }, [activeSession?.id]);

  const startCall = async () => {
    if (startingRef.current) return;
    if (isOffline) {
      Alert.alert('Offline', 'Call center requires internet connection to reach dispatchers.');
      return;
    }
    startingRef.current = true;
    setStartingCall(true);
    setCallNotice(null);
    impact('medium');
    try {
      const callDetails = validateCallDetails();
      if (!callDetails || !mountedRef.current) return;
      const callerId = await getAuthenticatedCallUserId(session?.user?.id, isGuestMode, signInAnonymously);
      if (!mountedRef.current) return;

      const created = await createCallSession({
        callerUserId: callerId,
        metadata: {
          reporter_name: sanitizeName(reporterName) || undefined,
          reporter_phone: reporterPhone.trim() ? normalizePhilippineMobileNumber(reporterPhone) : undefined,
          incident_location: callDetails.incidentLocation || undefined,
          reporter_latitude: callDetails.reporterLocation?.coords.latitude,
          reporter_longitude: callDetails.reporterLocation?.coords.longitude,
        },
      });

      if (!mountedRef.current) {
        void updateCallSessionStatus({ sessionId: created.id, status: 'cancelled' }).catch(() => {});
        return;
      }

      setIncidentLocation(callDetails.incidentLocation);

      setActiveSession(created);

      const firstMessage = initialMessage.trim();
      if (firstMessage) {
        try {
          await addTranscriptLine({ sessionId: created.id, room: created.room, speaker: 'caller', text: firstMessage });
          if (mountedRef.current) setInitialMessage('');
        } catch {
          if (mountedRef.current && !locallyEndedRef.current.has(created.id)) {
            setCallNotice('Your call has started, but your text note was not sent. Tell the dispatcher when they answer.');
          }
        }
      }
      try {
        const lines = await listTranscriptLines(created.id);
        if (mountedRef.current && !locallyEndedRef.current.has(created.id)) setTranscripts(lines || []);
      } catch {
        // Notes and transcription are optional; their failure must not orphan a ringing call.
      }
    } catch (error: any) {
      if (mountedRef.current) Alert.alert('Call failed', error?.message || 'Unable to start call');
    } finally {
      startingRef.current = false;
      if (mountedRef.current) setStartingCall(false);
    }
  };

  const sendTranscriptLine = async () => {
    if (!activeSession || !transcriptInput.trim()) return;
    setSendingLine(true);
    try {
      await addTranscriptLine({
        sessionId: activeSession.id,
        room: activeSession.room,
        speaker: 'caller',
        text: transcriptInput.trim(),
      });
      setTranscriptInput('');
      const lines = await listTranscriptLines(activeSession.id);
      setTranscripts(lines || []);
    } catch (error: any) {
      Alert.alert('Send failed', error?.message || 'Unable to send transcript line');
    }
    setSendingLine(false);
  };

  const endCall = useCallback(async () => {
    if (!activeSession || locallyEndedRef.current.has(activeSession.id)) return;
    const ended = { ...activeSession, status: 'ended' as const, ended_at: new Date().toISOString() };
    locallyEndedRef.current.add(activeSession.id);
    // Release the microphone immediately. Database/network availability cannot keep it open.
    liveKit.disconnect();
    void stop();
    setActiveSession(ended);
    setEndingCall(true);
    try {
      const updated = await updateCallSessionStatus({
        sessionId: activeSession.id,
        status: 'ended',
      });
      if (mountedRef.current) setActiveSession((current) => current?.id === updated.id ? updated : current);
      impact('medium');
    } catch {
      if (mountedRef.current) setCallNotice('Voice has ended on this phone. The call record could not be updated; dispatch may still see it as open.');
    } finally {
      if (mountedRef.current) setEndingCall(false);
    }
  }, [activeSession, impact, liveKit.disconnect, stop]);

  const saveCallUrl = async () => {
    const normalized = callWebUrl.trim().replace(/\/+$/, '');
    if (!normalized) {
      Alert.alert('Invalid URL', 'Please provide a valid call web base URL.');
      return;
    }
    await AsyncStorage.setItem(CALL_WEB_URL_KEY, normalized);
    setCallWebUrl(normalized);
    Alert.alert('Saved', 'Call web base URL updated.');
  };

  const copyRoom = async () => {
    if (!activeSession?.room) return;
    await Clipboard.setStringAsync(activeSession.room);
    Alert.alert('Copied', `Room ID: ${activeSession.room}`);
  };

  const shareResidentLink = async () => {
    if (!activeSession?.room) return;
    const url = `${callWebBaseUrl}/livekit-caller.html?room=${encodeURIComponent(activeSession.room)}`;
    await Share.share({ message: url, title: 'Voice Link' });
  };

  const resetCall = () => {
    stop();
    liveKit.disconnect();
    setCallNotice(null);
    setActiveSession(null);
    setTranscripts([]);
    setTranscriptInput('');
    setInitialMessage('');
  };

  // Navigation guard: confirm before leaving while call is active
  const handleBack = useCallback(() => {
    if (isCallOpen) {
      Alert.alert(
        'Call in progress',
        'Leaving this screen will end your emergency call. Are you sure?',
        [
          { text: 'Stay on call', style: 'cancel' },
          {
            text: 'End call & leave',
            style: 'destructive',
            onPress: () => {
              endCall();
              router.back();
            },
          },
        ],
      );
    } else {
      router.back();
    }
  }, [isCallOpen, endCall, router]);

  // Android hardware back button
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (isCallOpen) {
        handleBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [isCallOpen, handleBack]);

  // End call on unmount if still active
  const activeRef = useRef(activeSession);
  activeRef.current = activeSession;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const s = activeRef.current;
      if (s && !locallyEndedRef.current.has(s.id) && (s.status === 'ringing' || s.status === 'active' || s.status === 'initiated')) {
        locallyEndedRef.current.add(s.id);
        void updateCallSessionStatus({ sessionId: s.id, status: 'ended' }).catch(() => {});
      }
    };
  }, []);

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <StatusBar barStyle="dark-content" />
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity onPress={handleBack}>
            <Text style={styles.backText}>← Back</Text>
          </TouchableOpacity>
          <Text style={styles.title}>Emergency Call</Text>
          <View style={{ width: 50 }} />
        </View>

        <ScrollView contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 20) }]}>
          {callNotice && <Text style={styles.audioErrorText}>{callNotice}</Text>}
          {/* IDLE STATE */}
          {screenState === 'idle' && (
            <View style={styles.card}>
              <Text style={styles.instructionTitle}>Call Emergency Dispatch</Text>
              <Text style={styles.instructionSub}>
                An available dispatcher can answer your internet call. Stay on this screen while waiting.
              </Text>

              <View style={styles.divider} />

              <Text style={styles.fieldLabel}>{isGuestMode || !session?.user?.id ? 'Your details (required)' : 'Your details (optional)'}</Text>
              <TextInput
                style={styles.input}
                placeholder="Your name"
                placeholderTextColor="#9CA3AF"
                value={reporterName}
                onChangeText={setReporterName}
                autoCapitalize="words"
              />
              <TextInput
                style={styles.input}
                placeholder="Your phone number"
                placeholderTextColor="#9CA3AF"
                value={reporterPhone}
                onChangeText={(value) => setReporterPhone(normalizePhilippineMobileNumber(value).slice(0, 11))}
                keyboardType="phone-pad"
                maxLength={11}
              />
              <TextInput
                style={styles.input}
                placeholder="Incident location or landmark (optional)"
                placeholderTextColor="#9CA3AF"
                value={incidentLocation}
                onChangeText={setIncidentLocation}
              />
              <TextInput
                style={[styles.input, styles.multilineInput]}
                placeholder="Tell dispatch what happened (optional)"
                placeholderTextColor="#9CA3AF"
                value={initialMessage}
                onChangeText={setInitialMessage}
                multiline
              />

              <TouchableOpacity style={styles.bigCallButton} onPress={startCall} disabled={startingCall}>
                {startingCall ? (
                  <ActivityIndicator color="#fff" size="large" />
                ) : (
                  <Text style={styles.bigCallButtonText}>Call Emergency Dispatch</Text>
                )}
              </TouchableOpacity>
            </View>
          )}

          {/* CALLING STATE */}
          {screenState === 'calling' && (
            <View style={styles.card}>
              <View style={styles.callAnimationWrap}>
                <Text style={styles.callingLabel}>Calling dispatch...</Text>
                <Text style={styles.callingSub}>Waiting for a dispatcher to answer</Text>
                <ActivityIndicator color={Colors.primary} size="large" style={{ marginTop: 20 }} />
              </View>

              <View style={styles.divider} />

              <Text style={styles.fieldLabel}>Your details</Text>
              <Text style={styles.readonlyField}>
                {reporterName.trim() || 'Not provided'} | {reporterPhone.trim() || 'No phone'}
              </Text>
              <Text style={styles.readonlyField}>{incidentLocation.trim() || 'Incident location not yet confirmed. Tell the dispatcher where help is needed.'}</Text>

              <TouchableOpacity style={styles.dangerButton} onPress={endCall} disabled={endingCall}>
                {endingCall ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryButtonText}>Cancel Call</Text>}
              </TouchableOpacity>
            </View>
          )}

          {/* ACTIVE STATE */}
          {screenState === 'active' && (
            <View style={styles.card}>
              <View style={styles.connectedBanner}>
                <Text style={styles.connectedLabel}>{liveKit.reconnecting ? 'Reconnecting voice' : liveKit.error ? 'Voice unavailable' : voiceReady ? 'Dispatcher audio connected' : 'Dispatcher accepted your call'}</Text>
                <Text style={styles.connectedSub}>{liveKit.microphoneError ? 'Your microphone needs attention.' : liveKit.isMuted && voiceReady ? 'Your microphone is muted.' : voiceReady ? 'You can speak with the dispatcher.' : 'Wait for voice to connect before speaking.'}</Text>
              </View>

              <View style={styles.divider} />

              {/* LiveKit audio status & controls */}
              <View style={styles.audioStatusWrap}>
                {liveKit.connecting || liveKit.reconnecting ? (
                  <View style={styles.audioStatusRow}>
                    <ActivityIndicator size="small" color={Colors.primary} />
                    <Text style={styles.audioStatusText}>{liveKit.reconnecting ? 'Reconnecting voice...' : 'Connecting voice...'}</Text>
                  </View>
                ) : liveKit.error ? (
                  <View>
                    <Text style={styles.audioErrorText}>{liveKit.error}</Text>
                    <TouchableOpacity style={styles.audioButton} onPress={liveKit.connect}>
                      <Text style={styles.audioButtonText}>Retry voice connection</Text>
                    </TouchableOpacity>
                  </View>
                ) : liveKit.connected ? (
                  <View style={styles.audioControlsRow}>
                    <Text style={styles.audioStatusText}>{voiceReady ? 'Dispatcher audio available' : liveKit.participants > 0 ? 'Waiting for dispatcher audio' : 'Waiting for dispatcher to join voice'}</Text>
                    <View style={styles.audioButtonRow}>
                      <TouchableOpacity
                        style={[styles.audioButton, liveKit.isMuted && styles.audioButtonMuted]}
                        onPress={liveKit.toggleMute}
                      >
                        <Text style={styles.audioButtonText}>{liveKit.isMuted ? 'Unmute' : 'Mute'}</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.audioButton}
                        onPress={liveKit.toggleSpeaker}
                      >
                        <Text style={styles.audioButtonText}>{liveKit.speakerEnabled ? 'Speaker on' : 'Speaker off'}</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : (
                  <Text style={styles.audioStatusText}>Voice not connected</Text>
                )}
                {liveKit.microphoneError && <Text style={styles.audioErrorText}>{liveKit.microphoneError}</Text>}
              </View>

              <View style={styles.divider} />

              <Text style={styles.fieldLabel}>Call notes</Text>
              <View style={styles.transcriptBox}>
                {transcripts.length === 0 ? (
                  <Text style={styles.emptyText}>No messages yet.</Text>
                ) : transcripts.slice(-8).map((line, index) => (
                  <Text key={line.id || index} style={styles.transcriptLine}>
                    <Text style={styles.speaker}>{(line.speaker || 'caller').toUpperCase()}:</Text> {line.text}
                  </Text>
                ))}
              </View>

              <View style={styles.inputRow}>
                <TextInput
                  style={[styles.input, styles.rowInput]}
                  placeholder="Send a text update..."
                  placeholderTextColor="#9CA3AF"
                  value={transcriptInput}
                  onChangeText={setTranscriptInput}
                />
                <TouchableOpacity
                  style={[styles.sendButton, sendingLine && styles.buttonDisabled]}
                  onPress={sendTranscriptLine}
                  disabled={sendingLine}
                >
                  {sendingLine ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.sendButtonText}>Send</Text>}
                </TouchableOpacity>
              </View>

              <TouchableOpacity style={styles.dangerButton} onPress={endCall} disabled={endingCall}>
                {endingCall ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryButtonText}>End Call</Text>}
              </TouchableOpacity>
            </View>
          )}

          {/* ENDED / DECLINED STATE */}
          {(screenState === 'ended' || screenState === 'declined') && (
            <View style={styles.card}>
              <Text style={styles.endedTitle}>
                {screenState === 'declined' ? 'Call Declined' : 'Call Ended'}
              </Text>
              <Text style={styles.endedSub}>
                {screenState === 'declined'
                  ? 'The dispatcher was unable to take your call.'
                  : 'Your call has ended. If this is still an emergency, start another call.'}
              </Text>

              <TouchableOpacity style={styles.primaryButton} onPress={resetCall}>
                <Text style={styles.primaryButtonText}>Start Another Call</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* ADVANCED / TROUBLESHOOTING PANEL */}
          <View style={styles.advancedCard}>
            <TouchableOpacity
              style={styles.advancedToggle}
              onPress={() => setAdvancedOpen(!advancedOpen)}
            >
              <Text style={styles.advancedToggleText}>
                {advancedOpen ? '▼' : '▶'} Advanced / Troubleshooting
              </Text>
            </TouchableOpacity>
            {advancedOpen && (
              <View style={styles.advancedBody}>
                <Text style={styles.fieldLabel}>Voice Bridge URL</Text>
                <View style={styles.inputRow}>
                  <TextInput
                    style={[styles.input, styles.rowInput]}
                    placeholder="https://call-test.example.com"
                    placeholderTextColor="#9CA3AF"
                    value={callWebUrl}
                    onChangeText={setCallWebUrl}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  <TouchableOpacity style={styles.sendButton} onPress={saveCallUrl}>
                    <Text style={styles.sendButtonText}>Save</Text>
                  </TouchableOpacity>
                </View>

                {activeSession && (
                  <>
                    <Text style={[styles.fieldLabel, { marginTop: 10 }]}>Session Info</Text>
                    <Text style={styles.readonlyField}>Room: {activeSession.room}</Text>
                    <Text style={styles.readonlyField}>Status: {activeSession.status}</Text>
                    <Text style={styles.readonlyField}>ID: {activeSession.id}</Text>

                    <View style={styles.actionRow}>
                      <TouchableOpacity style={styles.inlineActionButton} onPress={copyRoom}>
                        <Text style={styles.inlineActionText}>Copy Room</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={styles.inlineActionButton} onPress={shareResidentLink}>
                        <Text style={styles.inlineActionText}>Share Link</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                )}
              </View>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  header: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: Colors.white,
  },
  backText: {
    color: Colors.primary,
    fontWeight: '600',
    width: 50,
  },
  backTextDisabled: {
    opacity: 0.3,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    color: Colors.text.primary,
  },
  content: {
    padding: 16,
    gap: 12,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    backgroundColor: Colors.white,
    padding: 18,
    gap: 12,
  },
  divider: {
    height: 1,
    backgroundColor: '#E5E7EB',
  },
  instructionTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: Colors.text.primary,
    textAlign: 'center',
  },
  instructionSub: {
    fontSize: 14,
    color: Colors.text.secondary,
    textAlign: 'center',
    lineHeight: 20,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#6B7280',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  input: {
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: Colors.text.primary,
    backgroundColor: Colors.white,
  },
  multilineInput: {
    minHeight: 72,
    textAlignVertical: 'top',
  },
  readonlyField: {
    fontSize: 14,
    color: '#6B7280',
    paddingVertical: 2,
  },
  bigCallButton: {
    marginTop: 8,
    backgroundColor: '#DC2626',
    borderRadius: 16,
    paddingVertical: 18,
    alignItems: 'center',
    shadowColor: '#DC2626',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 6,
  },
  bigCallButtonText: {
    color: '#fff',
    fontWeight: '800',
    fontSize: 17,
    letterSpacing: 0.5,
  },
  primaryButton: {
    marginTop: 4,
    backgroundColor: Colors.primary,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  dangerButton: {
    marginTop: 8,
    backgroundColor: '#DC2626',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  voiceBridgeButton: {
    marginTop: 8,
    backgroundColor: '#0F766E',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  primaryButtonText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 15,
  },
  voiceBridgeButtonText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 15,
  },
  callAnimationWrap: {
    alignItems: 'center',
    paddingVertical: 20,
  },
  callingLabel: {
    fontSize: 22,
    fontWeight: '800',
    color: Colors.text.primary,
  },
  callingSub: {
    fontSize: 14,
    color: Colors.text.secondary,
    marginTop: 6,
  },
  connectedBanner: {
    alignItems: 'center',
    paddingVertical: 16,
    backgroundColor: '#ECFDF5',
    borderRadius: 12,
  },
  connectedLabel: {
    fontSize: 20,
    fontWeight: '800',
    color: '#065F46',
  },
  connectedSub: {
    fontSize: 13,
    color: '#047857',
    marginTop: 4,
  },
  endedTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: Colors.text.primary,
    textAlign: 'center',
  },
  endedSub: {
    fontSize: 14,
    color: Colors.text.secondary,
    textAlign: 'center',
    lineHeight: 20,
  },
  transcriptBox: {
    minHeight: 100,
    maxHeight: 200,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    borderRadius: 12,
    padding: 12,
    backgroundColor: '#F9FAFB',
    gap: 6,
  },
  emptyText: {
    color: Colors.text.secondary,
    fontSize: 13,
  },
  transcriptLine: {
    color: Colors.text.primary,
    fontSize: 13,
    lineHeight: 18,
  },
  speaker: {
    fontWeight: '700',
    color: '#4B5563',
  },
  inputRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  rowInput: {
    flex: 1,
  },
  sendButton: {
    backgroundColor: '#111827',
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  sendButtonText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 14,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 8,
  },
  inlineActionButton: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#D1D5DB',
    paddingVertical: 10,
    alignItems: 'center',
    backgroundColor: '#F9FAFB',
  },
  inlineActionText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#374151',
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  advancedCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    backgroundColor: Colors.white,
    overflow: 'hidden',
  },
  advancedToggle: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#F9FAFB',
  },
  advancedToggleText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#9CA3AF',
  },
  advancedBody: {
    padding: 14,
    gap: 10,
  },
  audioStatusWrap: {
    paddingVertical: 8,
    gap: 8,
  },
  audioStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  audioControlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  audioButtonRow: {
    flexDirection: 'row',
    gap: 8,
  },
  audioButton: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#ECFDF5',
  },
  audioButtonMuted: {
    backgroundColor: '#FEE2E2',
  },
  audioButtonText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#065F46',
  },
  audioStatusText: {
    fontSize: 14,
    color: '#6B7280',
  },
  audioErrorText: {
    fontSize: 14,
    color: '#DC2626',
  },
});
