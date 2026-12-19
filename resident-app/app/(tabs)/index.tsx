import { useFocusEffect, useRouter } from 'expo-router';
import {
  ArrowRight,
  Camera,
  FileText,
  MessageCircle,
  WifiOff,
} from 'lucide-react-native';
import { useCallback, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import AppHeader from '../../components/AppHeader';
import { AgencyChip, EmergencyBar, MiniCard, StatusPill } from '../../components/design';
import { Design, DesignRadius, DesignStatus } from '../../constants/designTokens';
import { useAuth } from '../../contexts/AuthProvider';
import { useLanguage } from '../../contexts/LanguageProvider';
import { useReportDraft } from '../../contexts/ReportDraftProvider';
import { useCameraReportEntry } from '../../hooks/useCameraReportEntry';
import { useResidentDesignScale } from '../../hooks/useResidentDesignScale';
import { isDraftMeaningful, loadDraft, type ChatDraft } from '../../lib/chatDraft';
import { formatRelativeTime } from '../../lib/relativeTime';
import { summarizeResidentDraft } from '../../lib/residentDraftSummary';

interface ReportChoiceCardProps {
  action: string;
  accessibilityHint: string;
  icon: ReactNode;
  onPress: () => void;
  testID: string;
  title: string;
}

function ReportChoiceCard({
  action,
  accessibilityHint,
  icon,
  onPress,
  testID,
  title,
}: ReportChoiceCardProps) {
  const { value, font, touch } = useResidentDesignScale();

  return (
    <Pressable
      testID={testID}
      style={({ pressed }) => [
        styles.choiceCard,
        {
          minHeight: touch(92, 116),
          borderRadius: value(DesignRadius.xl),
          padding: value(10),
          alignItems: 'center',
        },
        pressed && styles.pressed,
      ]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={accessibilityHint}
    >
      <View
        style={{
          width: value(32),
          height: value(32),
          borderRadius: DesignRadius.full,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: DesignStatus.teal.bg,
        }}
      >
        {icon}
      </View>
      <Text
        style={{
          color: Design.ink,
          fontSize: font(12),
          lineHeight: font(15),
          fontWeight: '700',
          marginTop: value(8),
          textAlign: 'center',
        }}
        numberOfLines={2}
      >
        {title}
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 'auto', gap: value(3) }}>
        <Text
          style={{
            color: Design.accent,
            fontSize: font(10.5),
            lineHeight: font(14),
            fontWeight: '600',
          }}
        >
          {action}
        </Text>
        <ArrowRight size={value(12)} color={Design.accent} strokeWidth={2.2} accessibilityElementsHidden />
      </View>
    </Pressable>
  );
}

interface CaptureHeroProps {
  capturing: boolean;
  onPress: () => void;
}

function CaptureHero({ capturing, onPress }: CaptureHeroProps) {
  const { value, font, touch } = useResidentDesignScale();
  const { t } = useLanguage();

  return (
    <View
      testID="home-brand-block"
      style={{
        position: 'relative',
        overflow: 'hidden',
        backgroundColor: Design.brand,
        borderRadius: value(18),
        padding: value(14),
        marginBottom: value(14),
        shadowColor: Design.brand,
        shadowOffset: { width: 0, height: value(4) },
        shadowOpacity: 0.16,
        shadowRadius: value(8),
        elevation: 4,
      }}
    >
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          width: value(76),
          height: value(76),
          borderRadius: DesignRadius.full,
          right: value(-10),
          top: value(-10),
          backgroundColor: Design.accent,
          opacity: 0.55,
        }}
      >
        <View
          style={{
            position: 'absolute',
            width: value(50),
            height: value(50),
            borderRadius: DesignRadius.full,
            left: value(13),
            top: value(13),
            borderWidth: 1,
            borderColor: Design.card,
            opacity: 0.5,
          }}
        />
      </View>
      <Text
        style={{
          color: Design.card,
          opacity: 0.78,
          fontSize: font(10),
          lineHeight: font(13),
          fontWeight: '700',
          letterSpacing: 1.2,
        }}
      >
        {t('home.quickReport')}
      </Text>
      <Text
        style={{
          color: Design.card,
          fontSize: font(18),
          lineHeight: font(22),
          fontWeight: '700',
          letterSpacing: -0.35,
          marginTop: value(9),
        }}
      >
        {t('home.heroTitle')}
      </Text>
      <Text
        style={{
          color: Design.card,
          opacity: 0.82,
          fontSize: font(11.5),
          lineHeight: font(15),
          marginTop: value(8),
        }}
      >
        {t('home.heroSubtitle')}
      </Text>
      <Pressable
        testID="home-capture-hero"
        style={({ pressed }) => [
          styles.captureButton,
          {
            minHeight: touch(45, 48),
            borderRadius: value(12),
            gap: value(7),
            marginTop: value(14),
            paddingHorizontal: value(12),
          },
          pressed && styles.pressed,
          capturing && styles.disabled,
        ]}
        onPress={onPress}
        disabled={capturing}
        accessibilityRole="button"
        accessibilityLabel={t('home.captureScene')}
        accessibilityHint={t('home.captureHint')}
        accessibilityState={{ disabled: capturing, busy: capturing }}
      >
        {capturing ? (
          <ActivityIndicator color={Design.card} size="small" />
        ) : (
          <Camera size={value(18)} color={Design.card} strokeWidth={2.2} accessibilityElementsHidden />
        )}
        <Text
          style={{
            color: Design.card,
            flex: 1,
            fontSize: font(15),
            lineHeight: font(19),
            fontWeight: '700',
          }}
          numberOfLines={1}
        >
          {t('home.captureScene')}
        </Text>
        {!capturing && (
          <ArrowRight size={value(18)} color={Design.card} strokeWidth={2.2} accessibilityElementsHidden />
        )}
      </Pressable>
    </View>
  );
}

export default function HomeScreen() {
  const router = useRouter();
  const { isOffline, loading: authLoading, session, isAnonymous, isGuestMode } = useAuth();
  const { t } = useLanguage();
  const { draft } = useReportDraft();
  const { startCameraReport, capturing } = useCameraReportEntry();
  const { value, font } = useResidentDesignScale();

  const [guidedDraft, setGuidedDraft] = useState<ChatDraft | null>(null);
  const [guidedDraftReady, setGuidedDraftReady] = useState(false);
  const isGuest = !session || Boolean(session.user.is_anonymous) || (!session && (isAnonymous || isGuestMode));
  const guidedDraftScope = isGuest ? 'guest' : `user_${session?.user?.id}`;

  useFocusEffect(
    useCallback(() => {
      if (authLoading) return;
      let cancelled = false;
      loadDraft(guidedDraftScope)
        .then((loaded) => {
          if (!cancelled) setGuidedDraft(loaded);
        })
        .finally(() => {
          if (!cancelled) setGuidedDraftReady(true);
        });
      return () => {
        cancelled = true;
      };
    }, [authLoading, guidedDraftScope]),
  );

  const draftSummary = summarizeResidentDraft(
    draft,
    guidedDraft,
    guidedDraftReady && Boolean(guidedDraft && isDraftMeaningful(guidedDraft)),
  );
  const draftTitle = draftSummary.title;
  const draftEdited = formatRelativeTime(draftSummary.updatedAt);

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar barStyle="dark-content" />
      <AppHeader title="iReport" showNotifications size="display" backgroundColor={Design.bg} />

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: value(14),
          paddingBottom: value(18),
          flexGrow: 1,
        }}
        showsVerticalScrollIndicator={false}
      >
        <CaptureHero capturing={capturing} onPress={startCameraReport} />

        <EmergencyBar
          title={t('home.emergencyHelp')}
          subtitle={t('home.emergencySubtitle')}
          number="911"
        />

        <Text
          style={{
            color: Design.ink,
            fontSize: font(16),
            lineHeight: font(21),
            fontWeight: '700',
            marginTop: value(9),
          }}
        >
          {t('home.otherWay')}
        </Text>
        <Text
          style={{
            color: Design.muted,
            fontSize: font(11),
            lineHeight: font(15),
            marginTop: value(4),
            marginBottom: value(10),
          }}
        >
          {t('home.otherWayDescription')}
        </Text>
        <View>
          <ReportChoiceCard
            testID="home-chat-path"
            title={t('home.chatAssistant')}
            action={t('home.stepByStep')}
            icon={<MessageCircle size={value(18)} color={Design.accent} strokeWidth={2.2} accessibilityElementsHidden />}
            onPress={() => router.push('/(tabs)/chat-report')}
            accessibilityHint={t('home.chatHint')}
          />
        </View>

        {draftSummary.hasDraft && (
          <MiniCard
            testID="home-draft-card"
            onPress={() => router.push('/(tabs)/chat-report')}
            accessibilityLabel={`Unfinished report: ${draftTitle}`}
            accessibilityHint="Reopens your unfinished report"
            style={{ marginTop: value(10) }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: value(8) }}>
              <AgencyChip label={t('home.draft')} tone="unknown" />
              <StatusPill label={t('home.savedOnDevice')} tone="queued" />
            </View>
            <Text
              style={{
                fontSize: font(11.5),
                lineHeight: font(16),
                fontWeight: '600',
                color: Design.ink,
                marginTop: value(7),
                marginBottom: value(2),
              }}
              numberOfLines={1}
            >
              {draftTitle}
            </Text>
            <Text style={{ fontSize: font(10), lineHeight: font(14), color: Design.muted }}>
              {draftEdited ? `Edited ${draftEdited.toLowerCase()} · ` : ''}{t('home.willSendOnline')}
            </Text>
          </MiniCard>
        )}

        {isOffline && !draftSummary.hasDraft ? (
          <MiniCard testID="home-offline-state" style={{ marginTop: value(10) }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: value(7) }}>
              <WifiOff size={value(13)} color={DesignStatus.queued.fg} accessibilityElementsHidden />
              <Text
                style={{
                  flex: 1,
                  color: DesignStatus.queued.fg,
                  fontSize: font(10),
                  lineHeight: font(14),
                }}
              >
                {t('home.offlineNotice')}
              </Text>
            </View>
          </MiniCard>
        ) : null}

        <Pressable
          testID="home-track-reports"
          style={({ pressed }) => [
            styles.trackCard,
            {
              borderRadius: value(14),
              padding: value(10),
              marginTop: value(10),
            },
            pressed && styles.pressed,
          ]}
          onPress={() => router.push('/(tabs)/reports')}
          accessibilityRole="button"
          accessibilityLabel={t('home.trackReports')}
          accessibilityHint={t('home.trackReportsHint')}
        >
          <View
            style={{
              width: value(34),
              height: value(34),
              borderRadius: DesignRadius.full,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: Design.card,
            }}
          >
            <FileText size={value(18)} color={Design.accent} strokeWidth={2.1} accessibilityElementsHidden />
          </View>
          <View style={{ flex: 1, marginLeft: value(10) }}>
            <Text
              style={{
                color: Design.brand,
                fontSize: font(12.5),
                lineHeight: font(16),
                fontWeight: '700',
              }}
            >
              {t('home.trackReports')}
            </Text>
            <Text style={{ color: Design.muted, fontSize: font(10.5), lineHeight: font(14), marginTop: value(2) }}>
              {t('home.trackReportsDescription')}
            </Text>
          </View>
          <ArrowRight size={value(18)} color={Design.accent} strokeWidth={2.1} accessibilityElementsHidden />
        </Pressable>

      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Design.bg,
  },
  choiceCard: {
    flex: 1,
    backgroundColor: Design.card,
    borderWidth: 1,
    borderColor: Design.line,
    shadowColor: Design.brand,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 5,
    elevation: 2,
  },
  captureButton: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Design.accent,
  },
  trackCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: DesignStatus.teal.bg,
  },
  pressed: {
    opacity: 0.84,
    transform: [{ scale: 0.99 }],
  },
  disabled: {
    opacity: 0.68,
  },
});
