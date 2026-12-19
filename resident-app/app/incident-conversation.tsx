import { reviewIncidentAttachments } from '../lib/reviewIncidentAttachments';
import { getAgentKV2Client } from '../lib/agentKV2Runtime';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';
import { launchLiveCamera } from '../lib/liveCamera';
import { ArrowLeft, Building2, CheckCircle2, Camera, Send, Users, X } from 'lucide-react-native';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Image, Keyboard, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Design, DesignStatus } from '../constants/designTokens';
import { useLanguage } from '../contexts/LanguageProvider';
import { compressImageForUpload } from '../lib/imageCompression';
import { createIncidentChatClient, type IncidentChatMessage } from '../lib/incidentChat';
import { parseIncidentUpdateText } from '../lib/incidentUpdateContent';
import { buildResidentQuickAssessment, getResidentReceivingStation, type ResidentIntake } from '../lib/residentReportPresentation';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import type { PhotoProvenance } from '../lib/photoProvenance';

const chat = createIncidentChatClient(supabase);
const REANALYSIS_POLL_INTERVAL_MS = 3000;
const REANALYSIS_POLL_MAX_ATTEMPTS = 8;

const TRIVIAL_CHAT_MESSAGE_RE =
  /^(?:ok(?:ay)?|k+|kk|sige|cge|ge|opo|oo|o?po|yes|yeah|yep|yup|no|nope|hindi|thanks?|thank\s+you|ty|tysm|salamat(?:\s+po)?|maraming\s+salamat(?:\s+po)?|copy(?:\s+po)?|noted(?:\s+po)?|alright|got\s+it|roger|wait(?:\s+lang)?|sandali(?:\s+lang)?|hi|hello|hey|kamusta|kumusta|good\s+(?:morning|afternoon|evening)|magandang\s+(?:umaga|hapon|gabi|araw))(?:\s+po)?[.!?,]*$/i;

function shouldTriggerReanalysis(text: string, hasPhoto: boolean, status: string | null): boolean {
  const normalizedStatus = (status || '').toLowerCase();
  if (['resolved', 'closed', 'cancelled', 'rejected'].includes(normalizedStatus)) {
    return false;
  }
  if (hasPhoto) return true;
  const trimmed = text.trim();
  if (!trimmed) return false;
  // Require at least 3 alphanumeric characters so bare emojis / single letters don't trigger AI analysis
  const alnumCount = (trimmed.match(/[a-z0-9]/gi) || []).length;
  if (alnumCount < 3) return false;
  if (TRIVIAL_CHAT_MESSAGE_RE.test(trimmed)) return false;
  return true;
}

type ReanalysisBannerState =
  | { kind: 'idle' }
  | { kind: 'rerouted'; stationName: string }
  | { kind: 'updated' };

export default function IncidentConversationScreen() {
  const params = useLocalSearchParams<{ incidentId: string; reference?: string; stationName?: string }>();
  const incidentId = Array.isArray(params.incidentId) ? params.incidentId[0] : params.incidentId;
  const reference = Array.isArray(params.reference) ? params.reference[0] : params.reference;
  const initialStationName = Array.isArray(params.stationName) ? params.stationName[0] : params.stationName;
  // Remount the thread when navigating between incidents so drafts and late
  // responses from the previous report cannot leak into the next one.
  return (
    <Conversation
      key={incidentId}
      incidentId={incidentId}
      reference={reference}
      initialStationName={initialStationName}
    />
  );
}

function Conversation({
  incidentId,
  reference,
  initialStationName,
}: {
  incidentId: string;
  reference?: string;
  initialStationName?: string;
}) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { language } = useLanguage();
  const fil = language === 'tl';
  const [messages, setMessages] = useState<IncidentChatMessage[]>([]);
  const [body, setBody] = useState('');
  const [photo, setPhoto] = useState<{ uri: string; provenance: PhotoProvenance } | null>(null);
  const [pickingPhoto, setPickingPhoto] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [incidentStatus, setIncidentStatus] = useState<string | null>(null);
  const [stationName, setStationName] = useState<string | null>(initialStationName?.trim() || null);
  const [reanalysis, setReanalysis] = useState<ReanalysisBannerState>({ kind: 'idle' });
  const [error, setError] = useState('');
  const [sendError, setSendError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const isClosed = incidentStatus !== null && ['closed', 'rejected', 'cancelled'].includes(incidentStatus.toLowerCase());
  const scroll = useRef<ScrollView>(null);
  const followBottom = useRef(true);
  const mounted = useRef(true);
  const sendLock = useRef(false);
  const stationNameRef = useRef<string | null>(initialStationName?.trim() || null);
  const lastAssessmentSigRef = useRef<string | null>(null);
  const reanalysisRunRef = useRef(0);
  const reanalysisTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attempt = useRef<{ id: string; body: string; photo: typeof photo; urls: string[] } | null>(null);

  useEffect(() => {
    stationNameRef.current = stationName;
  }, [stationName]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reanalysisRunRef.current += 1;
      if (reanalysisTimerRef.current) clearTimeout(reanalysisTimerRef.current);
    };
  }, []);

  const loadStationMeta = async (): Promise<string | null> => {
    if (!incidentId || !isSupabaseConfigured) return stationNameRef.current;
    try {
      const [statusRes, intakeRes] = await Promise.all([
        supabase.from('incidents').select('status, assigned_station_id').eq('id', incidentId).maybeSingle(),
        supabase.rpc('get_incident_intake', { p_incident_id: incidentId }),
      ]);
      if (!mounted.current) return stationNameRef.current;
      if (!statusRes.error && statusRes.data?.status) {
        setIncidentStatus(String(statusRes.data.status));
      }
      let assignedStationObj: { name?: string | null } | null = null;
      if (!statusRes.error && statusRes.data?.assigned_station_id) {
        const stRes = await supabase
          .from('agency_stations')
          .select('name')
          .eq('id', statusRes.data.assigned_station_id)
          .maybeSingle();
        if (!stRes.error && stRes.data?.name) assignedStationObj = stRes.data;
      }
      const intakeData = intakeRes.error ? null : (intakeRes.data as ResidentIntake | null);
      const resolved = getResidentReceivingStation(intakeData, assignedStationObj);
      if (mounted.current && resolved?.name) {
        setStationName(resolved.name);
        stationNameRef.current = resolved.name;
        return resolved.name;
      }
    } catch {
      // Keep last known station label if metadata refresh fails.
    }
    return stationNameRef.current;
  };

  // Capture initial resident-visible assessment summary so we only notify on significant updates
  useEffect(() => {
    if (!incidentId || !isSupabaseConfigured) return;
    let cancelled = false;
    void getAgentKV2Client()
      .getIncidentAssessment(incidentId)
      .then((res) => {
        if (!cancelled && res?.assessment) {
          lastAssessmentSigRef.current = buildResidentQuickAssessment(res.assessment, { language }).summary;
        }
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [incidentId, language]);

  useEffect(() => {
    if (!incidentId) { setError('Report not found.'); setLoading(false); return; }
    if (!isSupabaseConfigured) { setError('Messaging is unavailable until the app is configured.'); setLoading(false); return; }
    let active = true;
    let busy = false;
    const load = async () => {
      if (busy || !active) return;
      busy = true;
      try {
        const [result] = await Promise.all([
          chat.list(incidentId),
          loadStationMeta(),
        ]);
        if (active) {
          setMessages(result);
          setError('');
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Could not refresh messages. Please retry.');
      } finally {
        busy = false;
        if (active) setLoading(false);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    const appState = AppState.addEventListener('change', state => { if (state === 'active') void load(); });
    const channel = supabase.channel(`incident-chat:${incidentId}`)
      .on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: 'incident_messages', filter: `incident_id=eq.${incidentId}`,
      }, () => void load())
      .on('postgres_changes', {
        event: 'UPDATE', schema: 'public', table: 'incidents', filter: `id=eq.${incidentId}`,
      }, () => void load())
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'incident_intake_routes', filter: `incident_id=eq.${incidentId}`,
      }, () => void loadStationMeta())
      .subscribe();
    return () => { active = false; clearInterval(timer); appState.remove(); void supabase.removeChannel(channel); };
  }, [incidentId, refreshKey]);

  const startReanalysisFeedback = (previousStation: string | null) => {
    reanalysisRunRef.current += 1;
    const runId = reanalysisRunRef.current;
    if (reanalysisTimerRef.current) {
      clearTimeout(reanalysisTimerRef.current);
      reanalysisTimerRef.current = null;
    }
    const priorSummary = lastAssessmentSigRef.current;
    const genericFallback = buildResidentQuickAssessment(null, { language }).summary;

    const schedulePoll = (attemptNum: number) => {
      reanalysisTimerRef.current = setTimeout(async () => {
        if (!mounted.current || reanalysisRunRef.current !== runId) return;
        const [nextStation, assessmentRes] = await Promise.all([
          loadStationMeta(),
          getAgentKV2Client().getIncidentAssessment(incidentId).catch(() => null),
        ]);
        if (!mounted.current || reanalysisRunRef.current !== runId) return;

        const nextSummary = assessmentRes?.assessment
          ? buildResidentQuickAssessment(assessmentRes.assessment, { language }).summary
          : null;

        if (nextStation && nextStation !== previousStation) {
          if (nextSummary) lastAssessmentSigRef.current = nextSummary;
          setReanalysis({ kind: 'rerouted', stationName: nextStation });
          return;
        }
        if (nextSummary && nextSummary !== priorSummary && nextSummary !== genericFallback) {
          lastAssessmentSigRef.current = nextSummary;
          setReanalysis({ kind: 'updated' });
          return;
        }
        if (attemptNum + 1 < REANALYSIS_POLL_MAX_ATTEMPTS) {
          schedulePoll(attemptNum + 1);
        }
      }, REANALYSIS_POLL_INTERVAL_MS);
    };

    void getAgentKV2Client()
      .refreshIncident(reference || incidentId)
      .then(() => {
        if (!mounted.current || reanalysisRunRef.current !== runId) return;
        schedulePoll(0);
      })
      .catch(() => undefined);
  };

  const takePhoto = async () => {
    if (isClosed || sending || loading || pickingPhoto) return;
    Keyboard.dismiss();
    setPickingPhoto(true);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) throw new Error(fil ? 'Payagan ang camera access para makakuha ng larawan.' : 'Allow camera access to take a photo.');
      const result = await launchLiveCamera({ mediaTypes: ['images'], quality: 0.8, exif: true });
      if (!result.canceled && mounted.current && result.assets[0]) {
        const asset = result.assets[0];
        setPhoto({ uri: asset.uri, provenance: { photoSource: 'live_capture', capturedAt: new Date().toISOString() } });
      }
    } catch (err) { if (mounted.current) setSendError(err instanceof Error ? err.message : 'Could not open the camera.'); }
    finally { if (mounted.current) setPickingPhoto(false); }
  };

  const send = async () => {
    if (!incidentId || isClosed || pickingPhoto || sendLock.current || (!body.trim() && !photo)) return;
    sendLock.current = true; setSending(true); setSendError('');
    const text = body.trim();
    if (!attempt.current || attempt.current.body !== text || attempt.current.photo !== photo) {
      attempt.current = { id: randomUUID(), body: text, photo, urls: [] };
    }
    const current = attempt.current;
    try {
      if (current.photo && !current.urls.length) {
        const { data: session } = await supabase.auth.getSession();
        if (!session.session) throw new Error('Sign in again to send a message.');
        const compressed = await compressImageForUpload(current.photo.uri);
        const response = await fetch(compressed.uri);
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength > 10 * 1024 * 1024) throw new Error('Take a photo smaller than 10 MB.');
        const ext = compressed.uri.split('?')[0].split('.').pop()?.toLowerCase();
        const extension = ext && ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext) ? ext : 'jpg';
        const path = `incidents/chat/${session.session.user.id}/${current.id}.${extension}`;
        const { error: uploadError } = await supabase.storage.from('incident-media').upload(path, bytes, {
          contentType: `image/${extension === 'jpg' ? 'jpeg' : extension}`, upsert: false,
        });
        // A lost response may leave the deterministic upload in place. Reuse it
        // on retry; never replace another file or generate another message ID.
        if (uploadError && !/already exists|duplicate/i.test(uploadError.message)) throw uploadError;
        current.urls = [supabase.storage.from('incident-media').getPublicUrl(path).data.publicUrl];
      }
      if (current.photo && current.urls.length
          && !await reviewIncidentAttachments(incidentId, current.urls, fil, { [current.urls[0]]: current.photo.provenance })) return;
      const previousStation = stationNameRef.current;
      const message = await chat.send(incidentId, current.id, text, current.urls);
      if (!mounted.current) return;
      followBottom.current = true;
      setMessages(previous => [...previous.filter(item => item.id !== message.id), message]
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)));
      setBody(''); setPhoto(null); attempt.current = null;
      setRefreshKey(key => key + 1);
      // Delivery is already committed; trigger background reanalysis only for substantive updates or photos.
      if (shouldTriggerReanalysis(text, current.urls.length > 0, incidentStatus)) {
        startReanalysisFeedback(previousStation);
      }
    } catch (err) {
      if (!mounted.current) return;
      if (err instanceof Error && /this conversation is closed/i.test(err.message)) {
        setIncidentStatus('closed');
        setRefreshKey(key => key + 1);
      } else {
        setSendError(`${fil ? 'Hindi makumpirma ang pagpadala. Nandito pa ang mensahe mo; subukan muli.' : 'Could not confirm delivery. Your draft is still here; please retry.'} ${err instanceof Error ? err.message : ''}`);
      }
    } finally {
      sendLock.current = false;
      if (mounted.current) setSending(false);
    }
  };

  const teamDisplayName = stationName || (fil ? 'Dispatch at Responder' : 'Dispatch & Responders');

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, backgroundColor: Design.phone }}>
      <View style={{ paddingTop: insets.top + 12, paddingBottom: 14, paddingHorizontal: 16, backgroundColor: Design.brand, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={fil ? 'Bumalik' : 'Go back'} onPress={() => router.back()} style={{ minWidth: 44, minHeight: 44, justifyContent: 'center' }}><ArrowLeft size={24} color="#fff" /></Pressable>
        <View style={{ width: 38, height: 38, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' }}>
          <Users size={20} color="#fff" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: '#fff', fontSize: 16, fontWeight: '800' }} numberOfLines={1}>{teamDisplayName}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3, flexWrap: 'wrap' }}>
            <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.2)' }}>
              <Text style={{ color: '#fff', fontSize: 10, fontWeight: '800' }}>
                {fil ? 'HUMAN TEAM · NAKA-SAVE' : 'HUMAN TEAM · SAVED'}
              </Text>
            </View>
            {reference ? <Text style={{ color: '#d8e6e1', fontSize: 11 }}>{reference}</Text> : null}
          </View>
        </View>
      </View>

      <View style={{ paddingHorizontal: 16, paddingVertical: 10, backgroundColor: DesignStatus.teal.bg, borderBottomWidth: 1, borderBottomColor: Design.line, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Building2 size={15} color={Design.brand} />
        <Text style={{ flex: 1, color: Design.brand, fontSize: 12, lineHeight: 17 }}>
          {fil
            ? `Direkta mong kausap ang ${teamDisplayName} (Desk Officer at Field Responders). Naka-save ang chat at awtomatikong ina-update ang report mo.`
            : `Direct chat with ${teamDisplayName} (Desk Officer & Field Responders). Messages are saved and automatically update your report.`}
        </Text>
      </View>

      <ScrollView ref={scroll} contentContainerStyle={{ padding: 16, gap: 14, flexGrow: 1 }} keyboardShouldPersistTaps="handled" onScroll={event => {
        const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
        followBottom.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 100;
      }} scrollEventThrottle={100} onContentSizeChange={() => { if (followBottom.current) scroll.current?.scrollToEnd({ animated: false }); }}>
        {loading && <ActivityIndicator color={Design.accent} />}
        {!loading && !messages.length && <Text style={{ color: Design.muted, paddingVertical: 40, textAlign: 'center' }}>{fil ? 'Wala pang mensahe. Magpadala ng detalye, larawan, o tanong sa team.' : 'No messages yet. Send details, photos, or a question to the response team.'}</Text>}
        {/* A definite width avoids Android measuring wrapped text against a
            shrink-to-fit bubble and then clipping its final word. */}
        {messages.map(message => <View key={message.id} style={{ width: '90%', alignSelf: message.sender_role === 'resident' ? 'flex-end' : 'flex-start', backgroundColor: message.sender_role === 'resident' ? Design.brand : Design.card, borderRadius: 18, padding: 14, borderWidth: 1, borderColor: Design.line }}>
          <Text style={{ fontWeight: '800', fontSize: 11, marginBottom: 6, color: message.sender_role === 'resident' ? '#d8e6e1' : Design.accent }}>{message.sender_role === 'resident' ? (fil ? 'Ikaw' : 'You') : message.sender_role === 'dispatcher' ? (stationName ? `${stationName} · Desk Officer` : 'Desk Officer') : message.sender_role === 'responder' ? (fil ? 'Field Responder' : 'Field Responder') : 'Agent K'}{message.legacy ? (fil ? ' · Naunang report update' : ' · Earlier report update') : ''}</Text>
          {parseIncidentUpdateText(message.body).map((segment, index) => segment.type === 'image'
            ? <Pressable key={index} accessibilityRole="link" accessibilityLabel="Open photo" onPress={() => void Linking.openURL(segment.value)}><Image source={{ uri: segment.value }} style={{ width: '100%', height: 180, borderRadius: 10 }} resizeMode="contain" /></Pressable>
            : <Text key={index} textBreakStrategy="simple" android_hyphenationFrequency="none" onPress={segment.type === 'link' ? () => void Linking.openURL(segment.value) : undefined} style={{ alignSelf: 'stretch', paddingRight: 2, includeFontPadding: true, fontSize: 14, lineHeight: 22, color: message.sender_role === 'resident' ? '#fff' : Design.ink, textDecorationLine: segment.type === 'link' ? 'underline' : 'none' }}>{segment.value}</Text>)}
          {(message.media_urls || []).map(url => <Pressable key={url} accessibilityRole="link" accessibilityLabel="Open photo" onPress={() => void Linking.openURL(url)}><Image source={{ uri: url }} style={{ marginTop: 8, width: '100%', height: 180, borderRadius: 10 }} resizeMode="contain" /></Pressable>)}
          <Text style={{ marginTop: 8, fontSize: 10, color: message.sender_role === 'resident' ? '#d8e6e1' : Design.muted }}>{new Date(message.created_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</Text>
        </View>)}
      </ScrollView>

      {reanalysis.kind !== 'idle' && (
        <View
          accessibilityLiveRegion="polite"
          style={{
            paddingHorizontal: 14,
            paddingVertical: 8,
            borderTopWidth: 1,
            borderTopColor: Design.line,
            backgroundColor: DesignStatus.teal.bg,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <CheckCircle2 size={15} color={Design.brand} />
          <Text
            style={{
              flex: 1,
              fontSize: 12,
              fontWeight: '600',
              color: Design.brand,
            }}
          >
            {reanalysis.kind === 'rerouted'
              ? (fil ? `Inilipat ang report sa ${reanalysis.stationName}` : `Report routed to ${reanalysis.stationName}`)
              : (fil ? 'Na-update ang buod ng report gamit ang bagong detalye' : 'Report summary updated with your new details')}
          </Text>
          <Pressable
            onPress={() => setReanalysis({ kind: 'idle' })}
            accessibilityRole="button"
            accessibilityLabel={fil ? 'Isara' : 'Dismiss'}
            style={{ padding: 4 }}
          >
            <X size={14} color={Design.brand} />
          </Pressable>
        </View>
      )}

      {!!((!isClosed && sendError) || error) && <View accessibilityLiveRegion="polite" style={{ padding: 12, backgroundColor: '#fff2d9' }}><Text style={{ color: '#7b4b08', fontSize: 12 }}>{(!isClosed && sendError) || error}</Text><Pressable onPress={() => setRefreshKey(key => key + 1)} accessibilityRole="button"><Text style={{ color: '#7b4b08', textDecorationLine: 'underline', paddingVertical: 8 }}>{fil ? 'I-refresh' : 'Refresh messages'}</Text></Pressable></View>}
      {isClosed ? (
        <View style={{ borderTopWidth: 1, borderColor: Design.line, backgroundColor: Design.card, padding: 14, paddingBottom: Math.max(insets.bottom, 14) }}>
          <Text accessibilityLiveRegion="polite" style={{ color: Design.muted, fontSize: 13, textAlign: 'center', lineHeight: 19 }}>
            {fil
              ? 'Sarado na ang usapang ito. Maaaring makipag-ugnayan sa iyo ang estasyong humahawak sa report kung kailangan pa nila ng detalye.'
              : 'This conversation is closed. The handling station may contact you if more details are needed.'}
          </Text>
        </View>
      ) : (
        <View style={{ borderTopWidth: 1, borderColor: Design.line, backgroundColor: Design.card, padding: 12, paddingBottom: Math.max(insets.bottom, 12) }}>
          {photo && <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8 }}><Image source={{ uri: photo.uri }} style={{ width: 64, height: 64, borderRadius: 8 }} /><Pressable disabled={sending} onPress={() => setPhoto(null)} accessibilityRole="button" accessibilityLabel="Remove photo" style={{ padding: 12 }}><X size={20} color={Design.muted} /></Pressable></View>}
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
            <Pressable disabled={sending || loading || pickingPhoto} onPress={takePhoto} accessibilityRole="button" accessibilityLabel={fil ? 'Kunan ng litrato' : 'Take live photo'} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}><Camera size={24} color={Design.accent} /></Pressable>
            <TextInput value={body} onChangeText={setBody} editable={!sending} maxLength={2000} multiline placeholder={fil ? `Mensahe sa ${teamDisplayName}…` : `Message ${teamDisplayName}…`} accessibilityLabel={fil ? 'Mensahe sa team' : 'Message to team'} placeholderTextColor={Design.muted} style={{ flex: 1, minHeight: 44, maxHeight: 120, borderRadius: 14, padding: 12, backgroundColor: Design.phone, color: Design.ink, fontSize: 14 }} />
            <Pressable disabled={sending || loading || pickingPhoto || (!body.trim() && !photo)} onPress={() => void send()} accessibilityRole="button" accessibilityLabel={fil ? 'Ipadala ang mensahe' : 'Send message'} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: Design.accent, opacity: sending || pickingPhoto || (!body.trim() && !photo) ? 0.5 : 1 }}>{sending ? <ActivityIndicator color="#fff" /> : <Send size={20} color="#fff" />}</Pressable>
          </View>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}
