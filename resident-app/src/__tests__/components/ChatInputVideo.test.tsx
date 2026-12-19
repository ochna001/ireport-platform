import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import { Alert } from 'react-native';
import ChatInput from '../../../components/chat/ChatInput';

jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
  launchCameraAsync: jest.fn(),
  UIImagePickerControllerQualityType: { Medium: 1 },
}));
jest.mock('expo-camera', () => ({ Camera: { requestMicrophonePermissionsAsync: jest.fn().mockResolvedValue({ granted: true }) } }));

const asset = { uri: 'file:///clip.mp4', duration: 5000, fileSize: 1000, mimeType: 'video/mp4' };

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  (ImagePicker.launchCameraAsync as jest.Mock).mockResolvedValue({ canceled: false, assets: [asset] });
});
afterEach(() => jest.restoreAllMocks());

async function attachVideo(screen: ReturnType<typeof render>) {
  await act(async () => fireEvent.press(screen.getByLabelText('Record live video up to 10 seconds')));
  await waitFor(() => expect(ImagePicker.launchCameraAsync).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: 'videos', videoMaxDuration: 10 })));
}

it('retains the clip and text on failure, then allows text-only sending after removal', async () => {
  const onSend = jest.fn();
  const onVideoSend = jest.fn().mockResolvedValue(false);
  const screen = render(<ChatInput onSend={onSend} onVideoSend={onVideoSend} onImagesAdded={jest.fn()} onImageRemoved={jest.fn()} />);
  fireEvent.changeText(screen.getByTestId('chat-input-field'), 'A tree fell');
  await attachVideo(screen);
  await act(async () => fireEvent.press(screen.getByTestId('chat-send-button')));
  expect(screen.getByTestId('chat-input-field').props.value).toBe('A tree fell');
  expect(screen.getByLabelText('Remove video')).toBeTruthy();
  expect(onVideoSend.mock.calls[0][1].photoProvenance).toEqual({
    photoSource: 'live_capture', capturedAt: expect.any(String),
  });
  expect(onSend).not.toHaveBeenCalled();
  fireEvent.press(screen.getByLabelText('Remove video'));
  fireEvent.press(screen.getByTestId('chat-send-button'));
  expect(onSend).toHaveBeenCalledWith('A tree fell');
});

it('clears the clip only after the coordinator accepts it', async () => {
  const screen = render(<ChatInput onSend={jest.fn()} onVideoSend={jest.fn().mockResolvedValue(true)} onImagesAdded={jest.fn()} onImageRemoved={jest.fn()} />);
  await attachVideo(screen);
  await act(async () => fireEvent.press(screen.getByTestId('chat-send-button')));
  expect(screen.queryByLabelText('Remove video')).toBeNull();
});

it('recovers from a thrown upload error without losing the clip', async () => {
  const screen = render(<ChatInput onSend={jest.fn()} onVideoSend={jest.fn().mockRejectedValue(new Error('offline'))} onImagesAdded={jest.fn()} onImageRemoved={jest.fn()} />);
  await attachVideo(screen);
  await act(async () => fireEvent.press(screen.getByTestId('chat-send-button')));
  expect(screen.getByLabelText('Remove video')).toBeTruthy();
  expect(screen.getByTestId('chat-input-field').props.editable).toBe(true);
});
