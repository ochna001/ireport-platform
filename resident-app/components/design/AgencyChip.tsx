import React from 'react';
import { Text } from 'react-native';

import { DesignChip, DesignRadius, type DesignChipTone } from '@/constants/designTokens';
import { useResidentDesignScale } from '@/hooks/useResidentDesignScale';

export interface AgencyChipProps {
  label: string;
  tone?: DesignChipTone;
  testID?: string;
}

export function agencyChipTone(agency?: string | null): DesignChipTone {
  const code = (agency ?? '').trim().toUpperCase();
  if (code === 'BFP') return 'bfp';
  if (code === 'MDRRMO' || code === 'PDRRMO') return 'mdrrmo';
  return 'unknown';
}

export function AgencyChip({ label, tone = 'unknown', testID }: AgencyChipProps) {
  const palette = DesignChip[tone];
  const { value, font } = useResidentDesignScale();

  return (
    <Text
      testID={testID}
      style={{
        alignSelf: 'flex-start',
        overflow: 'hidden',
        borderRadius: DesignRadius.full,
        paddingVertical: value(2),
        paddingHorizontal: value(8),
        fontSize: font(9.5),
        lineHeight: font(13),
        fontWeight: '700',
        letterSpacing: font(0.3),
        backgroundColor: palette.bg,
        color: palette.fg,
      }}
      numberOfLines={1}
      accessibilityRole="text"
    >
      {label.toUpperCase()}
    </Text>
  );
}
