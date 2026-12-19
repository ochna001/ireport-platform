import { Platform, StyleSheet, Text, type TextProps } from 'react-native';

/** Leave a little measured space after Android action labels so the last
 * glyph/word isn't clipped by intrinsic-width buttons with Samsung fonts.
 * Keep the real label for accessibility and let larger text wrap normally. */
export default function ActionLabel({ children, style, accessibilityLabel, ...props }: Omit<TextProps, 'children'> & { children: string }) {
  return <Text
    {...props}
    accessibilityLabel={accessibilityLabel ?? children}
    textBreakStrategy="simple"
    android_hyphenationFrequency="none"
    style={[styles.label, Platform.OS === 'android' && styles.android, style]}
  >{Platform.OS === 'android' ? `${children}\u00a0` : children}</Text>;
}

const styles = StyleSheet.create({
  label: { flexShrink: 1 },
  android: { includeFontPadding: true, paddingEnd: 4 },
});
