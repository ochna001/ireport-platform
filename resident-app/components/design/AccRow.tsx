import { ChevronRight } from 'lucide-react-native';
import React from 'react';
import { Pressable, Text, View } from 'react-native';

import { Design, DesignRadius } from '@/constants/designTokens';
import { useResidentDesignScale } from '@/hooks/useResidentDesignScale';

export interface AccRowProps {
  label: string;
  value?: string;
  onPress?: () => void;
  showChevron?: boolean;
  expanded?: boolean;
  children?: React.ReactNode;
  testID?: string;
}

export function AccRow({
  label,
  value,
  onPress,
  showChevron = true,
  expanded,
  children,
  testID,
}: AccRowProps) {
  const { value: scale, font, touch } = useResidentDesignScale();

  return (
    <View style={{ marginBottom: scale(8) }}>
      <Pressable
        testID={testID}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          minHeight: touch(36, 44),
          backgroundColor: Design.card,
          borderWidth: 1,
          borderColor: Design.line,
          borderRadius: scale(DesignRadius.sm),
          paddingVertical: scale(10),
          paddingHorizontal: scale(12),
          opacity: pressed && onPress ? 0.82 : 1,
        })}
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole={onPress ? 'button' : undefined}
        accessibilityLabel={onPress ? (value ? `${label}, ${value}` : label) : undefined}
        accessibilityState={expanded === undefined ? undefined : { expanded }}
      >
        <Text
          style={{
            flex: 1,
            fontSize: font(12),
            lineHeight: font(16),
            fontWeight: '600',
            color: Design.brand,
          }}
          numberOfLines={1}
        >
          {label}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: scale(3) }}>
          {!!value && (
            <Text
              style={{
                fontSize: font(10),
                lineHeight: font(14),
                fontWeight: '400',
                color: Design.muted,
              }}
              numberOfLines={1}
            >
              {value}
            </Text>
          )}
          {showChevron && (
            <ChevronRight
              size={scale(16)}
              color={Design.muted}
              style={expanded ? { transform: [{ rotate: '90deg' }] } : undefined}
              accessibilityElementsHidden
            />
          )}
        </View>
      </Pressable>
      {expanded && children ? <View>{children}</View> : null}
    </View>
  );
}
