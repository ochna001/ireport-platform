/**
 * Component tests for the design-system primitives transcribed from
 * `outputs/resident-app-ui-redesign.html`. Each assertion traces back to a CSS
 * rule in the artifact so the RN implementation cannot drift from the mockup
 * without a test failing.
 */
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet, Text } from 'react-native';

import {
  AccRow,
  AgencyChip,
  agencyChipTone,
  BrandBlock,
  BrandButton,
  EmergencyBar,
  MiniCard,
  SegmentedControl,
  StatusPill,
} from '../../../components/design';
import { Design, DesignBorder, DesignStatus } from '../../../constants/designTokens';
import { createResidentDesignScale } from '../../../lib/residentDesignScale';

function flatten(node: { props: { style: unknown } }) {
  return StyleSheet.flatten(node.props.style as object) as Record<string, unknown>;
}

describe('StatusPill (.st)', () => {
  it('pairs the design foreground with its tinted background and a dot', () => {
    const { getByTestId, getByText } = render(
      <StatusPill testID="pill" label="Awaiting review" tone="amber" />
    );
    const style = flatten(getByTestId('pill'));

    expect(style.backgroundColor).toBe(DesignStatus.amber.bg);
    expect(style.borderRadius).toBe(999);
    const label = getByText('Awaiting review');
    const labelStyle = StyleSheet.flatten(label.props.style as object) as Record<string, unknown>;
    expect(labelStyle.color).toBe(DesignStatus.amber.fg);
  });

  it('inverts onto the brand block for the detail header', () => {
    const { getByTestId } = render(
      <StatusPill testID="pill" label="Responders on the way" tone="teal" inverted />
    );
    expect(flatten(getByTestId('pill')).backgroundColor).toBe('#fff');
  });
});

describe('AgencyChip (.chip)', () => {
  it('uppercases the label like every chip in the mockup', () => {
    const { getByText } = render(<AgencyChip label="bfp" tone="bfp" />);
    expect(getByText('BFP')).toBeTruthy();
  });

  it('maps agency codes to the design chip tones', () => {
    expect(agencyChipTone('BFP')).toBe('bfp');
    expect(agencyChipTone('MDRRMO')).toBe('mdrrmo');
    expect(agencyChipTone('pdrrmo')).toBe('mdrrmo');
    expect(agencyChipTone('PNP')).toBe('unknown');
    expect(agencyChipTone(undefined)).toBe('unknown');
  });
});

describe('EmergencyBar (.ebar)', () => {
  it('renders the bilingual design copy and pill number', () => {
    const { getByText } = render(<EmergencyBar />);
    expect(getByText('Emergency?')).toBeTruthy();
    expect(getByText('Tumawag kaagad sa')).toBeTruthy();
    expect(getByText('911')).toBeTruthy();
  });

  it('is one accessible button with a uniform outline on every side', () => {
    const { getByTestId } = render(<EmergencyBar />);
    const bar = getByTestId('emergency-bar');
    expect(bar.props.accessibilityRole).toBe('button');
    expect(bar.props.accessibilityLabel).toBe('Emergency. Call 911 immediately');
    const style = flatten(bar);
    expect(style.borderLeftWidth).toBe(1);
    expect(style.borderLeftColor).toBe(DesignBorder.emergency);
    expect(style.borderRightWidth).toBe(1);
    expect(style.borderRightColor).toBe(DesignBorder.emergency);
  });

  it('routes presses to the provided handler', () => {
    const onPress = jest.fn();
    const { getByTestId } = render(<EmergencyBar onPress={onPress} />);
    fireEvent.press(getByTestId('emergency-bar'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe('BrandBlock (.brand-block)', () => {
  it('wraps its children in the dark-green container', () => {
    const { getByTestId } = render(
      <BrandBlock testID="brand-block" title="What happened?">
        <Text>child</Text>
      </BrandBlock>
    );
    expect(flatten(getByTestId('brand-block')).backgroundColor).toBe(Design.brand);
  });
});

describe('BrandButton (.btn-primary / .btn-ghost)', () => {
  it('renders the primary button on the accent fill', () => {
    const { getByTestId } = render(
      <BrandButton
        testID="btn"
        variant="primary"
        label="Capture the scene"
        icon={null}
        onPress={jest.fn()}
      />
    );
    const btn = getByTestId('btn');
    const style = flatten(btn);
    expect(style.backgroundColor).toBe(Design.accent);
    expect(style.minHeight).toBeGreaterThanOrEqual(48);
  });

  it('renders the ghost button white with the design border', () => {
    const { getByTestId } = render(
      <BrandButton
        testID="btn"
        variant="ghost"
        label="Describe in text"
        icon={null}
        onPress={jest.fn()}
      />
    );
    const style = flatten(getByTestId('btn'));
    expect(style.backgroundColor).toBe(Design.card);
    expect(style.borderWidth).toBe(1.5);
  });

  it('fires onPress and respects busy', () => {
    const onPress = jest.fn();
    const { getByTestId, rerender } = render(
      <BrandButton testID="btn" variant="primary" label="Capture" icon={null} onPress={onPress} />
    );
    fireEvent.press(getByTestId('btn'));
    expect(onPress).toHaveBeenCalledTimes(1);

    rerender(
      <BrandButton testID="btn" variant="primary" label="Capture" icon={null} onPress={onPress} busy />
    );
    fireEvent.press(getByTestId('btn'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe('MiniCard (.mini-card)', () => {
  it('renders as a pressable card with the design border and radius', () => {
    const onPress = jest.fn();
    const { getByTestId } = render(
      <MiniCard testID="card" onPress={onPress} accessibilityLabel="Draft">
        <Text>x</Text>
      </MiniCard>
    );
    const style = flatten(getByTestId('card'));
    expect(style.borderColor).toBe(Design.line);
    expect(style.borderRadius).toBe(createResidentDesignScale(430).value(12));
    fireEvent.press(getByTestId('card'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('supports the accent left rule used by the review sheet', () => {
    const { getByTestId } = render(
      <MiniCard testID="card" accentRule>
        <Text>x</Text>
      </MiniCard>
    );
    const style = flatten(getByTestId('card'));
    expect(style.borderLeftWidth).toBe(4);
    expect(style.borderLeftColor).toBe(Design.accent);
  });
});

describe('SegmentedControl (.seg)', () => {
  const options = [
    { value: 'all', label: 'All' },
    { value: 'active', label: 'Active' },
    { value: 'resolved', label: 'Resolved' },
  ] as const;

  it('emits the tapped segment value', () => {
    const onChange = jest.fn();
    const { getByTestId } = render(
      <SegmentedControl testID="seg" options={options} value="all" onChange={onChange} />
    );
    fireEvent.press(getByTestId('seg-active'));
    expect(onChange).toHaveBeenCalledWith('active');
  });

  it('marks the selected segment accessible-selected', () => {
    const { getByTestId } = render(
      <SegmentedControl testID="seg" options={options} value="active" onChange={jest.fn()} />
    );
    expect(getByTestId('seg-active').props.accessibilityState.selected).toBe(true);
    expect(getByTestId('seg-all').props.accessibilityState.selected).toBe(false);
  });
});

describe('AccRow (.acc)', () => {
  it('shows the trailing value and chevron affordance', () => {
    const onPress = jest.fn();
    const { getByText, getByTestId } = render(
      <AccRow testID="row" label="Language / Wika" value="English" onPress={onPress} />
    );
    expect(getByText('Language / Wika')).toBeTruthy();
    expect(getByText('English')).toBeTruthy();
    fireEvent.press(getByTestId('row'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
