/**
 * Real component test (React Native Testing Library + jest-expo) for the
 * chatbot's ChatInput. Proves the RNTL harness works on this stack and
 * verifies core send behavior: trims text, clears after send, and the send
 * button is disabled when there's nothing to send.
 *
 * Uses queries returned by render() rather than the `screen` singleton
 * (avoids a dual-instance quirk under this jest-expo setup).
 */
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';
import ChatInput from '../../../components/chat/ChatInput';
import { launchLiveCamera } from '../../../lib/liveCamera';

jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
  launchCameraAsync: jest.fn(),
}));
jest.mock('../../../lib/imageCompression', () => ({
  compressImageForUpload: async (uri: string) => ({ uri }),
}));

describe('ChatInput', () => {
  it('captures a live photo and has no gallery entry', async () => {
    const picker = jest.mocked(ImagePicker.launchCameraAsync);
    picker.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///live.jpg', width: 100, height: 100 }] });
    const onImagesAdded = jest.fn();
    const view = render(<ChatInput onSend={jest.fn()} onImagesAdded={onImagesAdded} onImageRemoved={jest.fn()} />);
    expect(view.queryByRole('button', { name: /gallery/i })).toBeNull();
    fireEvent.press(view.getByRole('button', { name: 'Take live photo' }));
    await waitFor(() => expect(onImagesAdded).toHaveBeenCalledWith(['file:///live.jpg'], [
      { photoSource: 'live_capture', capturedAt: expect.any(String) },
    ]));
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: 'images' }));
  });

  it('blocks the web camera API because it can open a file picker', () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'web');
    const picker = jest.mocked(ImagePicker.launchCameraAsync);
    picker.mockClear();
    try {
      expect(() => launchLiveCamera({ mediaTypes: 'images' })).toThrow('Open the Resident mobile app');
      expect(picker).not.toHaveBeenCalled();
    } finally {
      platform.restore();
    }
  });

  it('sends trimmed text and clears the field', () => {
    const onSend = jest.fn();
    const { getByTestId } = render(
      <ChatInput onSend={onSend} onImagesAdded={jest.fn()} onImageRemoved={jest.fn()} />
    );

    const field = getByTestId('chat-input-field');
    fireEvent.changeText(field, '  may sunog dito  ');
    fireEvent.press(getByTestId('chat-send-button'));

    expect(onSend).toHaveBeenCalledWith('may sunog dito');
    expect(field.props.value).toBe('');
  });

  it('does not send when the field is empty and no image is attached', () => {
    const onSend = jest.fn();
    const { getByTestId } = render(
      <ChatInput onSend={onSend} onImagesAdded={jest.fn()} onImageRemoved={jest.fn()} />
    );
    fireEvent.press(getByTestId('chat-send-button'));
    expect(onSend).not.toHaveBeenCalled();
  });

  it('uses the supplied composer prompt while interactive', () => {
    const { getByTestId } = render(
      <ChatInput onSend={jest.fn()} onImagesAdded={jest.fn()} onImageRemoved={jest.fn()} placeholder="Add detail or answer the question…" />
    );
    expect(getByTestId('chat-input-field').props.placeholder).toBe('Add detail or answer the question…');
    expect(getByTestId('chat-input-field').props.editable).toBe(true);
  });

  it('disables input while the assistant is typing (disabled prop)', () => {
    const { getByTestId } = render(
      <ChatInput onSend={jest.fn()} onImagesAdded={jest.fn()} onImageRemoved={jest.fn()} disabled />
    );
    expect(getByTestId('chat-input-field').props.editable).toBe(false);
  });
});
