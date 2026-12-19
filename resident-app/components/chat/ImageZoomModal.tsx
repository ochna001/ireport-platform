import { useEffect, useRef } from 'react';
import { Modal, Pressable, StyleSheet, Dimensions, StatusBar } from 'react-native';
import Animated, { useSharedValue, useAnimatedStyle, withTiming } from 'react-native-reanimated';

const { width: SCREEN_W } = Dimensions.get('window');

interface ImageZoomModalProps {
  uri: string | null;
  visible: boolean;
  onClose: () => void;
}

export default function ImageZoomModal({ uri, visible, onClose }: ImageZoomModalProps) {
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);

  const touchState = useRef({
    initialDist: 0,
    initialScale: 1,
    initialX: 0,
    initialY: 0,
    mode: 'idle' as 'idle' | 'pinch' | 'pan',
  });

  useEffect(() => {
    scale.value = 1;
    savedScale.value = 1;
    touchState.current = {
      initialDist: 0,
      initialScale: 1,
      initialX: 0,
      initialY: 0,
      mode: 'idle',
    };
  }, [uri, visible, scale, savedScale]);

  const onTouchStart = (e: any) => {
    const touches = e.nativeEvent.touches;
    if (touches.length === 2) {
      const dx = touches[0].pageX - touches[1].pageX;
      const dy = touches[0].pageY - touches[1].pageY;
      touchState.current = {
        initialDist: Math.sqrt(dx * dx + dy * dy),
        initialScale: savedScale.value,
        initialX: 0,
        initialY: 0,
        mode: 'pinch',
      };
    }
  };

  const onTouchMove = (e: any) => {
    const touches = e.nativeEvent.touches;
    if (touches.length === 2 && touchState.current.mode === 'pinch') {
      const dx = touches[0].pageX - touches[1].pageX;
      const dy = touches[0].pageY - touches[1].pageY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const ratio = touchState.current.initialDist > 0 ? dist / touchState.current.initialDist : 1;
      const newScale = Math.max(1, Math.min(ratio * touchState.current.initialScale, 5));
      scale.value = newScale;
    }
  };

  const onTouchEnd = () => {
    savedScale.value = Math.max(1, Math.min(scale.value, 5));
    scale.value = withTiming(savedScale.value, { duration: 200 });
    touchState.current.mode = 'idle';
  };

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <StatusBar barStyle="light-content" />
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Animated.View
          style={[styles.imageWrapper, animatedStyle]}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
        >
          {uri ? (
            <Animated.Image
              source={{ uri }}
              style={styles.image}
              resizeMode="contain"
            />
          ) : null}
        </Animated.View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.92)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  imageWrapper: {
    width: SCREEN_W,
    alignItems: 'center',
    justifyContent: 'center',
  },
  image: {
    width: SCREEN_W,
    height: SCREEN_W * 1.2,
  },
});
