import { formatAdminLabel } from '../lib/adminDisplayName';
import type { ResidentIntake } from "../lib/residentReportPresentation";
import { ResizeMode, Video } from 'expo-av';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import {
  ArrowLeft,
  Bell,
  Building2,
  Camera,
  Clock3,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  History,
  MapPin,
  MessageCircle,
  Navigation,
  ShieldCheck,
  User,
  Users,
} from 'lucide-react-native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StatusBar,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import LocationCard from '../components/LocationCard';
import { MiniCard, StatusPill } from '../components/design';
import IncidentArrivalEstimate from '../components/IncidentArrivalEstimate';
import { Design, DesignStatus, type DesignStatusTone } from '../constants/designTokens';
import { useResidentDesignScale } from '../hooks/useResidentDesignScale';
import { useLanguage } from '../contexts/LanguageProvider';
import { getAgentKV2Client } from '../lib/agentKV2Runtime';
import type { ResidentAssessmentView } from '../lib/agentKV2Client';
import { getIncidentReference } from '../lib/incidentReference';
import { parseIncidentUpdateText } from '../lib/incidentUpdateContent';
import {
  buildResidentQuickAssessment,
  getResidentReceivingStation,
  getResidentStatusPresentation,
  getResidentReportJourney,
} from '../lib/residentReportPresentation';
import { supabase } from '../lib/supabase';
import { formatPhilippineAddress, isCoordinateAddress, reverseGeocodeWithOSM } from '../lib/geocoding';

const isVideoUrl = (url: string) => ['.mp4', '.mov', '.avi', '.mkv', '.webm', '.3gp']
  .some((extension) => url.toLowerCase().includes(extension));

interface Incident {
  id: string;
  incident_reference?: string | null;
  reference_year?: number | null;
  reference_number?: number | null;
  agency_type: string;
  description: string;
  status: string;
  location_address: string;
  latitude: number;
  longitude: number;
  reporter_latitude?: number;
  reporter_longitude?: number;
  created_at: string;
  updated_at: string;
  media_urls: string[];
  reporter_id: string;
  assigned_station_id?: string;
  assigned_officer_id?: string | null;
  assigned_officer_ids?: string[] | null;
  crime_type?: string;
  suspect_description?: string;
  fire_type?: string;
  estimated_damage?: string;
  disaster_type?: string;
  affected_count?: number;
  casualties_category?: string;
  casualties_count?: number;
}

interface AssignedStation {
  id: number;
  name: string;
  address: string;
  contact_number: string;
  latitude: number;
  longitude: number;
}

interface StatusHistoryItem {
  id: string;
  status: string;
  notes: string | null;
  changed_at: string;
  changed_by: string | null;
  actor_label?: string;
}

interface IncidentUpdateItem {
  id: string;
  update_text: string;
  update_type: string;
  source: string;
  created_at: string;
}

type DetailTab = 'summary' | 'updates' | 'location';

const ASSESSMENT_POLL_INTERVAL_MS = 5_000;
const ASSESSMENT_POLL_MAX_ATTEMPTS = 24;

const getResidentDescription = (description: string, emptyLabel: string) =>
  /^Photo report with no text description/i.test(description.trim())
    ? emptyLabel
    : description;

const calculateDistance = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const radius = 6371;
  const latitudeDelta = (lat2 - lat1) * Math.PI / 180;
  const longitudeDelta = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180)
    * Math.sin(longitudeDelta / 2) ** 2;
  return radius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const statusTone = (status: string): DesignStatusTone => {
  const milestone = getResidentStatusPresentation(status).milestone;
  if (milestone === 'received') return 'amber';
  if (milestone === 'assigned') return 'blue';
  if (milestone === 'responding' || milestone === 'on_scene') return 'teal';
  if (milestone === 'resolved') return 'green';
  if (milestone === 'rejected') return 'red';
  return 'slate';
};

const formatDate = (value: string) => new Date(value).toLocaleDateString('en-US', {
  month: 'long', day: 'numeric', year: 'numeric',
});
const formatTime = (value: string) => new Date(value).toLocaleTimeString('en-US', {
  hour: 'numeric', minute: '2-digit', hour12: true,
});

export default function IncidentDetailsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { value, font, touch } = useResidentDesignScale();
  const { t, language } = useLanguage();
  const params = useLocalSearchParams();
  const incidentId = (params.incidentId || params.id) as string;

  const [incident, setIncident] = useState<Incident | null>(null);
  const [loading, setLoading] = useState(true);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [intake, setIntake] = useState<ResidentIntake | null>(null);
  const [assignedStation, setAssignedStation] = useState<AssignedStation | null>(null);
  const [statusHistory, setStatusHistory] = useState<StatusHistoryItem[]>([]);
  const [incidentUpdates, setIncidentUpdates] = useState<IncidentUpdateItem[]>([]);
  const [agentKAssessment, setAgentKAssessment] = useState<ResidentAssessmentView | null>(null);
  const [assessmentRefreshTick, setAssessmentRefreshTick] = useState(0);
  const [activeTab, setActiveTab] = useState<DetailTab>('summary');
  const [showJourneyDetails, setShowJourneyDetails] = useState(false);
  const [showAssessment, setShowAssessment] = useState(false);
  const [mediaVisible, setMediaVisible] = useState(false);
  const [resolvedAddress, setResolvedAddress] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setResolvedAddress(null);
    if (!incident || (incident.location_address?.trim() && !isCoordinateAddress(incident.location_address))) return;
    if (!Number.isFinite(incident.latitude) || !Number.isFinite(incident.longitude)) return;
    void reverseGeocodeWithOSM(incident.latitude, incident.longitude).then((result) => {
      const address = formatPhilippineAddress(result.formattedAddress);
      if (active && !isCoordinateAddress(address) && address !== 'Address not found') setResolvedAddress(address);
    }).catch(() => {});
    return () => { active = false; };
  }, [incident]);

  useEffect(() => {
    if (!incidentId) return;
    let active = true;
    let busy = false;
    const load = async () => {
      if (busy || !active) return;
      busy = true;
      try {
        const [incidentResult, activityResult, intakeResult] = await Promise.all([
          supabase.from('incidents').select('*').eq('id', incidentId).single(),
          supabase.rpc('get_my_incident_activity', { p_incident_id: incidentId }),
          supabase.rpc('get_incident_intake', { p_incident_id: incidentId }),
        ]);
        if (!active) return;
        if (incidentResult.error) throw incidentResult.error;
        const loadedIncident = incidentResult.data as Incident;
        setIncident(loadedIncident);
        setIntake(intakeResult.error ? null : intakeResult.data as ResidentIntake | null);
        if (activityResult.error) {
          console.warn('Could not load incident activity RPC:', activityResult.error);
          setActivityError('Could not refresh report timeline. Showing report details.');
        } else {
          setActivityError(null);
          setStatusHistory((activityResult.data?.history || []) as StatusHistoryItem[]);
          const loadedUpdates = (activityResult.data?.updates || []) as IncidentUpdateItem[];
          setIncidentUpdates(loadedUpdates);
        }
        setAssignedStation(null);
        if (loadedIncident.assigned_station_id) {
          const stationResult = await supabase
            .from('agency_stations')
            .select('id, name, address, contact_number, latitude, longitude')
            .eq('id', loadedIncident.assigned_station_id)
            .single();
          if (active && !stationResult.error && stationResult.data) setAssignedStation(stationResult.data as AssignedStation);
        }
      } catch (error) {
        console.error('Error fetching incident details:', error);
        if (active) setActivityError('Could not refresh report activity. We will retry shortly.');
      } finally {
        busy = false;
        if (active) setLoading(false);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 30_000);
    const channel = supabase.channel(`incident-activity:${incidentId}`);
    for (const table of ['incidents', 'incident_status_history', 'incident_updates', 'incident_intake_routes', 'incident_triage_assessments']) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table,
        filter: `${table === 'incidents' ? 'id' : 'incident_id'}=eq.${incidentId}` }, () => {
        void load();
        if (table !== 'incident_status_history') {
          setAssessmentRefreshTick((tick) => tick + 1);
        }
      });
    }
    channel.subscribe();
    return () => { active = false; clearInterval(timer); void supabase.removeChannel(channel); };
  }, [incidentId]);

  // Refresh assessment whenever returning to Report Details (e.g., after sending an update in Team Chat)
  useFocusEffect(
    useCallback(() => {
      setAssessmentRefreshTick((tick) => tick + 1);
    }, []),
  );

  useEffect(() => {
    if (!incidentId) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const pollAssessment = async (attempt: number) => {
      const assessmentResult = await getAgentKV2Client()
        .getIncidentAssessment(incidentId)
        .catch(() => null);
      if (cancelled) return;
      if (assessmentResult?.assessment) {
        setAgentKAssessment(assessmentResult.assessment);
        // On a focus/update refresh, stop once fetched; initial mount still retries if null
        return;
      }
      if (attempt + 1 < ASSESSMENT_POLL_MAX_ATTEMPTS) {
        retryTimer = setTimeout(
          () => void pollAssessment(attempt + 1),
          ASSESSMENT_POLL_INTERVAL_MS,
        );
      }
    };

    void pollAssessment(0);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [incidentId, assessmentRefreshTick]);

  const visibleHistory = useMemo(() => {
    const filtered = statusHistory.filter((item) => !['ai_routing', 'pending'].includes(item.status));
    return filtered;
  }, [statusHistory]);

  const activityItems = useMemo(() => [
    ...visibleHistory.map(item => ({ kind: 'status' as const, item, time: item.changed_at })),
    ...incidentUpdates.map(item => ({ kind: 'update' as const, item, time: item.created_at })),
  ].sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime()), [visibleHistory, incidentUpdates]);

  const openDispatcherConversation = () => {
    if (!incident) return;
    const station = getResidentReceivingStation(intake, assignedStation);
    router.push({ pathname: '/incident-conversation', params: {
      incidentId: incident.id,
      reference: getIncidentReference(incident),
      ...(station?.name ? { stationName: station.name } : {}),
    } });
  };

  if (loading) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: Design.phone }}>
        <ActivityIndicator size="large" color={Design.accent} />
        <Text style={{ marginTop: value(10), color: Design.muted }}>{t('details.loading')}</Text>
      </View>
    );
  }

  if (!incident) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: Design.phone }}>
        <Text style={{ color: Design.ink }}>{activityError || t('details.notFound')}</Text>
      </View>
    );
  }

  const teamAssigned = Boolean(incident.assigned_officer_id || incident.assigned_officer_ids?.length);
  const presentation = getResidentStatusPresentation(incident.status, intake, language, teamAssigned);
  const receivingStation = getResidentReceivingStation(intake, assignedStation);
  const receivingStationLabel = receivingStation
    ? `${language === 'tl' ? (presentation.milestone === 'received' ? 'Ipinadala sa' : 'Station') : (presentation.milestone === 'received' ? 'Sent to' : 'Handling station')}: ${receivingStation.name}`
    : null;
  const distance = assignedStation
    ? calculateDistance(incident.latitude, incident.longitude, assignedStation.latitude, assignedStation.longitude)
    : null;
  const milestone = presentation.milestone;
  const progressIndex = milestone === 'resolved' || milestone === 'closed' ? 3
    : milestone === 'responding' || milestone === 'on_scene' ? 2
      : milestone === 'assigned' ? 1 : 0;
  const journey = getResidentReportJourney(incident.status, teamAssigned);
  const journeyProgressIndex = journey.currentIndex;
  const standardStages = {
    submitted: { label: t('details.stageSubmitted'), description: t('details.submittedDescription') },
    review: { label: t('details.stageReview'), description: t('details.reviewDescription') },
    response: { label: t('details.stageResponse'), description: t('details.responseDescription') },
    resolved: { label: t('details.stageResolved'), description: t('details.resolvedDescription') },
    closed: { label: presentation.label, description: presentation.hint },
    cancelled: { label: presentation.label, description: presentation.hint },
    rejected: { label: presentation.label, description: presentation.hint },
  };
  const journeyStages = journey.stages.map((stage) => standardStages[stage]);
  const currentStageLabel = journeyStages[journeyProgressIndex].label;
  const stationProgressText = progressIndex >= 3
    ? t('details.stationHandled').replace('{station}', assignedStation?.name || '')
    : progressIndex === 2
      ? t('details.stationResponding').replace('{station}', assignedStation?.name || '')
      : t('details.stationAssigned').replace('{station}', assignedStation?.name || '');
  const hasStoredIncidentLocation = Number.isFinite(incident.latitude)
    && Number.isFinite(incident.longitude)
    && Boolean(incident.location_address?.trim());
  const displayAddress = resolvedAddress || (
    !incident.location_address?.trim() || isCoordinateAddress(incident.location_address)
      ? 'Pinned location — address unavailable'
      : incident.location_address
  );
  const quickAssessment = buildResidentQuickAssessment(agentKAssessment, {
    language, hasIncidentLocation: hasStoredIncidentLocation,
  });
  const residentQuickCheck = quickAssessment.summary;
  const residentQuickCheckDetails = quickAssessment.details;
  const statusCardTitle = milestone === 'received'
    ? t('details.reviewTitle')
    : milestone === 'assigned'
      ? presentation.label
      : milestone === 'responding' || milestone === 'on_scene'
        ? t('details.respondingTitle')
        : presentation.label;
  const statusCardBody = assignedStation && ['assigned', 'responding', 'on_scene'].includes(milestone)
    ? `${stationProgressText}${distance !== null ? ` · ${distance.toFixed(1)} km` : ''}.`
    : presentation.hint;

  return (
    <View style={{ flex: 1, backgroundColor: Design.phone }}>
      <StatusBar barStyle="light-content" backgroundColor={Design.brand} />
      <View
        testID="details-status-head"
        style={{
          backgroundColor: Design.brand,
          paddingTop: insets.top + value(6),
          paddingHorizontal: value(14),
          paddingBottom: value(14),
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Pressable
            style={{ width: touch(16, 44), height: touch(16, 44), alignItems: 'center', justifyContent: 'center' }}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <ArrowLeft size={value(16)} color="#fff" />
          </Pressable>
          <View style={{ flex: 1, marginLeft: value(8) }}>
              <Text style={{ color: '#fff', fontSize: font(14), fontWeight: '600' }}>{t('details.reportDetails')}</Text>
            <Text style={{ color: 'rgba(255,255,255,.75)', fontSize: font(10), marginTop: value(2) }}>
              {getIncidentReference(incident)}
            </Text>
          </View>
        </View>
      </View>

      <View
        testID="details-next-card"
        style={{
          backgroundColor: Design.card,
          borderRadius: value(16),
          paddingVertical: value(12),
          paddingHorizontal: value(12),
          marginTop: -value(8),
          marginHorizontal: value(12),
          marginBottom: value(12),
          borderWidth: 1,
          borderColor: Design.line,
          shadowColor: '#10261f',
          shadowOpacity: 0.08,
          shadowRadius: 12,
          shadowOffset: { width: 0, height: 4 },
          elevation: 3,
        }}
      >
        <View style={{ alignSelf: 'flex-start' }}>
          <StatusPill label={presentation.label} tone={statusTone(incident.status)} prominent />
        </View>
        {receivingStationLabel ? (
          <View
            testID="details-receiving-station"
            style={{
              marginTop: value(8),
              paddingHorizontal: value(10),
              paddingVertical: value(6),
              borderRadius: value(10),
              backgroundColor: DesignStatus.teal.bg,
              flexDirection: 'row',
              alignItems: 'center',
              gap: value(6),
            }}
          >
            <Building2 size={value(14)} color={Design.brand} />
            <Text style={{ flex: 1, fontSize: font(10.5), lineHeight: font(14), fontWeight: '700', color: Design.brand }}>
              {receivingStationLabel}
            </Text>
          </View>
        ) : null}
        <View style={{ marginTop: value(8), flexDirection: 'row', alignItems: 'center' }}>
          <View style={{ flex: 1, paddingRight: value(8) }}>
            <Text style={{ fontSize: font(13.5), lineHeight: font(18), fontWeight: '800', color: Design.ink }}>
              {statusCardTitle}
            </Text>
            <Text style={{ fontSize: font(9.5), lineHeight: font(13.5), color: Design.muted, marginTop: value(3) }}>
              {statusCardBody}
            </Text>
          </View>
          <View style={{ width: value(40), height: value(40), borderRadius: 999, backgroundColor: DesignStatus.teal.bg, alignItems: 'center', justifyContent: 'center' }}>
            <MessageCircle size={value(20)} color={Design.accent} />
          </View>
        </View>
        {['assigned', 'responding', 'in_progress'].includes(incident.status) &&
          <IncidentArrivalEstimate key={incident.id} incidentId={incident.id} />}
      </View>

      <Pressable onPress={openDispatcherConversation} accessibilityRole="button" accessibilityLabel={t('details.chatDispatcher')}
        style={({ pressed }) => ({ marginHorizontal: value(14), marginBottom: value(10), padding: value(13), minHeight: touch(52), borderRadius: value(12), backgroundColor: Design.brand, flexDirection: 'row', alignItems: 'center', gap: value(10), opacity: pressed ? 0.8 : 1 })}>
        <View style={{ width: value(34), height: value(34), borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' }}>
          <Users size={value(18)} color="#fff" />
        </View>
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: value(6), flexWrap: 'wrap' }}>
            <Text style={{ color: '#fff', fontSize: font(12), fontWeight: '800' }} numberOfLines={1}>
              {receivingStation?.name
                ? (language === 'tl' ? `Mensahe sa ${receivingStation.name}` : `Message ${receivingStation.name}`)
                : (language === 'tl' ? 'Mensahe sa Dispatch at Responder' : 'Message Dispatch & Responders')}
            </Text>
            <View style={{ paddingHorizontal: value(6), paddingVertical: value(2), borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.2)' }}>
              <Text style={{ color: '#fff', fontSize: font(8.5), fontWeight: '800' }}>
                {language === 'tl' ? 'NAKA-SAVE' : 'SAVED CHAT'}
              </Text>
            </View>
          </View>
          <Text style={{ color: '#d8e6e1', marginTop: value(2), fontSize: font(10) }}>
            {['closed', 'cancelled', 'rejected'].includes(incident.status.toLowerCase())
              ? (language === 'tl' ? 'Tingnan ang naka-save na pag-uusap sa team' : 'View saved conversation with the dispatch team')
              : (language === 'tl'
                ? 'Direktang chat sa Desk Officer at Responder · Ina-update ang report'
                : 'Direct chat with Desk Officer & Responders · Auto-updates your report')}
          </Text>
        </View>
        <ChevronRight size={value(18)} color="#fff" />
      </Pressable>
      <View style={{ flexDirection: 'row', padding: value(3), marginHorizontal: value(14), marginBottom: value(10), borderRadius: value(11), backgroundColor: Design.card, borderWidth: 1, borderColor: Design.line }}>
        {([
          ['summary', t('details.summaryTab')],
          ['updates', t('details.updatesTab')],
          ['location', t('details.locationTab')],
        ] as const).map(([key, label]) => (
          <Pressable
            key={key}
            style={{
              minHeight: 44,
              justifyContent: 'center',
              paddingVertical: value(7),
              flex: 1,
              paddingHorizontal: value(6),
              borderRadius: value(9),
              backgroundColor: activeTab === key ? Design.brand : 'transparent',
            }}
            onPress={() => setActiveTab(key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: activeTab === key }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: value(5) }}>
              <Text style={{ fontSize: font(10.5), fontWeight: '700', textAlign: 'center', color: activeTab === key ? '#fff' : Design.ink }}>{label}</Text>
              {key === 'updates' && incidentUpdates.length > 0 ? (
                <View style={{ minWidth: value(18), height: value(18), paddingHorizontal: value(5), borderRadius: 999, alignItems: 'center', justifyContent: 'center', backgroundColor: activeTab === key ? '#fff' : Design.accent }}>
                  <Text style={{ fontSize: font(8.5), lineHeight: font(11), fontWeight: '800', color: activeTab === key ? Design.brand : '#fff' }}>{incidentUpdates.length}</Text>
                </View>
              ) : null}
            </View>
          </Pressable>
        ))}
      </View>

      <ScrollView contentContainerStyle={{ paddingHorizontal: value(14), paddingBottom: value(20) }} showsVerticalScrollIndicator={false}>
        {activeTab === 'summary' && (
          <>
            <MiniCard testID="details-compact-timeline">
              <Pressable
                onPress={() => setShowJourneyDetails((current) => !current)}
                accessibilityRole="button"
                accessibilityLabel={t('details.whatNext')}
                accessibilityState={{ expanded: showJourneyDetails }}
                style={{ minHeight: touch(44), marginBottom: value(8), flexDirection: 'row', alignItems: 'center' }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: font(9), fontWeight: '700', color: Design.muted, textTransform: 'uppercase', letterSpacing: 0.7 }}>
                    {t('details.whatNext')}
                  </Text>
                  <Text accessibilityRole="text" style={{ fontSize: font(11), fontWeight: '700', color: Design.brand, marginTop: value(2) }}>
                    {t('details.currentStage')}: {currentStageLabel}
                  </Text>
                </View>
                {showJourneyDetails ? <ChevronUp size={value(17)} color={Design.muted} /> : <ChevronDown size={value(17)} color={Design.muted} />}
              </Pressable>
              <View style={{ position: 'relative', paddingTop: value(4) }}>
                <View style={{ position: 'absolute', left: `${50 / journeyStages.length}%`, right: `${50 / journeyStages.length}%`, top: value(25), height: value(2), backgroundColor: '#dfe5e1' }}>
                  <View style={{ width: `${(journeyProgressIndex / (journeyStages.length - 1)) * 100}%`, height: '100%', backgroundColor: milestone === 'rejected' ? DesignStatus.red.fg : Design.accent }} />
                </View>
                <View style={{ flexDirection: 'row' }}>
                {journeyStages.map((stage, index) => (
                  <View key={stage.label} style={{ flex: 1, alignItems: 'center' }}>
                      <Text numberOfLines={1} style={{ fontSize: font(7.5), lineHeight: font(10), fontWeight: '700', color: milestone === 'rejected' ? DesignStatus.red.fg : Design.accent, marginBottom: value(1), opacity: index === journeyProgressIndex ? 1 : 0 }}>
                        {t('details.current')}
                      </Text>
                      <View style={{
                        width: value(18), height: value(18), borderRadius: 999,
                        alignItems: 'center', justifyContent: 'center',
                        backgroundColor: index === journeyProgressIndex && milestone === 'rejected' ? DesignStatus.red.fg : index <= journeyProgressIndex ? Design.accent : '#dfe5e1',
                        borderWidth: index === journeyProgressIndex ? 2 : 0,
                        borderColor: milestone === 'rejected' ? DesignStatus.red.fg : Design.accent,
                      }}>
                        <Text style={{ fontSize: font(9), fontWeight: '800', color: index <= journeyProgressIndex ? '#fff' : Design.navMuted }}>{index + 1}</Text>
                      </View>
                      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={{ width: '100%', paddingHorizontal: value(2), fontSize: font(8.5), lineHeight: font(11), fontWeight: index <= journeyProgressIndex ? '700' : '500', textAlign: 'center', color: index <= journeyProgressIndex ? Design.brand : Design.muted }}>{stage.label}</Text>
                  </View>
                ))}
                </View>
              </View>
              {showJourneyDetails ? <View style={{ marginTop: value(11), borderRadius: value(11), backgroundColor: DesignStatus.teal.bg, padding: value(10) }}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                  <View style={{ width: value(19), height: value(19), borderRadius: 999, backgroundColor: Design.accent, alignItems: 'center', justifyContent: 'center' }}>
                    <Text style={{ color: '#fff', fontSize: font(8.5), fontWeight: '800' }}>1</Text>
                  </View>
                  <View style={{ flex: 1, marginLeft: value(8) }}>
                    <Text style={{ fontSize: font(10), fontWeight: '800', color: Design.brand }}>{journeyStages[0].label}</Text>
                    <Text style={{ fontSize: font(9), lineHeight: font(13), color: Design.muted, marginTop: value(2) }}>{journeyStages[0].description}</Text>
                  </View>
                </View>
                <View style={{ height: 1, backgroundColor: '#c7e4da', marginVertical: value(8), marginLeft: value(27) }} />
                <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                  <View style={{ width: value(19), height: value(19), borderRadius: 999, backgroundColor: milestone === 'rejected' ? DesignStatus.red.fg : Design.accent, alignItems: 'center', justifyContent: 'center' }}>
                    <Text style={{ color: '#fff', fontSize: font(8.5), fontWeight: '800' }}>2</Text>
                  </View>
                  <View style={{ flex: 1, marginLeft: value(8) }}>
                    <Text style={{ fontSize: font(10), fontWeight: '800', color: milestone === 'rejected' ? DesignStatus.red.fg : Design.brand }}>{journeyStages[1].label}</Text>
                    <Text style={{ fontSize: font(9), lineHeight: font(13), color: Design.muted, marginTop: value(2) }}>{journeyStages[1].description}</Text>
                  </View>
                </View>
                {journeyStages.slice(2).map((stage, offset) => (
                  <React.Fragment key={stage.label}>
                    <View style={{ height: 1, backgroundColor: '#c7e4da', marginVertical: value(8), marginLeft: value(27) }} />
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                      <View style={{ width: value(19), height: value(19), borderRadius: 999, backgroundColor: offset + 2 === journeyProgressIndex ? Design.accent : Design.card, borderWidth: 1, borderColor: offset + 2 <= journeyProgressIndex ? Design.accent : Design.line, alignItems: 'center', justifyContent: 'center' }}>
                        <Text style={{ color: offset + 2 === journeyProgressIndex ? '#fff' : Design.brand, fontSize: font(8.5), fontWeight: '800' }}>{offset + 3}</Text>
                      </View>
                      <View style={{ flex: 1, marginLeft: value(8) }}>
                        <Text style={{ fontSize: font(10), fontWeight: '800', color: Design.brand }}>{stage.label}</Text>
                        <Text style={{ fontSize: font(9), lineHeight: font(13), color: Design.muted, marginTop: value(2) }}>{stage.description}</Text>
                      </View>
                    </View>
                  </React.Fragment>
                ))}
              </View> : null}
            </MiniCard>

            <MiniCard>
              <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: value(7) }}>
                <Camera size={value(15)} color={Design.accent} />
                <Text style={{ flex: 1, marginLeft: value(7), fontSize: font(11), fontWeight: '800', color: Design.ink }}>{t('details.whatSent')}</Text>
              </View>

              <Text style={{ fontSize: font(11.5), lineHeight: font(17), color: Design.ink }}>
                {getResidentDescription(incident.description, t('details.noWrittenDescription'))}
              </Text>

              <View style={{ marginTop: value(10), gap: value(7) }}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                  <Clock3 size={value(14)} color={Design.muted} />
                  <Text style={{ flex: 1, marginLeft: value(7), fontSize: font(10), lineHeight: font(14), color: Design.muted }}>
                    {t('details.submittedAt')
                      .replace('{date}', formatDate(incident.created_at))
                      .replace('{time}', formatTime(incident.created_at))}
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                  <MapPin size={value(14)} color={Design.muted} />
                  <Text style={{ flex: 1, marginLeft: value(7), fontSize: font(10), lineHeight: font(14), color: Design.muted }}>
                    {displayAddress}
                  </Text>
                </View>
              </View>

              {incident.casualties_category ? (
                <View style={{ marginTop: value(10), paddingTop: value(9), borderTopWidth: 1, borderTopColor: Design.line }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: value(10) }}>
                    <Text style={{ fontSize: font(9.5), color: Design.muted }}>People affected</Text>
                    <Text style={{ flex: 1, textAlign: 'right', fontSize: font(9.5), fontWeight: '700', color: Design.ink }}>
                      {incident.casualties_category}{incident.casualties_count ? ` (${incident.casualties_count})` : ''}
                    </Text>
                  </View>
                </View>
              ) : null}

              {incident.media_urls?.length ? (
                <Pressable
                  style={{ minHeight: touch(50), marginTop: value(10), paddingTop: value(9), borderTopWidth: 1, borderTopColor: Design.line, flexDirection: 'row', alignItems: 'center', gap: value(8) }}
                  onPress={() => setMediaVisible(true)}
                  accessibilityRole="button"
                  accessibilityLabel={`View ${incident.media_urls.length} attached media`}
                >
                  {(incident.media_urls || []).slice(0, 2).map((url) => isVideoUrl(url) ? (
                    <View key={url} style={{ width: value(40), height: value(40), borderRadius: value(9), backgroundColor: Design.evidence, alignItems: 'center', justifyContent: 'center' }}>
                      <Text style={{ fontSize: font(8), color: '#fff' }}>VIDEO</Text>
                    </View>
                  ) : (
                    <Image key={url} source={{ uri: url }} style={{ width: value(40), height: value(40), borderRadius: value(9), backgroundColor: Design.evidence }} />
                  ))}
                  <Text style={{ flex: 1, fontSize: font(9.5), color: Design.accent, fontWeight: '700' }}>
                    {t('details.viewAttachments').replace('{count}', String(incident.media_urls.length))}
                    {incident.media_urls.length === 1 ? '' : 's'}
                  </Text>
                  <ChevronRight size={value(16)} color={Design.muted} />
                </Pressable>
              ) : (
                <Text style={{ marginTop: value(9), paddingTop: value(9), borderTopWidth: 1, borderTopColor: Design.line, fontSize: font(9.5), color: Design.muted }}>
                  {t('details.noMedia')}
                </Text>
              )}
            </MiniCard>

            <View style={{ marginBottom: value(8) }}>
              <Pressable
                testID="details-quick-assessment"
                onPress={() => setShowAssessment((current) => !current)}
                accessibilityRole="button"
                accessibilityLabel={`${t('details.quickCheck')}. ${residentQuickCheck}`}
                accessibilityState={{ expanded: showAssessment }}
                style={({ pressed }) => ({
                  minHeight: touch(64),
                  padding: value(12),
                  borderRadius: value(12),
                  borderWidth: 1,
                  borderColor: Design.line,
                  backgroundColor: Design.card,
                  opacity: pressed ? 0.82 : 1,
                })}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <View style={{ width: value(30), height: value(30), borderRadius: 999, backgroundColor: DesignStatus.teal.bg, alignItems: 'center', justifyContent: 'center' }}>
                    <MessageCircle size={value(17)} color={Design.accent} />
                  </View>
                  <View style={{ flex: 1, marginLeft: value(9) }}>
                    <Text style={{ fontSize: font(11.5), fontWeight: '800', color: Design.brand }}>{t('details.quickCheck')}</Text>
                    <Text style={{ marginTop: value(3), fontSize: font(10.5), lineHeight: font(15), color: Design.ink }}>
                      {residentQuickCheck}
                    </Text>
                  </View>
                  <ChevronRight
                    size={value(17)}
                    color={Design.muted}
                    style={showAssessment ? { transform: [{ rotate: '90deg' }] } : undefined}
                  />
                </View>
              </Pressable>
              {showAssessment ? (
                <MiniCard style={{ marginTop: value(6) }}>
                  <Text style={{ fontSize: font(9.5), lineHeight: font(14), color: Design.muted }}>
                    {t('details.quickIntro')}
                  </Text>
                  {agentKAssessment ? (
                    <View style={{ marginTop: value(10), gap: value(10) }}>
                      {residentQuickCheckDetails.length > 0 ? (
                        <AssessmentList
                          title={t('details.keyResults')}
                          items={residentQuickCheckDetails}
                          value={value}
                          font={font}
                        />
                      ) : null}
                      {quickAssessment.question ? (
                        <AssessmentList
                          title={t('details.helpfulDetail')}
                          items={[quickAssessment.question]}
                          value={value}
                          font={font}
                        />
                      ) : null}
                      <Text style={{ fontSize: font(8.5), lineHeight: font(12), color: Design.muted }}>
                        {agentKAssessment.advisory_disclaimer}
                      </Text>
                    </View>
                  ) : null}
                </MiniCard>
              ) : null}
            </View>
          </>
        )}

        {activeTab === 'updates' && (
          <MiniCard testID="details-updates-list">
            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: value(12) }}>
              <View style={{ width: value(32), height: value(32), borderRadius: 999, backgroundColor: DesignStatus.teal.bg, alignItems: 'center', justifyContent: 'center' }}>
                <History size={value(17)} color={Design.accent} />
              </View>
              <View style={{ flex: 1, marginLeft: value(9) }}>
                <Text style={{ fontSize: font(12.5), fontWeight: '800', color: Design.ink }}>Report activity</Text>
                <Text style={{ fontSize: font(9.5), color: Design.muted, marginTop: value(2) }}>Latest update {formatTime(incident.updated_at || incident.created_at)}</Text>
              </View>
            </View>
            <TimelineItem label={t('details.stageSubmitted')} date={incident.created_at} first value={value} font={font} />
            {activityError && <Text accessibilityRole="alert" style={{ color: Design.muted }}>{activityError}</Text>}
            {activityItems.map((activity) => {
              if (activity.kind === 'status') {
                const item = activity.item;
                return <TimelineItem key={`status-${item.id}`} label={getResidentStatusPresentation(item.status, undefined, language).label}
                  date={item.changed_at} actor={formatAdminLabel(item.actor_label || 'Actor not recorded')} notes={item.notes ? formatAdminLabel(item.notes) : undefined}
                  value={value} font={font} />;
              }
              const item = activity.item;
              return (
              <View key={item.id} style={{ marginLeft: value(4), marginBottom: value(9), padding: value(10), borderRadius: value(11), backgroundColor: item.source === 'dispatcher' ? DesignStatus.teal.bg : Design.input, borderWidth: 1, borderColor: item.source === 'dispatcher' ? '#c7e4da' : Design.line }}>
                <Text style={{ fontSize: font(10), fontWeight: '700', color: Design.brand }}>
                  {item.update_type === 'system' && item.source === 'dispatcher'
                    ? 'Dispatch team question'
                    : item.source === 'citizen' || item.source === 'resident'
                      ? 'You replied'
                    : item.update_type === 'correction'
                      ? 'Correction added'
                      : 'Report update'}
                </Text>
                <View style={{ marginTop: value(2), gap: value(3) }}>
                  {parseIncidentUpdateText(item.update_text).map((segment, index) => {
                    if (segment.type === 'image') {
                      return (
                        <Pressable
                          key={`${item.id}-image-${index}`}
                          onPress={() => { void Linking.openURL(segment.value); }}
                          accessibilityRole="button"
                          accessibilityLabel="Open follow-up evidence image"
                          style={({ pressed }) => ({ opacity: pressed ? 0.82 : 1 })}
                        >
                          <Image
                            source={{ uri: segment.value }}
                            style={{ width: '100%', height: value(190), borderRadius: value(9), backgroundColor: Design.input, borderWidth: 1, borderColor: Design.line }}
                            resizeMode="contain"
                            accessibilityLabel="Follow-up evidence image"
                          />
                          <Text style={{ marginTop: value(3), fontSize: font(9), color: Design.accent }}>Tap to view full image</Text>
                        </Pressable>
                      );
                    }

                    if (segment.type === 'link') {
                      const displayUrl = segment.value.replace(/([./?&=_-])/g, '$1\u200B');
                      return (
                        <Pressable
                          key={`${item.id}-link-${index}`}
                          onPress={() => { void Linking.openURL(segment.value); }}
                          accessibilityRole="link"
                          accessibilityLabel={segment.value}
                        >
                          <Text style={{ fontSize: font(10), lineHeight: font(15), color: Design.accent }}>{displayUrl}</Text>
                        </Pressable>
                      );
                    }

                    return segment.value ? (
                      <Text key={`${item.id}-text-${index}`} style={{ fontSize: font(11), lineHeight: font(16), color: Design.ink }}>{segment.value}</Text>
                    ) : null;
                  })}
                </View>
                <Text style={{ fontSize: font(9.5), color: Design.muted, marginTop: value(3) }}>{formatDate(item.created_at)} · {formatTime(item.created_at)}</Text>
              </View>
              );
            })}
            <View style={{ marginTop: value(10), padding: value(10), borderRadius: value(11), backgroundColor: DesignStatus.teal.bg, flexDirection: 'row', alignItems: 'center' }}>
              <Bell size={value(15)} color={Design.accent} />
              <Text style={{ flex: 1, marginLeft: value(8), fontSize: font(9.5), lineHeight: font(14), color: Design.muted }}>We’ll notify you when the report status changes.</Text>
            </View>
            <Pressable
              onPress={openDispatcherConversation}
              accessibilityRole="button"
              style={({ pressed }) => ({ minHeight: touch(46), marginTop: value(12), borderRadius: value(12), backgroundColor: Design.brand, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}
            >
              <Users size={value(16)} color="#fff" />
              <Text style={{ marginLeft: value(7), color: '#fff', fontSize: font(11), fontWeight: '800' }}>
                {language === 'tl' ? 'Buksan ang team chat' : 'Open team chat'}
              </Text>
            </Pressable>
          </MiniCard>
        )}

        {activeTab === 'location' && (
          <>
            <MiniCard>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <View style={{ width: value(32), height: value(32), borderRadius: 999, backgroundColor: DesignStatus.teal.bg, alignItems: 'center', justifyContent: 'center' }}>
                  <MapPin size={value(17)} color={Design.accent} />
                </View>
                <View style={{ flex: 1, marginLeft: value(9) }}>
                  <Text style={{ fontSize: font(11.5), fontWeight: '800', color: Design.ink }}>Location submitted with your report</Text>
                  <Text style={{ fontSize: font(9.5), color: Design.muted, marginTop: value(2) }}>{displayAddress}</Text>
                </View>
              </View>
            </MiniCard>
            <LocationCard
              location={{
                coords: { latitude: incident.latitude, longitude: incident.longitude, altitude: null, accuracy: null, altitudeAccuracy: null, heading: null, speed: null },
                timestamp: new Date(incident.created_at).getTime(),
              }}
              title="Incident location"
              coordinatesOnExpandOnly
            />
            <MiniCard>
              <Text style={{ fontSize: font(9), fontWeight: '800', color: Design.muted, textTransform: 'uppercase', letterSpacing: 0.7 }}>Incident location</Text>
              <Text style={{ fontSize: font(12), fontWeight: '800', color: Design.ink, marginTop: value(6) }}>{displayAddress}</Text>
              <Text selectable style={{ fontSize: font(10), color: Design.muted, marginTop: value(4) }}>{incident.latitude.toFixed(6)}, {incident.longitude.toFixed(6)}</Text>
              <Text style={{ fontSize: font(9.5), color: Design.muted, marginTop: value(5) }}>Captured when the report was submitted on {formatDate(incident.created_at)}.</Text>
              <Pressable
                onPress={() => Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${incident.latitude},${incident.longitude}`)}
                accessibilityRole="button"
                style={({ pressed }) => ({ minHeight: touch(44), marginTop: value(10), borderTopWidth: 1, borderTopColor: Design.line, flexDirection: 'row', alignItems: 'center', opacity: pressed ? 0.65 : 1 })}
              >
                <Navigation size={value(15)} color={Design.accent} />
                <Text style={{ flex: 1, marginLeft: value(8), fontSize: font(10.5), fontWeight: '700', color: Design.brand }}>Open in maps</Text>
                <ChevronRight size={value(16)} color={Design.muted} />
              </Pressable>
              {assignedStation ? <Text style={{ fontSize: font(10), color: Design.muted, marginTop: value(5) }}>{assignedStation.name} · {assignedStation.address}</Text> : null}
            </MiniCard>
            <MiniCard style={{ backgroundColor: DesignStatus.teal.bg }}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <ShieldCheck size={value(17)} color={Design.accent} />
                <Text style={{ flex: 1, marginLeft: value(8), fontSize: font(9.5), lineHeight: font(14), color: Design.muted }}>Only authorized responders can use this location for the report.</Text>
              </View>
            </MiniCard>
            <Pressable
              onPress={openDispatcherConversation}
              accessibilityRole="button"
              style={({ pressed }) => ({ minHeight: touch(46), marginBottom: value(8), borderRadius: value(12), borderWidth: 1.5, borderColor: Design.accent, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.75 : 1 })}
            >
              <MapPin size={value(16)} color={Design.accent} />
              <Text style={{ marginLeft: value(7), color: Design.brand, fontSize: font(11), fontWeight: '800' }}>
                {language === 'tl' ? 'Magdagdag ng detalye ng lokasyon sa team chat' : 'Add location details in team chat'}
              </Text>
            </Pressable>
          </>
        )}
      </ScrollView>

      <Modal visible={mediaVisible} animationType="slide" onRequestClose={() => setMediaVisible(false)}>
        <View style={{ flex: 1, backgroundColor: '#10161a', paddingTop: insets.top }}>
          <Pressable
            style={{ minHeight: 48, paddingHorizontal: value(14), justifyContent: 'center' }}
            onPress={() => setMediaVisible(false)}
            accessibilityRole="button"
            accessibilityLabel="Close media viewer"
          >
            <Text style={{ color: '#fff', fontWeight: '600' }}>Close</Text>
          </Pressable>
          <ScrollView pagingEnabled showsVerticalScrollIndicator={false}>
            {(incident.media_urls || []).map((url, index) => (
              <View key={url} style={{ minHeight: 500, justifyContent: 'center' }}>
                {isVideoUrl(url) ? (
                  <Video source={{ uri: url }} style={{ width: '100%', height: 360 }} useNativeControls resizeMode={ResizeMode.CONTAIN} accessibilityLabel={`Attached video ${index + 1}`} />
                ) : (
                  <Image source={{ uri: url }} style={{ width: '100%', height: 500 }} resizeMode="contain" accessibilityLabel={`Attached photo ${index + 1}`} />
                )}
              </View>
            ))}
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

function TimelineItem({
  label,
  date,
  actor,
  notes,
  value,
  font,
}: {
  label: string;
  date: string;
  actor?: string;
  notes?: string;
  first?: boolean;
  value: (pixels: number) => number;
  font: (pixels: number) => number;
}) {
  return (
    <View style={{ borderLeftWidth: 3, borderLeftColor: Design.accent, paddingLeft: value(10), paddingBottom: value(10), marginLeft: value(4) }}>
      <Text style={{ fontSize: font(11), fontWeight: '600', color: Design.brand }}>{label}</Text>
      <Text style={{ fontSize: font(9.5), color: Design.muted, marginTop: value(2) }}>{formatDate(date)} · {formatTime(date)}</Text>
      {actor ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: value(4), marginTop: value(3) }}>
          <User size={value(10)} color={Design.muted} />
          <Text style={{ fontSize: font(9.5), color: Design.muted }}>{actor}</Text>
        </View>
      ) : null}
      {notes ? <Text style={{ fontSize: font(10), color: Design.ink, marginTop: value(3) }}>“{notes}”</Text> : null}
    </View>
  );
}

function AssessmentList({
  title,
  items,
  value,
  font,
}: {
  title: string;
  items: readonly string[];
  value: (pixels: number) => number;
  font: (pixels: number) => number;
}) {
  return (
    <View>
      <Text style={{ fontSize: font(9.5), fontWeight: '800', color: Design.brand }}>{title}</Text>
      <View style={{ marginTop: value(4), gap: value(3) }}>
        {items.map((item, index) => (
          <View key={`${title}-${index}`} style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
            <Text style={{ width: value(12), fontSize: font(9), lineHeight: font(13), color: Design.accent }}>•</Text>
            <Text style={{ flex: 1, fontSize: font(9), lineHeight: font(13), color: Design.ink }}>{item}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}
