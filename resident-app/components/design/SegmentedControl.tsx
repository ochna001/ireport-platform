import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Design, DesignRadius } from '@/constants/designTokens';
import { useResidentDesignScale } from '@/hooks/useResidentDesignScale';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (next: T) => void;
  testID?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value: selectedValue,
  onChange,
  testID,
}: SegmentedControlProps<T>) {
  const { value, font, touch } = useResidentDesignScale();

  return (
    <View
      style={{
        flexDirection: 'row',
        backgroundColor: Design.control,
        borderRadius: value(DesignRadius.sm),
        padding: value(3),
        marginBottom: value(10),
      }}
      testID={testID}
      accessibilityRole="tablist"
    >
      {options.map((option) => {
        const active = option.value === selectedValue;
        return (
          <Pressable
            key={option.value}
            style={({ pressed }) => [
              styles.segment,
              {
                minHeight: touch(30, 44),
                borderRadius: value(8),
                paddingVertical: value(6),
              },
              active && styles.segmentOn,
              pressed && styles.pressed,
            ]}
            onPress={() => onChange(option.value)}
            accessibilityRole="tab"
            accessibilityLabel={option.label}
            accessibilityState={{ selected: active }}
            testID={`${testID ?? 'segment'}-${option.value}`}
          >
            <Text
              style={{
                fontSize: font(11),
                lineHeight: font(15),
                color: active ? Design.brand : Design.muted,
                fontWeight: active ? '600' : '400',
              }}
              numberOfLines={1}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  segment: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentOn: {
    backgroundColor: Design.card,
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  pressed: {
    opacity: 0.8,
  },
});
