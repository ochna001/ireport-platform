import { Pressable, StyleSheet, View } from 'react-native';
import ActionLabel from '../ActionLabel';
import { Colors } from '../../constants/colors';
import { Design } from '../../constants/designTokens';
import { Fill, Label, Radius, Separator, Spacing, Status, Type } from '../../constants/theme';
import { useResidentDesignScale } from '../../hooks/useResidentDesignScale';

export interface QuickReply {
  id: string;
  label: string;
  variant?: 'primary' | 'outline' | 'danger';
  sendText?: string;
}

interface QuickRepliesProps {
  replies: QuickReply[];
  onSelect: (reply: QuickReply) => void;
  disabled?: boolean;
  inline?: boolean;
}

export default function QuickReplies({ replies, onSelect, disabled = false, inline = false }: QuickRepliesProps) {
  const { value, font } = useResidentDesignScale();
  if (!replies.length) return null;

  return (
    <View
      style={[
        styles.container,
        { gap: value(8), paddingHorizontal: inline ? 0 : value(14) },
        inline && styles.inlineContainer,
      ]}
      pointerEvents="auto"
    >
      {replies.map((reply) => {
    const variant = reply.variant || 'outline';
    const isPrimary = variant === 'primary';
    const isDanger = variant === 'danger';
    return (
      <Pressable
        key={reply.id}
        accessibilityRole="button"
        accessibilityLabel={reply.label}
        style={({ pressed }) => [
          styles.chip,
          {
            borderRadius: 999,
            paddingHorizontal: value(10),
            paddingVertical: value(6),
            minHeight: inline ? value(36) : 44,
          },
          isPrimary && styles.chipPrimary,
          isDanger && styles.chipDanger,
          disabled && styles.chipDisabled,
          pressed && !disabled && styles.chipPressed,
        ]}
        onPress={() => onSelect(reply)}
        disabled={disabled}
        android_ripple={{ color: Fill.f2 }}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      >
        <ActionLabel style={[
          styles.chipText,
          { fontSize: font(10), color: Design.brand },
          isPrimary && styles.chipTextPrimary,
          isDanger && styles.chipTextDanger,
        ]}>
          {reply.label}
        </ActionLabel>
      </Pressable>
    );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
    marginVertical: Spacing.xs,
    paddingHorizontal: Spacing.md,
    alignItems: 'stretch',
  },
  inlineContainer: {
    marginTop: 10,
    marginBottom: 0,
    alignSelf: 'stretch',
  },
  threeColumnContainer: {
    flexWrap: 'nowrap',
  },
  chip: {
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.white,
    borderWidth: 1,
    borderColor: Separator,
    borderRadius: Radius.full,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.sm,
    minHeight: 44,
    justifyContent: 'center',
  },
  equalChip: {
    flex: 1,
    paddingHorizontal: Spacing.sm,
  },
  chipPrimary: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  chipDanger: {
    borderColor: Status.danger,
  },
  chipDisabled: {
    opacity: 0.4,
  },
  chipPressed: {
    transform: [{ scale: 0.97 }],
  },
  chipText: {
    ...Type.b2Emphasized,
    color: Label.primary,
    textAlign: 'center',
  },
  chipTextPrimary: {
    color: Colors.white,
  },
  chipTextDanger: {
    color: Status.danger,
  },
});
