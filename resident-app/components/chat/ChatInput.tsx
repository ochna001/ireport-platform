import * as ImagePicker from 'expo-image-picker';
import { launchLiveCamera } from '../../lib/liveCamera';
import { Camera as ExpoCamera } from 'expo-camera';
import { Camera, Send, Video as VideoIcon, X } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, Text, TextInput, View } from 'react-native';
import { MAX_VIDEO_SECONDS, videoAttachmentFromAsset, type VideoAttachment } from '../../lib/videoAttachment';

import { Design } from '../../constants/designTokens';
import { useResidentDesignScale } from '../../hooks/useResidentDesignScale';
import { compressImageForUpload } from '../../lib/imageCompression';
import type { PhotoProvenance } from '../../lib/photoProvenance';

export const MAX_CHAT_IMAGES = 4;

interface ChatInputProps {
  onSend: (text: string) => void;
  onImagesAdded: (uris: string[], provenance: readonly PhotoProvenance[]) => void;
  onImageRemoved: (index: number) => void;
  language?: 'en' | 'tl';
  disabled?: boolean; promptLocked?: boolean;
  pendingImages?: string[];
  placeholder?: string;
  onVideoSend?: (text: string, video: VideoAttachment) => Promise<boolean>;
  videoDisabled?: boolean;
  videoStatus?: string;
}

export default function ChatInput({
  onSend,
  onImagesAdded,
  onImageRemoved,
  language = 'en',
  disabled = false, promptLocked = false,
  pendingImages = [],
  placeholder: customPlaceholder,
  onVideoSend,
  videoDisabled = false,
  videoStatus,
}: ChatInputProps) {
  const [text, setText] = useState('');
  const [video, setVideo] = useState<VideoAttachment | null>(null);
  const [videoBusy, setVideoBusy] = useState(false);
  const videoSending = useRef(false);
  const [takingPhoto, setTakingPhoto] = useState(false);
  const captureInProgress = useRef(false);
  const { value, font, touch } = useResidentDesignScale();
  const remainingSlots = Math.max(0, MAX_CHAT_IMAGES - pendingImages.length);
  const atCapacity = remainingSlots === 0;
  const effectiveDisabled = disabled || promptLocked; const attachDisabled = effectiveDisabled || atCapacity || video !== null || videoBusy;
  const canSend = (text.trim().length > 0 || pendingImages.length > 0 || video !== null) && !effectiveDisabled && !videoBusy && !takingPhoto && !(video && videoDisabled);

  const handleSend = async () => { if (effectiveDisabled || takingPhoto) return;
    const trimmed = text.trim();
    if (video && onVideoSend) {
      if (videoSending.current || effectiveDisabled || videoDisabled) return;
      videoSending.current = true;
      setVideoBusy(true);
      try {
        if (await onVideoSend(trimmed, video)) {
          setVideo(null);
          setText('');
        }
      } catch {
        Alert.alert('Video could not be sent', 'Your video and message are still here. Retry, or remove the video and continue with text or photos.');
      } finally {
        videoSending.current = false;
        setVideoBusy(false);
      }
      return;
    }
    if (!trimmed && pendingImages.length === 0) return;
    onSend(trimmed);
    setText('');
  };

  const openVideo = async () => {
    if (effectiveDisabled || videoDisabled || videoBusy || pendingImages.length > 0 || captureInProgress.current) return;
    captureInProgress.current = true;
    setVideoBusy(true);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Camera permission needed', 'Allow camera access in Settings to record an incident video.');
        return;
      }
      const microphone = await ExpoCamera.requestMicrophonePermissionsAsync();
      if (!microphone.granted) {
        Alert.alert('Microphone permission needed', 'Allow microphone access in Settings to record video with sound.');
        return;
      }
      const result = await launchLiveCamera({
        mediaTypes: 'videos', videoMaxDuration: MAX_VIDEO_SECONDS,
        videoQuality: ImagePicker.UIImagePickerControllerQualityType.Medium,
      });
      if (!result.canceled && result.assets[0]) {
        setVideo(videoAttachmentFromAsset(result.assets[0], { photoSource: 'live_capture', capturedAt: new Date().toISOString() }));
      }
    } catch (error) {
      Alert.alert('Cannot attach video', error instanceof Error ? error.message : 'Try recording another clip.');
    } finally {
      captureInProgress.current = false;
      setVideoBusy(false);
    }
  };

  const openCamera = async () => {
    if (attachDisabled || captureInProgress.current) return;
    captureInProgress.current = true;
    setTakingPhoto(true);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Camera permission needed', 'Allow camera access in Settings to take a photo.');
        return;
      }
      const result = await launchLiveCamera({ mediaTypes: 'images', allowsEditing: false, quality: 0.8, exif: true });
      if (!result.canceled && result.assets[0]) {
        const capturedAt = new Date().toISOString();
        const compressed = await compressImageForUpload(result.assets[0].uri);
        onImagesAdded([compressed.uri], [{ photoSource: 'live_capture', capturedAt }]);
      }
    } catch {
      Alert.alert('Could not open the camera', 'Please try again. Your message and attachments are still here.');
    } finally {
      captureInProgress.current = false;
      setTakingPhoto(false);
    }
  };

  return (
    <View style={{ backgroundColor: Design.card, borderTopWidth: 1, borderTopColor: Design.line }}>
      {video && (
        <View style={{ flexDirection: 'row', alignItems: 'center', padding: value(12), gap: value(8) }}>
          <VideoIcon size={value(20)} color={Design.brand} />
          <Text style={{ flex: 1, color: Design.ink }}>
            {videoBusy && videoStatus ? videoStatus : `Video · ${(video.durationMs / 1000).toFixed(1)}s`}
          </Text>
          {videoBusy ? <ActivityIndicator color={Design.brand} /> : (
            <Pressable accessibilityRole="button" accessibilityLabel="Remove video" onPress={() => setVideo(null)} hitSlop={12}>
              <X size={value(20)} color={Design.ink} />
            </Pressable>
          )}
        </View>
      )}
      {pendingImages.length > 0 && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: value(8), paddingHorizontal: value(12), paddingTop: value(8) }}>
          {pendingImages.map((uri, index) => (
            <View key={`${uri}_${index}`} style={{ position: 'relative' }}>
              <Image source={{ uri }} style={{ width: value(44), height: value(44), borderRadius: value(8) }} />
              <Pressable
                style={{ position: 'absolute', top: -6, right: -6, width: 20, height: 20, borderRadius: 10, backgroundColor: 'rgba(0,0,0,.65)', alignItems: 'center', justifyContent: 'center' }}
                onPress={() => onImageRemoved(index)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`Remove photo ${index + 1}`}
              >
                <X size={12} color="#fff" />
              </Pressable>
            </View>
          ))}
          <Text style={{ fontSize: font(9.5), color: Design.muted }}>{pendingImages.length}/{MAX_CHAT_IMAGES}</Text>
        </View>
      )}

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: value(8), paddingTop: value(6), paddingHorizontal: value(12) }}>
        <ComposerIcon
          label="Take live photo"
          caption={language === 'tl' ? 'Kunan ng litrato' : 'Live camera'}
          disabled={attachDisabled || takingPhoto}
          onPress={openCamera}
          size={touch(34, 44)}
          visibleSize={value(34)}
          primary
        >
          {takingPhoto
            ? <ActivityIndicator size="small" color="#fff" />
            : <Camera size={value(16)} color="#fff" />}
        </ComposerIcon>
        {onVideoSend && (
          <ComposerIcon caption={language === 'tl' ? 'Kunan ng video' : 'Record video'} label="Record live video up to 10 seconds" disabled={effectiveDisabled || videoDisabled || videoBusy || pendingImages.length > 0 || takingPhoto} onPress={openVideo} size={touch(34, 44)} visibleSize={value(34)}>
            <VideoIcon size={value(16)} color={Design.brand} />
          </ComposerIcon>
        )}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: value(8), paddingVertical: value(8), paddingHorizontal: value(12) }}>
        <TextInput
          testID="chat-input-field"
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: touch(34, 44),
            maxHeight: 120,
            backgroundColor: Design.input,
            borderRadius: value(14),
            paddingVertical: value(9),
            paddingHorizontal: value(12),
            fontSize: font(11),
            lineHeight: font(15),
            color: Design.ink,
          }}
          value={text}
          onChangeText={setText}
          placeholder={effectiveDisabled ? 'Assistant is working…' : (customPlaceholder || 'Add a detail…')}
          accessibilityLabel="Report details or answer"
          placeholderTextColor={Design.placeholder}
          multiline
          maxLength={1000}
          editable={!effectiveDisabled && !videoBusy}
        />
        <Pressable
          testID="chat-send-button"
          style={({ pressed }) => ({
            width: touch(34, 44),
            height: touch(34, 44),
            borderRadius: 999,
            backgroundColor: canSend ? Design.accent : Design.line,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: pressed ? 0.82 : 1,
          })}
          onPress={handleSend}
          disabled={!canSend}
          accessibilityRole="button"
          accessibilityLabel="Send message"
          accessibilityState={{ disabled: !canSend }}
        >
          <Send size={value(16)} color={canSend ? '#fff' : Design.muted} />
        </Pressable>
      </View>
    </View>
  );
}

function ComposerIcon({
  children,
  label,
  disabled,
  onPress,
  size,
  visibleSize,
  caption,
  primary = false,
}: {
  children: React.ReactNode;
  label: string;
  disabled: boolean;
  onPress: () => void;
  size: number;
  visibleSize: number;
  caption: string;
  primary?: boolean;
}) {
  return (
    <Pressable
      style={({ pressed }) => ({
        minWidth: size,
        minHeight: size,
        flexDirection: 'row',
        gap: 5,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: primary ? Design.accent : 'transparent',
        paddingHorizontal: primary ? 8 : 0,
        borderRadius: 999,
        opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
      })}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <View style={{ width: visibleSize, height: visibleSize, borderRadius: 999, borderWidth: primary ? 0 : 1, borderColor: Design.line, alignItems: 'center', justifyContent: 'center' }}>
        {children}
      </View>
      <Text style={{ color: primary ? '#fff' : Design.brand, fontSize: 13, fontWeight: primary ? '700' : '400', flexShrink: 0, paddingRight: 4, includeFontPadding: true }}>{caption}{'\u00a0'}</Text>
    </Pressable>
  );
}
