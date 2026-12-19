import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { Design, DesignBorder, DesignRadius } from '@/constants/designTokens';
import { useResidentDesignScale } from '@/hooks/useResidentDesignScale';

export function BrandBlock({
  title,
  children,
  testID,
}: {
  title: string;
  children: React.ReactNode;
  testID?: string;
}) {
  const { value, font } = useResidentDesignScale();

  return (
    <View
      testID={testID}
      style={{
        backgroundColor: Design.brand,
        borderRadius: value(DesignRadius.xl),
        padding: value(14),
        marginBottom: value(10),
      }}
    >
      <Text
        style={{
          color: '#fff',
          fontSize: font(14),
          lineHeight: font(19),
          fontWeight: '600',
          marginBottom: value(8),
        }}
        accessibilityRole="header"
      >
        {title}
      </Text>
      {children}
    </View>
  );
}

export interface BrandButtonProps {
  label: string;
  icon: React.ReactNode;
  onPress: () => void;
  variant: 'primary' | 'ghost';
  busy?: boolean;
  disabled?: boolean;
  accessibilityHint?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export function BrandButton({
  label,
  icon,
  onPress,
  variant,
  busy,
  disabled,
  accessibilityHint,
  testID,
  style,
}: BrandButtonProps) {
  const { value, font, touch } = useResidentDesignScale();
  const primary = variant === 'primary';

  return (
    <Pressable
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        {
          gap: value(primary ? 7 : 6),
          minHeight: touch(primary ? 39.5 : 36.5, primary ? 48 : 44),
          borderRadius: value(DesignRadius.md),
          paddingVertical: value(primary ? 13 : 11),
          marginTop: primary ? 0 : value(8),
          backgroundColor: primary ? Design.accent : Design.card,
          borderWidth: primary ? 0 : 1.5,
          borderColor: primary ? 'transparent' : DesignBorder.ghost,
        },
        disabled || busy ? styles.disabled : null,
        pressed && !disabled && !busy ? styles.pressed : null,
        style,
      ]}
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!(disabled || busy), busy: !!busy }}
    >
      {busy ? (
        <ActivityIndicator size="small" color={primary ? '#fff' : Design.brand} />
      ) : (
        icon
      )}
      <Text
        style={{
          color: primary ? '#fff' : Design.brand,
          fontSize: font(primary ? 13.5 : 12.5),
          lineHeight: font(primary ? 18 : 17),
          fontWeight: '600',
        }}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabled: {
    opacity: 0.6,
  },
  pressed: {
    opacity: 0.86,
    transform: [{ scale: 0.99 }],
  },
});
