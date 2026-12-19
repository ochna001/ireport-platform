import { Camera } from 'lucide-react-native';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Design } from '../constants/designTokens';
import { useResidentDesignScale } from '../hooks/useResidentDesignScale';

interface CameraFabProps {
  onPress: () => void;
  busy?: boolean;
  hidden?: boolean;
}

export default function CameraFab({ onPress, busy = false, hidden = false }: CameraFabProps) {
  const insets = useSafeAreaInsets();
  const { value, font, touch } = useResidentDesignScale();
  const [focused, setFocused] = useState(false);

  if (hidden) return null;

  return (
    <Pressable
      testID="camera-fab"
      accessibilityRole="button"
      accessibilityLabel="Open camera to capture incident"
      accessibilityHint="Takes a photo and opens the report assistant"
      accessibilityState={{ disabled: busy, busy }}
      disabled={busy}
      onPress={onPress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [
        styles.fab,
        {
          right: value(16) + insets.right,
          bottom: value(76) + Math.max(insets.bottom - value(8), 0),
          minHeight: touch(48, 48),
          gap: value(7),
          paddingHorizontal: value(17),
          paddingVertical: value(13),
        },
        pressed && styles.pressed,
        focused && styles.focused,
        busy && styles.busy,
      ]}
    >
      {busy ? (
        <ActivityIndicator color="#fff" size="small" />
      ) : (
        <Camera size={value(16)} color="#fff" strokeWidth={2.2} accessibilityElementsHidden />
      )}
      <Text
        style={{
          color: '#fff',
          fontSize: font(12.5),
          lineHeight: font(17),
          fontWeight: '700',
        }}
        numberOfLines={1}
      >
        Capture
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Design.accent,
    borderRadius: 999,
    shadowColor: Design.accent,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.32,
    shadowRadius: 16,
    elevation: 8,
    zIndex: 20,
  },
  pressed: {
    opacity: 0.88,
    transform: [{ scale: 0.96 }],
  },
  focused: {
    borderWidth: 3,
    borderColor: '#fff',
  },
  busy: {
    opacity: 0.7,
  },
});
