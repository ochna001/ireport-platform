import React from 'react';
import {
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { Design, DesignRadius } from '@/constants/designTokens';
import { useResidentDesignScale } from '@/hooks/useResidentDesignScale';

export interface MiniCardProps {
  children: React.ReactNode;
  accentRule?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function MiniCard({
  children,
  accentRule,
  onPress,
  accessibilityLabel,
  accessibilityHint,
  style,
  testID,
}: MiniCardProps) {
  const { value } = useResidentDesignScale();
  const cardStyle: StyleProp<ViewStyle> = [
    styles.card,
    {
      borderRadius: value(DesignRadius.md),
      paddingVertical: value(10),
      paddingHorizontal: value(12),
      marginBottom: value(10),
    },
    accentRule && styles.accentRule,
    style,
  ];

  if (!onPress) {
    return <View testID={testID} style={cardStyle}>{children}</View>;
  }

  return (
    <Pressable
      testID={testID}
      style={({ pressed }) => [cardStyle, pressed && styles.pressed]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: Design.card,
    borderWidth: 1,
    borderColor: Design.line,
  },
  accentRule: {
    borderLeftWidth: 4,
    borderLeftColor: Design.accent,
  },
  pressed: {
    opacity: 0.84,
  },
});
