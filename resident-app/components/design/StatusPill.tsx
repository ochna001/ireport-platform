import { Check } from 'lucide-react-native';
import React from 'react';
import { Text, View } from 'react-native';

import { DesignRadius, DesignStatus, type DesignStatusTone } from '@/constants/designTokens';
import { useResidentDesignScale } from '@/hooks/useResidentDesignScale';

export interface StatusPillProps {
  label: string;
  tone: DesignStatusTone;
  mark?: 'dot' | 'check';
  inverted?: boolean;
  prominent?: boolean;
  testID?: string;
}

export function StatusPill({
  label,
  tone,
  mark = 'dot',
  inverted,
  prominent,
  testID,
}: StatusPillProps) {
  const palette = DesignStatus[tone];
  const { value, font } = useResidentDesignScale();
  const labelSize = prominent ? 10.5 : 9.5;

  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'flex-start',
        gap: value(4),
        borderRadius: DesignRadius.full,
        paddingVertical: value(prominent ? 4 : 2.5),
        paddingHorizontal: value(prominent ? 11 : 9),
        backgroundColor: inverted ? '#fff' : palette.bg,
      }}
      accessibilityRole="text"
      accessibilityLabel={`Status: ${label}`}
    >
      {mark === 'dot' ? (
        <View
          style={{
            width: value(6),
            height: value(6),
            borderRadius: DesignRadius.full,
            backgroundColor: palette.fg,
          }}
        />
      ) : (
        <Check size={value(10)} color={palette.fg} strokeWidth={2.5} accessibilityElementsHidden />
      )}
      <Text
        style={{
          color: palette.fg,
          fontSize: font(labelSize),
          lineHeight: font(labelSize + 3.5),
          fontWeight: '700',
        }}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  );
}
