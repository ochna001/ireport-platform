import { Phone } from 'lucide-react-native';
import React from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';

import { Design, DesignBorder, DesignRadius, DesignStatus } from '@/constants/designTokens';
import { useResidentDesignScale } from '@/hooks/useResidentDesignScale';

export interface EmergencyBarProps {
  title?: string;
  subtitle?: string;
  number?: string;
  onPress?: () => void;
  testID?: string;
}

export function EmergencyBar({
  title = 'Emergency?',
  subtitle = 'Tumawag kaagad sa',
  number = '911',
  onPress,
  testID = 'emergency-bar',
}: EmergencyBarProps) {
  const { value, font, touch } = useResidentDesignScale();
  const handlePress = onPress ?? (() => Linking.openURL(`tel:${number}`));

  return (
    <Pressable
      testID={testID}
      style={({ pressed }) => [
        styles.bar,
        {
          gap: value(8),
          minHeight: touch(42, 48),
          borderRadius: value(DesignRadius.sm),
          paddingVertical: value(8),
          paddingHorizontal: value(10),
          marginBottom: value(12),
        },
        pressed && styles.pressed,
      ]}
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel={`Emergency. Call ${number} immediately`}
      accessibilityHint="Places a phone call to emergency services"
    >
      <View style={styles.copy}>
        <Text
          style={{
            color: DesignStatus.red.fg,
            fontSize: font(12),
            lineHeight: font(15),
            fontWeight: '700',
          }}
        >
          {title}
        </Text>
        <Text
          style={{
            color: DesignBorder.emergencySub,
            fontSize: font(10),
            lineHeight: font(13),
          }}
        >
          {subtitle}
        </Text>
      </View>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: value(4),
          borderWidth: 1.5,
          borderColor: DesignStatus.red.fg,
          borderRadius: DesignRadius.full,
          paddingVertical: value(5),
          paddingHorizontal: value(11),
          backgroundColor: Design.card,
        }}
      >
        <Phone size={value(13)} color={DesignStatus.red.fg} strokeWidth={2.4} accessibilityElementsHidden />
        <Text
          style={{
            color: DesignStatus.red.fg,
            fontSize: font(11),
            lineHeight: font(14),
            fontWeight: '700',
          }}
        >
          {number}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Design.card,
    borderWidth: 1,
    borderColor: DesignBorder.emergency,
    borderTopWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderLeftWidth: 1,
    borderTopColor: DesignBorder.emergency,
    borderRightColor: DesignBorder.emergency,
    borderBottomColor: DesignBorder.emergency,
    borderLeftColor: DesignBorder.emergency,
  },
  copy: {
    flex: 1,
  },
  pressed: {
    opacity: 0.85,
  },
});
