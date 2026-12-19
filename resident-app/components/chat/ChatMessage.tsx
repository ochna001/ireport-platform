import * as Clipboard from 'expo-clipboard';
import { CircleCheck, CircleX, ClipboardCheck, Clock3, Copy, FileCheck2, ShieldAlert } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { Alert, Animated, Image, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Colors } from '../../constants/colors';
import { Label, Radius, Separator, Spacing, Status, Tint, Type } from '../../constants/theme';
import ImageZoomModal from './ImageZoomModal';
import GuestInfoCard, { GuestInfoValues } from './GuestInfoCard';
import QuickReplies, { type QuickReply } from './QuickReplies';

export interface ChatCardData {
  kind?: 'report_draft' | 'submission_receipt' | 'report_status' | 'clarification' | 'safety' | 'recoverable_error';
  agency: string;
  agencyKey: string;
  incidentType: string;
  severity: number | null;
  reporter?: string;
  isConfirmation?: boolean;
  referenceId?: string;
  incidentId?: string;
  status?: string;
  lastUpdated?: string;
  latestUpdate?: string;
  location?: string;
}

export interface ChatMessageData {
  id: string;
  role: 'user' | 'bot';
  text: string;
  imageUri?: string;
  /** Multiple attached images. When present, takes precedence over imageUri. */
  imageUris?: string[];
  videoUri?: string;
  timestamp?: number;
  responseTimeMs?: number;
  type?: 'text' | 'success' | 'error' | 'progress' | 'separator' | 'clarification';
  card?: ChatCardData;
  guestInfo?: Partial<GuestInfoValues>;
}

interface ChatMessageProps {
  message: ChatMessageData;
  onGuestInfoSubmit?: (values: GuestInfoValues) => void;
  onGuestInfoCancel?: () => void;
  guestInfoEnabled?: boolean;
  quickReplies?: QuickReply[];
  onQuickReply?: (reply: QuickReply) => void;
  quickRepliesDisabled?: boolean;
}

function formatTime(timestamp?: number): string {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function priorityLabel(severity: number | null): string {
  if (severity == null) return 'Unknown';
  const labels: Record<number, string> = { 1: 'Routine', 2: 'Low', 3: 'Moderate', 4: 'High', 5: 'Critical' };
  return labels[severity] || 'Moderate';
}

function getReferenceId(text: string): string | null {
  const match = text.match(/Reference ID:\s*([0-9a-f-]{36})/i);
  return match?.[1] || null;
}

async function copyText(text: string) {
  if (!text) return;
  await Clipboard.setStringAsync(text);
}

// Peach/coral agency colors fail contrast with white text (Quiet Utility
// principle beats the brand token here) — use dark text on light agencies.
function agencyBadgeTextColor(agencyKey: string): string {
  if (agencyKey === 'unknown') return Label.secondary;
  return agencyKey === 'mdrrmo' || agencyKey === 'pdrrmo' ? Label.primary : Colors.white;
}

export default function ChatMessage({
  message,
  onGuestInfoSubmit,
  onGuestInfoCancel,
  guestInfoEnabled = true,
  quickReplies = [],
  onQuickReply,
  quickRepliesDisabled = false,
}: ChatMessageProps) {
  const [showDetails, setShowDetails] = useState(false);
  const [zoomedImageUri, setZoomedImageUri] = useState<string | null>(null);
  const isUser = message.role === 'user';
  const attachmentOnlyVideo = isUser && Boolean(message.videoUri)
    && /^(?:\[video attached\]|video attached)$/i.test(message.text.trim());
  const time = formatTime(message.timestamp);
  // Keep response latency internal. The resident UI shows calm progress copy,
  // never implementation timing such as “replied in 18.3s”.
  const meta = time;
  const messageType = message.type || 'text';
  const agencyColor = message.card?.agencyKey === 'unknown'
    ? Colors.surfaceMuted
    : message.card
      ? Colors.agencies[message.card.agencyKey as keyof typeof Colors.agencies] || Colors.primary
      : Colors.primary;
  const referenceId = getReferenceId(message.text);
  const hasInlineQuickReplies = !isUser && quickReplies.length > 0 && Boolean(onQuickReply);

  if (message.guestInfo) {
    return (
      <GuestInfoCard
        initialValues={message.guestInfo}
        onSubmit={onGuestInfoSubmit || (() => undefined)}
        onCancel={onGuestInfoCancel || (() => undefined)}
        enabled={guestInfoEnabled}
      />
    );
  }

  if (message.type === 'separator') {
    return (
      <View
        style={styles.separator}
        accessibilityRole="header"
        accessibilityLabel={message.text || 'New report'}
      >
        <View style={styles.separatorLine} />
        <Text style={styles.separatorText}>{message.text || 'New report'}</Text>
        <View style={styles.separatorLine} />
      </View>
    );
  }

  if (message.card) {
    if (message.card.kind === 'report_draft') return null;
    const cardKind = message.card.kind || 'report_draft';
    const isStatus = cardKind === 'report_status';
    const isReceipt = cardKind === 'submission_receipt';
    const isSafety = cardKind === 'safety';
    const isErrorCard = cardKind === 'recoverable_error';
    const CardIcon = isSafety ? ShieldAlert : isReceipt ? FileCheck2 : isStatus ? Clock3 : ClipboardCheck;
    return (
      <View style={[styles.container, styles.botContainer]}>
        <AgentKAvatar variant={isErrorCard ? 'error' : isReceipt ? 'success' : 'normal'} />
        <View style={styles.cardOuter}>
          <Pressable
            accessibilityRole="summary"
            accessibilityLabel={`${message.card.incidentType}. ${message.card.status || message.text}`}
            style={({ pressed }) => [
              styles.card,
              { borderLeftColor: isSafety || isErrorCard ? Status.danger : agencyColor },
              isSafety && styles.safetyCard,
              isErrorCard && styles.errorCard,
              pressed && styles.pressed,
            ]}
            onPress={() => setShowDetails((visible) => !visible)}
          >
            <View style={styles.cardHeader}>
              <CardIcon size={18} color={isSafety || isErrorCard ? Status.danger : agencyColor} />
              <View style={[styles.agencyBadge, { backgroundColor: agencyColor }]}>
                <Text style={[styles.agencyBadgeText, { color: agencyBadgeTextColor(message.card.agencyKey) }]}>{message.card.agency}</Text>
              </View>
              {message.card.isConfirmation && <CircleCheck size={16} color={Status.positive} />}
            </View>
            <View style={styles.cardRow}>
              <Text style={styles.cardLabel}>Type</Text>
              <Text style={styles.cardValue}>{message.card.incidentType}</Text>
            </View>
            {message.card.referenceId ? (
              <Pressable
                style={styles.cardRow}
                accessibilityRole="button"
                accessibilityLabel="Copy full reference ID"
                onPress={() => copyText(message.card?.referenceId || '')}
              >
                <Text style={styles.cardLabel}>Reference</Text>
                <View style={styles.referenceValue}>
                  <Text style={styles.cardValue}>{message.card.referenceId}</Text>
                  <Copy size={14} color={Label.secondary} />
                </View>
              </Pressable>
            ) : null}
            {message.card.status ? (
              <View style={styles.cardRow}>
                <Text style={styles.cardLabel}>Status</Text>
                <Text style={styles.cardValue}>{message.card.status}</Text>
              </View>
            ) : cardKind === 'report_draft' ? (
              <View style={styles.cardRow}>
                <Text style={styles.cardLabel}>Priority</Text>
                <Text style={styles.cardValue}>{priorityLabel(message.card.severity)}</Text>
              </View>
            ) : null}
            {message.card.location ? (
              <View style={styles.cardRow}>
                <Text style={styles.cardLabel}>Location</Text>
                <Text style={styles.cardValue}>{message.card.location}</Text>
              </View>
            ) : null}
            {message.card.lastUpdated ? (
              <View style={styles.cardRow}>
                <Text style={styles.cardLabel}>Updated</Text>
                <Text style={styles.cardValue}>{message.card.lastUpdated}</Text>
              </View>
            ) : null}
            {message.card.reporter ? (
              <View style={styles.cardRow}>
                <Text style={styles.cardLabel}>Reporter</Text>
                <Text style={styles.cardValue}>{message.card.reporter}</Text>
              </View>
            ) : null}
            {message.card.latestUpdate ? <Text style={styles.latestUpdate}>{message.card.latestUpdate}</Text> : null}
            {isReceipt ? (
              <Text style={styles.cardBody}>We will notify you when an agency accepts the report.</Text>
            ) : message.text ? (
              <Text style={styles.cardBody}>{message.text}</Text>
            ) : null}
          </Pressable>
          {showDetails && meta ? <Text style={[styles.meta, styles.botMeta]}>{meta}</Text> : null}
          {hasInlineQuickReplies ? (
            <QuickReplies
              replies={quickReplies}
              onSelect={onQuickReply!}
              disabled={quickRepliesDisabled}
              inline
            />
          ) : null}
        </View>
      </View>
    );
  }

  const isError = messageType === 'error';
  const isSuccess = messageType === 'success';
  const isProgress = messageType === 'progress';

  const images = message.imageUris && message.imageUris.length > 0
    ? message.imageUris
    : message.imageUri
      ? [message.imageUri]
      : [];
  const hasImages = images.length > 0;
  const multiImage = images.length > 1;
  const splitUserMessage = isUser && hasImages && Boolean(message.text);

  const imageContent = hasImages ? (
    multiImage ? (
      <View style={styles.imageGrid}>
        {images.map((uri, idx) => (
          <Pressable
            key={`${uri}_${idx}`}
            onPress={() => setZoomedImageUri(uri)}
            accessibilityRole="button"
            accessibilityLabel={`Open attached photo ${idx + 1} of ${images.length}`}
          >
            <Image source={{ uri }} style={styles.gridImage} resizeMode="cover" />
          </Pressable>
        ))}
      </View>
    ) : (
      <Pressable
        onPress={() => setZoomedImageUri(images[0])}
        accessibilityRole="button"
        accessibilityLabel="Open attached photo"
      >
        <Image
          source={{ uri: images[0] }}
          style={[styles.image, (!message.text || splitUserMessage) && styles.imageOnly]}
          resizeMode="cover"
        />
      </Pressable>
    )
  ) : null;

  return (
    <View
      style={[styles.container, isUser ? styles.userContainer : styles.botContainer]}
      accessibilityLiveRegion={isProgress ? 'polite' : 'none'}
    >
      {!isUser && <AgentKAvatar variant={isError ? 'error' : isSuccess ? 'success' : 'normal'} />}
      <View style={styles.messageContent}>
        {message.videoUri && (
          <Pressable accessibilityRole="button" accessibilityLabel="View attached video" style={[styles.bubble, styles.userBubble]}
            onPress={() => void Linking.openURL(message.videoUri!).catch(() => Alert.alert('Cannot open video', 'Please check your connection and try again.'))}>
            <Text style={[styles.text, styles.userText, { paddingRight: 4, includeFontPadding: true }]}>▶ View attached video</Text>
          </Pressable>
        )}
        {splitUserMessage ? (
          <View style={styles.mixedMessageStack}>
            <View style={[styles.bubble, styles.userBubble, styles.imageBubble, multiImage && styles.multiImageBubble]}>
              {imageContent}
            </View>
            <Pressable
              style={({ pressed }) => [styles.bubble, styles.userBubble, styles.mixedTextBubble, pressed && styles.pressed]}
              onPress={() => setShowDetails((visible) => !visible)}
            >
              <Text selectable={Platform.OS === 'web'} style={[styles.text, styles.userText]}>{message.text}</Text>
            </Pressable>
            {referenceId ? (
              <Pressable style={styles.referenceBox} onPress={() => copyText(referenceId)}>
                <View style={styles.referenceTextGroup}>
                  <Text style={styles.referenceLabel}>Reference ID</Text>
                  <Text selectable={Platform.OS === 'web'} style={styles.referenceId}>{referenceId}</Text>
                </View>
                <Copy size={16} color={Label.secondary} />
              </Pressable>
            ) : null}
          </View>
        ) : hasInlineQuickReplies ? (
          <View
            style={[
              styles.bubble,
              styles.botBubble,
              isError && styles.errorBubble,
              isSuccess && styles.successBubble,
              isProgress && styles.progressBubble,
              hasImages && styles.imageBubble,
              multiImage && styles.multiImageBubble,
              styles.bubbleWithActions,
            ]}
          >
            <Pressable
              style={styles.actionMessageContent}
              onPress={() => setShowDetails((visible) => !visible)}
            >
              {imageContent}
              {message.text ? (
                <View style={hasImages ? styles.imageTextWrap : undefined}>
                  <Text
                    selectable={Platform.OS === 'web'}
                    style={[styles.text, styles.botText]}
                  >
                    {message.text}
                  </Text>
                </View>
              ) : null}
              {referenceId ? (
                <Pressable style={styles.referenceBox} onPress={() => copyText(referenceId)}>
                  <View style={styles.referenceTextGroup}>
                    <Text style={styles.referenceLabel}>Reference ID</Text>
                    <Text selectable={Platform.OS === 'web'} style={styles.referenceId}>{referenceId}</Text>
                  </View>
                  <Copy size={14} color={Label.secondary} />
                </Pressable>
              ) : null}
            </Pressable>
            <QuickReplies
              replies={quickReplies}
              onSelect={onQuickReply!}
              disabled={quickRepliesDisabled}
              inline
            />
          </View>
        ) : (
          <Pressable
            style={({ pressed }) => [
              styles.bubble,
              isUser ? styles.userBubble : styles.botBubble,
              isError && styles.errorBubble,
              isSuccess && styles.successBubble,
              isProgress && styles.progressBubble,
              hasImages && styles.imageBubble,
              multiImage && styles.multiImageBubble,
              pressed && styles.pressed,
              attachmentOnlyVideo && { display: 'none' },
            ]}
            onPress={() => setShowDetails((visible) => !visible)}
          >
            {imageContent}
            {message.text ? (
              <View style={hasImages ? styles.imageTextWrap : undefined}>
                <Text
                  selectable={Platform.OS === 'web'}
                  style={[styles.text, isUser ? styles.userText : styles.botText]}
                >
                  {message.text}
                </Text>
              </View>
            ) : null}
            {referenceId ? (
              <Pressable style={styles.referenceBox} onPress={() => copyText(referenceId)}>
                <View style={styles.referenceTextGroup}>
                  <Text style={styles.referenceLabel}>Reference ID</Text>
                  <Text selectable={Platform.OS === 'web'} style={styles.referenceId}>{referenceId}</Text>
                </View>
                <Copy size={14} color={Label.secondary} />
              </Pressable>
            ) : null}
          </Pressable>
        )}
        {showDetails && message.text ? (
          <Pressable style={[styles.copyButton, isUser ? styles.copyButtonUser : styles.copyButtonBot]} onPress={() => copyText(message.text)}>
            <Copy size={12} color={Label.tertiary} />
            <Text style={styles.copyText}>Copy</Text>
          </Pressable>
        ) : null}
        {showDetails && meta ? <Text style={[styles.meta, isUser ? styles.userMeta : styles.botMeta]}>{meta}</Text> : null}
      </View>
      <ImageZoomModal
        uri={zoomedImageUri}
        visible={!!zoomedImageUri}
        onClose={() => setZoomedImageUri(null)}
      />
    </View>
  );
}

function AgentKAvatar({ variant = 'normal' }: { variant?: 'normal' | 'success' | 'error' }) {
  const bgColor = variant === 'error' ? Tint.danger : variant === 'success' ? Tint.green : Tint.teal;
  const iconColor = variant === 'error' ? Status.danger : variant === 'success' ? Status.positive : Status.teal;
  return (
    <View
      testID="agent-k-avatar"
      style={[styles.avatar, { backgroundColor: bgColor, borderColor: iconColor }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {variant === 'normal' ? (
        <View style={styles.agentKMark}>
          <Text style={styles.agentKMarkText}>K</Text>
        </View>
      ) : variant === 'error' ? (
        <CircleX size={16} color={iconColor} />
      ) : variant === 'success' ? (
        <CircleCheck size={16} color={iconColor} />
      ) : null}
    </View>
  );
}

/**
 * Transient Agent K activity row. It is deliberately rendered outside the
 * message array so it cannot be persisted as transcript or draft history.
 */
export function AgentKTypingIndicator({ label = 'Reviewing your report…' }: { label?: string }) {
  const dotAnimations = useRef([
    new Animated.Value(0.35),
    new Animated.Value(0.35),
    new Animated.Value(0.35),
  ]).current;

  useEffect(() => {
    const sequence = Animated.loop(
      Animated.stagger(
        140,
        dotAnimations.map((opacity) => Animated.sequence([
          Animated.timing(opacity, { toValue: 1, duration: 260, useNativeDriver: true }),
          Animated.timing(opacity, { toValue: 0.35, duration: 260, useNativeDriver: true }),
        ])),
      ),
    );
    sequence.start();
    return () => sequence.stop();
  }, [dotAnimations]);

  return (
    <View
      testID="agent-k-typing-indicator"
      style={[styles.container, styles.botContainer]}
      accessibilityRole="text"
      accessibilityLabel={label}
      accessibilityLiveRegion="polite"
    >
      <AgentKAvatar />
      <View style={[styles.bubble, styles.botBubble, styles.typingBubble]}>
        <View style={styles.typingDots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {dotAnimations.map((opacity, index) => (
            <Animated.View
              key={index}
              testID={`agent-k-typing-dot-${index + 1}`}
              style={[styles.typingDot, { opacity }]}
            />
          ))}
        </View>
        <Text style={styles.typingLabel}>{label}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    marginVertical: Spacing.xs,
    paddingHorizontal: Spacing.md,
    gap: Spacing.sm,
  },
  messageContent: {
    maxWidth: '88%',
    flexShrink: 1,
  },
  userContainer: {
    justifyContent: 'flex-end',
  },
  botContainer: {
    justifyContent: 'flex-start',
  },
  avatar: {
    width: 28,
    height: 28,
    borderRadius: Radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
    borderWidth: 1,
  },
  agentKMark: {
    width: 20,
    height: 20,
    borderRadius: Radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.primary,
  },
  agentKMarkText: {
    color: Colors.white,
    fontSize: 13,
    lineHeight: 16,
    fontWeight: '800',
  },
  bubble: {
    alignSelf: 'flex-start',
    borderRadius: Radius.xl,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  bubbleWithActions: {
    paddingBottom: 8,
  },
  actionMessageContent: {
    alignSelf: 'stretch',
  },
  pressed: {
    opacity: 0.96,
  },
  userBubble: {
    backgroundColor: Colors.primary,
    borderBottomRightRadius: Radius.xxs,
    alignSelf: 'flex-end',
  },
  botBubble: {
    backgroundColor: Colors.white,
    borderBottomLeftRadius: Radius.xxs,
  },
  errorBubble: {
    backgroundColor: Tint.danger,
  },
  successBubble: {
    backgroundColor: Tint.green,
  },
  progressBubble: {
    backgroundColor: Tint.blue,
  },
  typingBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    minHeight: 40,
  },
  typingDots: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  typingDot: {
    width: 6,
    height: 6,
    borderRadius: Radius.full,
    backgroundColor: Colors.primary,
  },
  typingLabel: {
    ...Type.c1,
    color: Label.secondary,
  },
  separator: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
  },
  separatorLine: {
    flex: 1,
    height: 1,
    backgroundColor: Colors.border,
  },
  separatorText: {
    ...Type.c2Emphasized,
    color: Label.secondary,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.7,
  },
  text: {
    ...Type.b1,
  },
  userText: {
    color: Colors.white,
  },
  botText: {
    color: Label.primary,
  },
  imageBubble: {
    width: '100%',
    maxWidth: 292,
    borderRadius: Radius.xl,
    paddingHorizontal: 0,
    paddingVertical: 0,
    paddingBottom: 0,
    overflow: 'hidden',
  },
  multiImageBubble: {
    width: 252,
  },
  image: {
    width: '100%',
    aspectRatio: 4 / 3,
    borderTopLeftRadius: Radius.xl,
    borderTopRightRadius: Radius.xl,
    borderBottomLeftRadius: Radius.xxs,
    borderBottomRightRadius: Radius.xxs,
    marginBottom: 6,
  },
  imageOnly: {
    marginBottom: 0,
    borderBottomLeftRadius: Radius.xl,
    borderBottomRightRadius: Radius.xl,
  },
  imageGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
    width: 244,
    padding: Spacing.xs,
  },
  gridImage: {
    width: 118,
    height: 118,
    borderRadius: Radius.sm,
  },
  imageTextWrap: {
    paddingHorizontal: 14,
    paddingTop: 4,
    paddingBottom: 12,
  },
  mixedMessageStack: {
    alignItems: 'flex-end',
    gap: Spacing.xs,
  },
  mixedTextBubble: {
    maxWidth: 292,
  },
  copyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    marginTop: Spacing.xs,
  },
  copyButtonUser: {
    alignSelf: 'flex-end',
    marginRight: Spacing.xs,
  },
  copyButtonBot: {
    alignSelf: 'flex-start',
    marginLeft: Spacing.xs,
  },
  copyText: {
    ...Type.c1Emphasized,
    color: Label.tertiary,
  },
  referenceBox: {
    marginTop: 10,
    padding: 10,
    borderRadius: Radius.md,
    backgroundColor: Tint.green,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  referenceTextGroup: {
    flex: 1,
  },
  referenceLabel: {
    ...Type.c1Emphasized,
    color: Label.secondary,
    marginBottom: 2,
  },
  referenceId: {
    ...Type.c1,
    color: Label.primary,
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
  },
  meta: {
    ...Type.c1,
    marginTop: 2,
    color: Label.tertiary,
  },
  userMeta: {
    textAlign: 'right',
    marginRight: Spacing.xs,
  },
  botMeta: {
    textAlign: 'left',
    marginLeft: Spacing.xs,
  },
  cardOuter: {
    maxWidth: '88%',
  },
  card: {
    backgroundColor: Colors.white,
    borderRadius: Radius.lg,
    borderLeftWidth: 4,
    padding: Spacing.md,
    gap: 6,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    marginBottom: 2,
  },
  agencyBadge: {
    borderRadius: Radius.sm,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 3,
  },
  agencyBadgeText: {
    ...Type.c1Emphasized,
  },
  cardRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cardLabel: {
    ...Type.c1,
    color: Label.tertiary,
  },
  cardValue: {
    ...Type.b2Emphasized,
    color: Label.primary,
    flexShrink: 1,
    textAlign: 'right',
    marginLeft: Spacing.md,
  },
  referenceValue: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 1,
  },
  cardBody: {
    marginTop: 6,
    ...Type.b2,
    color: Label.primary,
  },
  latestUpdate: {
    marginTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: Separator,
    paddingTop: Spacing.sm,
    ...Type.b2,
    color: Label.primary,
  },
  safetyCard: {
    backgroundColor: Tint.orange,
  },
  errorCard: {
    backgroundColor: Tint.danger,
  },
});
