import { useFocusEffect, useRouter } from 'expo-router';
import { Building2, Camera, Film, Image as ImageIcon, Lock, Search, SquareCheckBig, X } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import {
    ActivityIndicator,
    Alert,
    FlatList,
    Image,
    Pressable,
    RefreshControl,
    ScrollView,
    StatusBar,
    StyleSheet,
    Text,
    TextInput,
    View
} from 'react-native';
import AppHeader from '../../components/AppHeader';
import { AgencyChip, agencyChipTone, SegmentedControl, StatusPill } from '../../components/design';
import { Colors } from '../../constants/colors';
import { Design, DesignRadius, type DesignStatusTone } from '../../constants/designTokens';
import { Fill, Label, Radius, Spacing, Tint, Type } from '../../constants/theme';
import { useAuth } from '../../contexts/AuthProvider';
import { useLanguage } from '../../contexts/LanguageProvider';
import { useReportDraft } from '../../contexts/ReportDraftProvider';
import { useCameraReportEntry } from '../../hooks/useCameraReportEntry';
import { useResidentDesignScale } from '../../hooks/useResidentDesignScale';
// import type { SavedDraft } from '../../contexts/ReportDraftProvider'; // DISABLED: chatbot-only
import { FAB_CONTENT_CLEARANCE } from '../../lib/cameraReportEntry';
import {
  adoptGuestV2Operations,
  getV2Queue,
  removeV2Operation,
  resetFailedV2Operations,
  type V2QueuedOperation,
} from '../../lib/agentKV2Queue';
import { replayV2Queue } from '../../lib/agentKV2Replay';
import { getAgentKV2Client } from '../../lib/agentKV2Runtime';
import { getIncidentReference } from '../../lib/incidentReference';
import {
  getQueue,
  isOnline,
  processQueue,
  QueuedIncident,
  removeFromQueue,
  resetQueueRetries,
} from '../../lib/offlineQueue';
import { formatRelativeTime } from '../../lib/relativeTime';
import {
  getResidentAgencyPresentation,
  getResidentReceivingStation,
  getResidentStatusPresentation,
  isResidentTerminalStatus,
  matchesResidentReportFilter,
  type ResidentIntake,
} from '../../lib/residentReportPresentation';
import { supabase } from '../../lib/supabase';

/** `.seg` filter options from the design. */

const isVideoUrl = (url: string) => /\.(mp4|mov|avi|mkv|webm|3gp)(\?|$)/i.test(url);

const getV2FactValue = (op: V2QueuedOperation, key: string): string => {
  const match = op.facts?.find(
    (fact) => fact.key === key && typeof fact.value === 'string' && fact.value.trim().length > 0,
  );
  return match ? match.value.trim() : '';
};

const getV2OperationPreview = (op: V2QueuedOperation): { title: string; subtitle: string } => {
  if (op.operationType === 'submit_report') {
    const description = getV2FactValue(op, 'description');
    const location =
      getV2FactValue(op, 'location_address_override') ||
      getV2FactValue(op, 'location_address');
    const mediaFallback = op.mediaIds?.length
      ? `${op.mediaIds.length} photo${op.mediaIds.length > 1 ? 's' : ''} attached`
      : 'Waiting to sync';
    return {
      title: description || 'Queued incident report',
      subtitle: location || mediaFallback,
    };
  }

  const label = op.operationType === 'append_correction' ? 'Report correction' : 'Follow-up update';
  const refPrefix = op.targetReference ? `${op.targetReference} · ` : '';
  return {
    title: op.updateText?.trim() || label,
    subtitle: `${refPrefix}${label}`,
  };
};

const getV2StatusBadge = (
  op: V2QueuedOperation,
): { label: string; tone: DesignStatusTone } => {
  if (op.state === 'failed') {
    return { label: 'Needs retry', tone: 'red' };
  }
  if (op.state === 'syncing') {
    return { label: 'Sending', tone: 'amber' };
  }
  return { label: 'Queued offline', tone: 'queued' };
};

interface Incident {
  id: string;
  incident_reference?: string | null;
  reference_year?: number | null;
  reference_number?: number | null;
  agency_type: string;
  description: string;
  status: string;
  location_address: string;
  created_at: string;
  media_urls: string[];
}

export default function ReportsScreen() {
  const router = useRouter();
  const { session, isAnonymous, deviceId, isOffline } = useAuth();
  const { t, language } = useLanguage();
  const filterOptions = [
    { value: 'all', label: t('reports.filter.all') },
    { value: 'active', label: t('reports.filter.active') },
    { value: 'completed', label: t('reports.filter.completed') },
  ] as const;
  const { /* savedDrafts, loadDraftFromList, deleteSavedDraft */ } = useReportDraft(); // DISABLED: chatbot-only
  const { startCameraReport } = useCameraReportEntry();
  const { value, font } = useResidentDesignScale();
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [intakeByIncidentId, setIntakeByIncidentId] = useState<Record<string, ResidentIntake>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [reportFilter, setReportFilter] = useState<'all' | 'active' | 'completed'>('active');
  const [search, setSearch] = useState('');
  const [showEarlier, setShowEarlier] = useState(false);
  const [pendingReports, setPendingReports] = useState<QueuedIncident[]>([]);
  const [pendingV2Reports, setPendingV2Reports] = useState<V2QueuedOperation[]>([]);
  const [syncing, setSyncing] = useState(false);

  const userId = session?.user?.id;
  const ownerScope = !session || session.user.is_anonymous ? 'guest' : `user_${session.user.id}`;

  // Fetch pending offline reports (both v1 and Agent K v2)
  const fetchPendingReports = useCallback(async () => {
    const [v1Queue, v2Queue] = await Promise.all([getQueue(), getV2Queue()]);
    const filteredV2 = v2Queue.filter((op) =>
      ownerScope.startsWith('user_')
        ? op.ownerScope === ownerScope || op.ownerScope === 'guest'
        : op.ownerScope === 'guest',
    );
    setPendingReports(v1Queue);
    setPendingV2Reports(filteredV2);
  }, [ownerScope]);

  // Manual sync function
  const handleManualSync = async () => {
    const online = await isOnline();
    if (!online) {
      Alert.alert('No Connection', 'Please connect to the internet to sync your reports.');
      return;
    }

    if (pendingReports.length === 0 && pendingV2Reports.length === 0) {
      Alert.alert('No Pending Reports', 'All your reports are already synced.');
      return;
    }

    setSyncing(true);
    try {
      if (ownerScope.startsWith('user_')) {
        await adoptGuestV2Operations(ownerScope);
      }
      await resetQueueRetries();
      await resetFailedV2Operations(ownerScope);

      const v1Result = pendingReports.length > 0
        ? await processQueue(
            (current, total) => console.log(`Syncing ${current}/${total}`),
            (id) => console.log(`Successfully synced: ${id}`),
            (id, error) => console.error(`Failed to sync ${id}:`, error),
          )
        : { successful: 0, failed: 0 };

      const v2Result = pendingV2Reports.length > 0
        ? await replayV2Queue(ownerScope, getAgentKV2Client())
        : { sent: [], stillQueued: 0, failed: 0, needsSignIn: false, needsReview: 0 };

      const totalSuccessful = v1Result.successful + v2Result.sent.length;
      const totalFailed = v1Result.failed + v2Result.failed + v2Result.stillQueued;

      await Promise.all([fetchIncidents(), fetchPendingReports()]);

      if (totalSuccessful > 0) {
        Alert.alert(
          'Sync Complete',
          `${totalSuccessful} report${totalSuccessful > 1 ? 's' : ''} synced successfully.${totalFailed > 0 ? ` ${totalFailed} failed.` : ''}`,
        );
      } else if (v2Result.needsSignIn) {
        Alert.alert('Sync Failed', 'Please sign in again to sync your saved reports.');
      } else if (totalFailed > 0) {
        Alert.alert('Sync Failed', 'Could not sync reports. Please try again later.');
      }
    } catch (error) {
      console.error('Sync error:', error);
      Alert.alert('Sync Error', 'An error occurred while syncing.');
    } finally {
      setSyncing(false);
    }
  };

  // Delete a queued v1 report
  const handleDeleteQueuedReport = (report: QueuedIncident) => {
    Alert.alert(
      t('reports.deleteQueuedTitle'),
      t('reports.deleteQueuedMessage'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: async () => {
            await removeFromQueue(report.id);
            await fetchPendingReports();
          },
        },
      ]
    );
  };

  // Delete a queued Agent K v2 report
  const handleDeleteQueuedV2Report = (op: V2QueuedOperation) => {
    Alert.alert(
      t('reports.deleteQueuedTitle'),
      t('reports.deleteQueuedMessage'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: async () => {
            await removeV2Operation(op.id);
            await fetchPendingReports();
          },
        },
      ]
    );
  };

  const fetchIncidents = useCallback(async () => {
    try {
      if (!userId) {
        setIncidents([]);
        setIntakeByIncidentId({});
        setLoading(false);
        setRefreshing(false);
        return;
      }

      const { data, error } = await supabase
        .from('incidents')
        .select('*')
        .eq('reporter_id', userId)
        .order('created_at', { ascending: false });
      if (error) throw error;
      const rows = (data || []) as Incident[];
      setIncidents(rows);
      if (rows.length > 0) {
        try {
          const { data: intakeRows, error: intakeError } = await supabase.rpc('get_my_incident_intakes', {
            p_incident_ids: rows.map((row) => row.id),
          });
          if (!intakeError && Array.isArray(intakeRows)) {
            const nextMap: Record<string, ResidentIntake> = {};
            for (const entry of intakeRows as Array<ResidentIntake & { incident_id?: string }>) {
              if (entry?.incident_id) nextMap[entry.incident_id] = entry;
            }
            setIntakeByIncidentId(nextMap);
          }
        } catch {
          // Receiving-station metadata is additive; keep list rendering if RPC fails.
        }
      } else {
        setIntakeByIncidentId({});
      }
    } catch (error: any) {
      console.error('Error fetching incidents:', error);
      // For guest users, silently handle the error since they may not have any reports yet
      // For authenticated users, show an alert
      if (!isAnonymous) {
        Alert.alert('Error', 'Failed to load your reports');
      }
      // Set empty array for guest users to show empty state gracefully
      setIncidents([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isAnonymous, userId]);

  // Live Realtime updates while Updates tab is open
  useEffect(() => {
    if (!userId) {
      setIncidents([]);
      return;
    }
    const channel = supabase
      .channel(`resident-incidents:${userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'incidents', filter: `reporter_id=eq.${userId}` },
        () => {
          void fetchIncidents();
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [userId, fetchIncidents]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void fetchIncidents();
    void fetchPendingReports();
  }, [fetchIncidents, fetchPendingReports]);

  // Tabs stay mounted between navigations, so reload on every return to Updates.
  // This is especially important while the list is empty: there is no FlatList
  // yet to provide the pull-to-refresh gesture.
  useFocusEffect(
    useCallback(() => {
      setRefreshing(true);
      void fetchIncidents();
      void fetchPendingReports();
    }, [fetchIncidents, fetchPendingReports]),
  );

  const searchTerm = search.trim().toLowerCase();
  const visibleIncidents = incidents
    .filter((incident) => {
      if (!matchesResidentReportFilter(incident.status, reportFilter)) return false;
      // The design's search placeholder is "Search place or reference…" — those
      // are the two recall cues a resident actually remembers.
      if (!searchTerm) return true;
      const haystack = [
        incident.location_address ?? '',
        getIncidentReference(incident),
        incident.description ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(searchTerm);
    })
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  const getAgencyColor = (agencyType: string) => {
    switch (agencyType) {
      case 'pnp':
        return Colors.agencies.pnp;
      case 'bfp':
        return Colors.agencies.bfp;
      case 'pdrrmo':
      case 'mdrrmo':
        return Colors.agencies.pdrrmo;
      default:
        return Colors.primary;
    }
  };

  const getAgencyName = (agencyType: string) => {
    switch (agencyType) {
      case 'pnp':
        return 'PNP';
      case 'bfp':
        return 'BFP';
      case 'pdrrmo':
      case 'mdrrmo':
        return 'MDRRMO';
      default:
        return 'Assignment pending';
    }
  };

  /**
   * Maps the resident-facing milestone onto the design's status ramp
   * (`.st.pending`, `.st.assigned`, `.st.progress`, `.st.resolved`).
   * One vocabulary, one colour set, list and detail.
   */
  const statusPillTone = (status: string): DesignStatusTone => {
    const { milestone } = getResidentStatusPresentation(status);
    switch (milestone) {
      case 'received':
        return 'amber';
      case 'assigned':
        return 'blue';
      case 'responding':
      case 'on_scene':
        return 'teal';
      case 'resolved':
        return 'green';
      case 'closed':
      case 'cancelled':
        return 'slate';
      case 'rejected':
        return 'red';
      default:
        return 'slate';
    }
  };

  const getResidentDescription = (description: string) => {
    const trimmed = description.trim();
    if (/^Photo report with no text description/i.test(trimmed)) {
      return 'No written description provided.';
    }
    if (/awaiting AI triage|fast report/i.test(trimmed)) {
      return 'Report submitted. Details are being reviewed.';
    }
    return trimmed;
  };

  const handleUpgradeAccount = () => {
    router.push('/screens/SignUpScreen');
  };

  /**
   * Empty-state CTA uses the exact same `startCameraReport()` handler as the
   * home hero and the persistent CameraFab — so all three entry points reach
   * the same camera flow and the same guided-intake route. A camera denial
   * still lands in guided intake (non-camera reporting path preserved).
   */
  const handleStartReport = startCameraReport;

  // DISABLED: chatbot-only reporting — drafts use incident-form flow
  // const handleContinueDraft = (draft: SavedDraft) => {
  //   loadDraftFromList(draft.id);
  //   router.push({
  //     pathname: '/incident-form',
  //     params: { agency: draft.agency || 'PNP', draftId: draft.id },
  //   });
  // };

  // const handleDeleteDraft = (draft: SavedDraft) => {
  //   Alert.alert(
  //     'Delete Draft?',
  //     'Are you sure you want to delete this draft? This cannot be undone.',
  //     [
  //       { text: 'Cancel', style: 'cancel' },
  //       {
  //         text: 'Delete',
  //         style: 'destructive',
  //         onPress: () => deleteSavedDraft(draft.id),
  //       },
  //     ]
  //   );
  // };

  /**
   * `.rcard` from the design artifact:
   *   52px thumbnail · agency chip + status pill · title · place · time ·
   *   reference + "View timeline →"
   * The thumbnail exists because a photo triggers recall faster than text.
   */
  const renderIncident = ({ item }: { item: Incident }) => {
    const intake = intakeByIncidentId[item.id] || null;
    const receivingStation = getResidentReceivingStation(intake);
    const presentation = getResidentStatusPresentation(item.status, intake, language);
    const agency = getResidentAgencyPresentation(item.agency_type, item.status);
    const resolvedAgencyCode = agency.isAssigned
      ? item.agency_type
      : receivingStation?.agency || null;
    const agencyLabel = resolvedAgencyCode
      ? getAgencyName(resolvedAgencyCode)
      : isResidentTerminalStatus(item.status) ? null : t('reports.assignmentPending');
    const thumbnail = item.media_urls?.[0];
    const stationPrefix = language === 'tl'
      ? (['assigned', 'in_progress', 'responding', 'resolved', 'closed'].includes(item.status.toLowerCase()) ? 'Station' : 'Ipinadala sa')
      : (['assigned', 'in_progress', 'responding', 'resolved', 'closed'].includes(item.status.toLowerCase()) ? 'Station' : 'Sent to');

    return (
      <Pressable
        style={({ pressed }) => [
          styles.rcard,
          {
            borderRadius: value(14),
            padding: value(11),
            marginBottom: value(10),
          },
          pressed && styles.rcardPressed,
        ]}
        onPress={() => {
          router.push({
            pathname: '/incident-details',
            params: { id: item.id },
          });
        }}
        accessibilityRole="button"
        accessibilityLabel={`${agencyLabel ? `${agencyLabel}, ` : ''}${presentation.label}. ${getResidentDescription(item.description)}`}
        accessibilityHint="Opens the report timeline"
      >
        <View style={[styles.rcardRow, { gap: value(8) }]}>
          {thumbnail && !isVideoUrl(thumbnail) ? (
            <Image
              source={{ uri: thumbnail }}
              style={{ width: value(52), height: value(52), borderRadius: value(9), backgroundColor: Design.evidence }}
              accessibilityIgnoresInvertColors
            />
          ) : (
            <View style={[styles.thumbEmpty, { width: value(52), height: value(52), borderRadius: value(9), backgroundColor: Design.evidence }]}>
              {thumbnail && isVideoUrl(thumbnail) ? (
                <Film size={value(18)} color="#e8efe9" />
              ) : (
                <ImageIcon size={value(14)} color="#e8efe9" />
              )}
            </View>
          )}

          <View style={styles.rcardBody}>
            <View style={styles.rcardHeader}>
              {agencyLabel ? <AgencyChip label={agencyLabel} tone={agencyChipTone(agencyLabel)} /> : null}
              <View style={styles.spacer} />
              <View style={styles.statusPillWrap}>
                <StatusPill label={presentation.label} tone={statusPillTone(item.status)} />
              </View>
            </View>

            <Text
              style={{
                fontSize: font(12),
                lineHeight: font(16),
                fontWeight: '600',
                color: Design.ink,
                marginTop: value(6),
                marginBottom: value(2),
              }}
              numberOfLines={2}
            >
              {getResidentDescription(item.description)}
            </Text>

            <Text style={{ fontSize: font(10), lineHeight: font(14), color: Design.muted }} numberOfLines={1}>
              {item.location_address || 'Location unavailable'} · {formatRelativeTime(item.created_at)}
            </Text>

            {receivingStation ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: value(4), marginTop: value(4) }}>
                <Building2 size={value(11)} color={Design.accent} />
                <Text
                  style={{ flex: 1, fontSize: font(10), lineHeight: font(14), fontWeight: '600', color: Design.brand }}
                  numberOfLines={1}
                >
                  {stationPrefix}: {receivingStation.name}
                </Text>
              </View>
            ) : null}

            <View style={[styles.rcardFooter, { marginTop: value(7), gap: value(8) }]}>
              <Text style={{ flex: 1, fontSize: font(10), color: Design.muted }} numberOfLines={1}>
                {getIncidentReference(item)}
              </Text>
              <Text style={{ fontSize: font(10), fontWeight: '700', color: Design.accent }}>
                {t('reports.viewTimeline')} →
              </Text>
            </View>
          </View>
        </View>
      </Pressable>
    );
  };

  if (loading) {
    return (
      <View style={styles.centerContainer}>
        <ActivityIndicator size="large" color={Colors.primary} />
        <View style={styles.loadingWrapper}>
          <Text style={styles.loadingText}>Loading Your Reports...</Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <StatusBar barStyle="dark-content" />

      {/* Design header copy: "Your reports" / "Track submitted reports". */}
      <AppHeader title={t('reports.title')} subtitle={t('reports.subtitle')} showNotifications />

      {/* Primary HTML hierarchy starts with the filter and search. Exceptional
          queue/guest states remain compact and follow that primary control row. */}
      {incidents.length > 0 && (
        <View style={{ paddingHorizontal: value(14) }}>
          <SegmentedControl
            testID="reports-filter"
            options={filterOptions}
            value={reportFilter}
            onChange={setReportFilter}
          />
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: value(7),
              minHeight: 44,
              backgroundColor: Design.card,
              borderWidth: 1,
              borderColor: Design.line,
              borderRadius: value(10),
              paddingHorizontal: value(11),
              marginBottom: value(10),
            }}
          >
            <Search size={value(13)} color={Design.placeholder} />
            <TextInput
              style={{ flex: 1, fontSize: font(11.5), color: Design.ink, paddingVertical: 0 }}
              value={search}
              onChangeText={setSearch}
              placeholder={t('reports.searchPlaceholder')}
              placeholderTextColor={Design.placeholder}
              autoCorrect={false}
              returnKeyType="search"
              accessibilityLabel="Search your reports by place or reference"
            />
          </View>
        </View>
      )}

      {pendingReports.length + pendingV2Reports.length > 0 && (() => {
        const totalPendingCount = pendingReports.length + pendingV2Reports.length;
        const hasFailedPending =
          pendingV2Reports.some((op) => op.state === 'failed') ||
          pendingReports.some((report) => report.retryCount >= 3);
        const maxVisiblePending = 5;
        const visibleV2 = pendingV2Reports.slice(0, maxVisiblePending);
        const visibleV1 = pendingReports.slice(0, Math.max(0, maxVisiblePending - visibleV2.length));
        const hiddenPendingCount = totalPendingCount - (visibleV2.length + visibleV1.length);

        return (
          <View style={[styles.pendingSection, { marginHorizontal: value(14), padding: value(10), borderRadius: value(12) }]}>
            <View style={styles.pendingHeader}>
              <Text style={styles.pendingTitle}>
                {totalPendingCount} report{totalPendingCount > 1 ? 's' : ''} saved on this device
              </Text>
              <Pressable
                style={({ pressed }) => [
                  styles.syncButton,
                  syncing && styles.syncButtonDisabled,
                  pressed && !syncing && styles.buttonPressed,
                ]}
                onPress={handleManualSync}
                disabled={syncing}
                accessibilityRole="button"
                accessibilityLabel="Send saved reports now"
                accessibilityState={{ disabled: syncing, busy: syncing }}
              >
                {syncing ? (
                  <ActivityIndicator size="small" color={Colors.white} />
                ) : (
                  <Text style={styles.syncButtonText}>
                    {hasFailedPending ? 'Retry now' : 'Send now'}
                  </Text>
                )}
              </Pressable>
            </View>
            <Text style={styles.pendingSubtext}>
              {isOffline
                ? 'Nothing is lost — these will send automatically when you are back online.'
                : hasFailedPending
                  ? 'Some saved reports need a retry. Tap “Retry now” to try sending them again.'
                  : 'You are online. Tap “Send now” to upload them.'}
            </Text>
            {visibleV2.map((op) => {
              const preview = getV2OperationPreview(op);
              const badge = getV2StatusBadge(op);
              return (
                <View key={op.id} style={styles.pendingItem}>
                  <View style={styles.pendingV2Content}>
                    <View style={styles.pendingV2TopRow}>
                      <StatusPill label={badge.label} tone={badge.tone} />
                      <Text style={styles.pendingV2Title} numberOfLines={1}>
                        {preview.title}
                      </Text>
                    </View>
                    <Text style={styles.pendingV2Subtitle} numberOfLines={1}>
                      {preview.subtitle}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => handleDeleteQueuedV2Report(op)}
                    style={styles.pendingDeleteBtn}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel="Delete pending report"
                  >
                    <X size={16} color={Label.tertiary} />
                  </Pressable>
                </View>
              );
            })}
            {visibleV1.map((report) => (
              <View key={report.id} style={styles.pendingItem}>
                <View style={styles.pendingItemContent}>
                  <View style={[styles.pendingAgencyDot, { backgroundColor: getAgencyColor(report.agency?.toLowerCase()) }]} />
                  <Text style={styles.pendingItemAgency}>{report.agency}</Text>
                  <Text style={styles.pendingItemDesc} numberOfLines={1}>
                    {report.description}
                  </Text>
                  {report.retryCount >= 3 && (
                    <View style={styles.pendingRetryBadgeWrap}>
                      <StatusPill label="Needs retry" tone="red" />
                    </View>
                  )}
                </View>
                <Pressable
                  onPress={() => handleDeleteQueuedReport(report)}
                  style={styles.pendingDeleteBtn}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Delete pending report"
                >
                  <X size={16} color={Label.tertiary} />
                </Pressable>
              </View>
            ))}
            {hiddenPendingCount > 0 && (
              <Text style={styles.pendingMore}>
                +{hiddenPendingCount} more pending...
              </Text>
            )}
          </View>
        );
      })()}

      {/* Anonymous User Prompt */}
      {isAnonymous && (
        <View style={styles.upgradePrompt}>
          <View style={styles.upgradeTitleRow}>
            <Lock size={16} color={Colors.primary} />
            <Text style={styles.upgradeTitle}>Save Your Reports</Text>
          </View>
          <Text style={styles.upgradeText}>
            Create an account to permanently save your reports and receive updates.
          </Text>
          <Pressable
            style={({ pressed }) => [styles.upgradeButton, pressed && styles.buttonPressed]}
            onPress={handleUpgradeAccount}
            accessibilityRole="button"
          >
            <Text style={styles.upgradeButtonText}>Create Account</Text>
          </Pressable>
        </View>
      )}

      {/* Reports List — the empty state teaches AND acts: it is a camera
          shortcut into the same shared capture flow as the FAB and hero. */}
      {incidents.length === 0 ? (
        <ScrollView
          contentContainerStyle={[styles.emptyContainer, { flexGrow: 1 }]}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        >
          <View style={styles.emptyIconWrap}>
            <SquareCheckBig size={40} color={Design.muted} />
          </View>
          <Text style={styles.emptyTitle}>No reports yet</Text>
          <Text style={styles.emptyText}>
            Capture the scene to start — your reports and their status will show up here.
          </Text>
          <Pressable
            testID="updates-empty-capture"
            style={({ pressed }) => [styles.emptyCta, pressed && styles.buttonPressed]}
            onPress={handleStartReport}
            accessibilityRole="button"
            accessibilityLabel="Capture the scene"
            accessibilityHint="Opens the camera, then the report assistant"
          >
            <Camera size={18} color={Colors.white} strokeWidth={2.2} accessibilityElementsHidden />
            <Text style={styles.emptyCtaText}>Capture the scene</Text>
          </Pressable>
        </ScrollView>
      ) : (
        <FlatList
          data={showEarlier ? visibleIncidents : visibleIncidents.slice(0, 3)}
          renderItem={renderIncident}
          keyExtractor={(item) => item.id}
          contentContainerStyle={[
            styles.listContent,
            { paddingHorizontal: value(14), paddingTop: 0 },
          ]}
          ListFooterComponent={
            visibleIncidents.length > 3 ? (
              <Pressable
                style={({ pressed }) => [
                  styles.earlierCard,
                  {
                    borderRadius: value(14),
                    padding: value(11),
                    marginBottom: value(10),
                    opacity: pressed ? 0.75 : 0.55,
                  },
                ]}
                onPress={() => setShowEarlier((current) => !current)}
                accessibilityRole="button"
                accessibilityLabel={showEarlier ? 'Hide earlier reports' : 'Show earlier reports'}
              >
                <View style={{ width: value(52), height: value(52), borderRadius: value(9), backgroundColor: Design.evidence }} />
                <Text style={{ fontSize: font(10), color: Design.muted }}>
                  {showEarlier ? 'Show recent reports only' : 'Earlier reports…'}
                </Text>
              </Pressable>
            ) : null
          }
          ListEmptyComponent={
            <View style={styles.filteredEmpty}>
              <Text style={styles.filteredEmptyTitle}>{t(reportFilter === 'active' ? 'reports.noActive' : 'reports.noCompleted')}</Text>
              <Text style={styles.filteredEmptyText}>Try another view to see your submitted reports.</Text>
            </View>
          }
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: Colors.background,
    paddingHorizontal: Spacing.xl,
  },
  loadingWrapper: {
    width: '100%',
    alignItems: 'center',
    marginTop: Spacing.md,
  },
  loadingText: {
    ...Type.b2,
    color: Label.secondary,
    textAlign: 'center',
  },
  upgradePrompt: {
    backgroundColor: Tint.blue,
    padding: Spacing.lg,
    margin: Spacing.lg,
    borderRadius: Radius.lg,
  },
  upgradeTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: Spacing.sm,
  },
  upgradeTitle: {
    ...Type.b1Emphasized,
    color: Label.primary,
  },
  upgradeText: {
    ...Type.b2,
    color: Label.secondary,
    marginBottom: Spacing.md,
  },
  upgradeButton: {
    backgroundColor: Colors.primary,
    minHeight: 44,
    paddingHorizontal: Spacing.lg,
    borderRadius: Radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  upgradeButtonText: {
    ...Type.b2Emphasized,
    color: Colors.white,
  },
  buttonPressed: {
    opacity: 0.88,
    transform: [{ scale: 0.98 }],
  },
  listContent: {
    paddingBottom: FAB_CONTENT_CLEARANCE,
  },
  earlierCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: Design.card,
    borderWidth: 1,
    borderColor: Design.line,
  },
  // `.rcard{background:#fff;border:1px solid var(--line);border-radius:14px;padding:11px}`
  rcard: {
    backgroundColor: Colors.white,
    borderRadius: DesignRadius.lg,
    padding: 13,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: Design.line,
  },
  rcardPressed: {
    backgroundColor: Fill.f1,
  },
  rcardRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 11,
  },
  // `.thumb{width:52px;height:52px;border-radius:9px;background:#43554e}`
  thumb: {
    width: 56,
    height: 56,
    borderRadius: DesignRadius.thumb,
    backgroundColor: '#43554e',
  },
  thumbEmpty: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  rcardBody: {
    flex: 1,
  },
  rcardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  spacer: {
    flex: 1,
    minWidth: 6,
  },
  statusPillWrap: {
    flexShrink: 0,
  },
  rcardTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
    color: Design.ink,
    marginTop: 7,
    marginBottom: 2,
  },
  rcardMeta: {
    fontSize: 13,
    color: Design.muted,
  },
  rcardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
  },
  rcardRef: {
    flex: 1,
    fontSize: 12,
    color: Design.muted,
  },
  // `<span style="color:var(--accent);font-weight:700">View timeline →</span>`
  rcardAction: {
    fontSize: 13,
    fontWeight: '700',
    color: Design.accent,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.xxxl,
    paddingBottom: FAB_CONTENT_CLEARANCE, // keep the CTA clear of the camera FAB
  },
  emptyIconWrap: {
    width: 96,
    height: 96,
    borderRadius: Radius.full,
    backgroundColor: Fill.f2,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.lg,
  },
  emptyTitle: {
    ...Type.t2Emphasized,
    color: Design.ink,
    marginBottom: Spacing.sm,
    textAlign: 'center',
  },
  emptyText: {
    ...Type.b2,
    color: Design.muted,
    textAlign: 'center',
    maxWidth: 280,
  },
  emptyCta: {
    marginTop: Spacing.xxl,
    backgroundColor: Colors.primary,
    minHeight: 48,
    paddingHorizontal: Spacing.xl,
    borderRadius: DesignRadius.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  emptyCtaText: {
    ...Type.b1Emphasized,
    color: Colors.white,
  },
  // `.seg` + `.search` row.
  filterBar: {
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.md,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: Colors.white,
    borderWidth: 1,
    borderColor: Design.line,
    borderRadius: DesignRadius.sm,
    paddingHorizontal: 12,
    minHeight: 44,
    marginBottom: Spacing.md,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    color: Design.ink,
    paddingVertical: 0,
  },
  filteredEmpty: {
    alignItems: 'center',
    paddingVertical: Spacing.xxxl,
    paddingHorizontal: Spacing.xl,
  },
  filteredEmptyTitle: {
    ...Type.b1Emphasized,
    color: Label.primary,
    marginBottom: Spacing.xs,
  },
  filteredEmptyText: {
    ...Type.b2,
    color: Label.secondary,
    textAlign: 'center',
  },
  // Pending reports styles
  pendingSection: {
    backgroundColor: Tint.yellow,
    margin: Spacing.lg,
    marginBottom: Spacing.sm,
    padding: Spacing.lg,
    borderRadius: Radius.lg,
  },
  pendingHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.sm,
  },
  pendingTitle: {
    ...Type.b1Emphasized,
    color: Label.primary,
  },
  syncButton: {
    backgroundColor: Colors.primary,
    paddingHorizontal: Spacing.lg,
    minHeight: 34,
    borderRadius: Radius.full,
    minWidth: 90,
    alignItems: 'center',
    justifyContent: 'center',
  },
  syncButtonDisabled: {
    opacity: 0.6,
  },
  syncButtonText: {
    ...Type.c1Emphasized,
    color: Colors.white,
  },
  pendingSubtext: {
    ...Type.c1,
    color: Label.secondary,
    marginBottom: Spacing.md,
  },
  pendingItem: {
    backgroundColor: 'rgba(255, 255, 255, 0.6)',
    padding: 10,
    borderRadius: Radius.sm,
    marginBottom: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  pendingItemContent: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  pendingAgencyDot: {
    width: 8,
    height: 8,
    borderRadius: Radius.full,
    marginRight: 6,
  },
  pendingItemAgency: {
    ...Type.c1Emphasized,
    color: Label.primary,
    marginRight: Spacing.sm,
    minWidth: 50,
  },
  pendingItemDesc: {
    flex: 1,
    ...Type.c1,
    color: Label.secondary,
  },
  pendingRetryBadgeWrap: {
    marginLeft: Spacing.xs,
    flexShrink: 0,
  },
  pendingV2Content: {
    flex: 1,
    gap: 3,
  },
  pendingV2TopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  pendingV2Title: {
    flex: 1,
    ...Type.c1Emphasized,
    color: Label.primary,
  },
  pendingV2Subtitle: {
    ...Type.c2,
    color: Label.secondary,
  },
  pendingDeleteBtn: {
    padding: 6,
    marginLeft: Spacing.sm,
  },
  pendingMore: {
    ...Type.c1,
    color: Label.secondary,
    fontStyle: 'italic',
    textAlign: 'center',
    marginTop: Spacing.xs,
  },
});
