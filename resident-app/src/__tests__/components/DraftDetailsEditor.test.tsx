import { act, fireEvent, render } from '@testing-library/react-native';
import { Platform } from 'react-native';
import * as Location from 'expo-location';
import * as ImagePicker from 'expo-image-picker';
import DraftDetailsEditor from '../../../components/chat/DraftDetailsEditor';
import { reverseGeocodeWithOSM } from '../../../lib/geocoding';

let mockLanguage: 'en' | 'tl' = 'en';
jest.mock('../../../contexts/LanguageProvider', () => ({ useLanguage: () => ({ language: mockLanguage }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24, bottom: 24, left: 0, right: 0 }) }));
jest.mock('react-native-maps', () => ({ __esModule: true, default: require('react-native').View, Marker: require('react-native').View }));
jest.mock('expo-location', () => ({ geocodeAsync: jest.fn() }));
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
  launchCameraAsync: jest.fn(),
}));
jest.mock('../../../lib/geocoding', () => ({ reverseGeocodeWithOSM: jest.fn(), formatPhilippineAddress: (value: string) => value,
  isCoordinateAddress: (value: string) => /^-?\d+(?:\.\d+)?,\s*-?\d+(?:\.\d+)?$/.test(value) }));

const initial = { description: 'May sunog sa bahay', address: 'Daet market', latitude: 14.1122, longitude: 122.9553, occurredAtText: '', media: [] };
beforeEach(() => { mockLanguage = 'en'; jest.clearAllMocks(); });
afterEach(() => jest.restoreAllMocks());

it('follows the selected language without replacing resident-entered text', () => {
  const props = { initial, initialPinConfirmed: false, firstLocation: true, onCancel: jest.fn(), onSave: jest.fn() };
  const screen = render(<DraftDetailsEditor {...props} />);
  expect(screen.getByText('Where did it happen?')).toBeTruthy();
  mockLanguage = 'tl';
  screen.rerender(<DraftDetailsEditor {...props} />);
  expect(screen.getByText('Saan nangyari?')).toBeTruthy();
  fireEvent.press(screen.getByRole('button', { name: 'Dito nangyari' }));
  expect(screen.getByLabelText('Ano ang nangyari?').props.value).toBe('May sunog sa bahay');
  expect(screen.getByRole('button', { name: 'I-save ang draft' })).toBeTruthy();
});

it('reviews location first and saves only after the resident finishes the details step', async () => {
  const onSave = jest.fn().mockResolvedValue(undefined);
  const screen = render(<DraftDetailsEditor initial={initial} initialPinConfirmed={false} firstLocation onCancel={jest.fn()} onSave={onSave} />);
  fireEvent.press(screen.getByRole('button', { name: 'Use this location' }));
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole('button', { name: 'Earlier today' }));
  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Save draft' })));
  expect(onSave).toHaveBeenCalledWith({ ...initial, occurredAtText: 'Earlier today' });
});

it('adds a live photo with capture provenance from the draft editor', async () => {
  const localUri = 'file:///draft-live.jpg';
  jest.mocked(ImagePicker.launchCameraAsync).mockResolvedValue({
    canceled: false, assets: [{ uri: localUri, width: 100, height: 100 }],
  });
  const onSave = jest.fn().mockResolvedValue(undefined);
  const view = render(<DraftDetailsEditor initial={initial} initialPinConfirmed onCancel={jest.fn()} onSave={onSave} />);
  expect(view.queryByRole('button', { name: /gallery/i })).toBeNull();
  await act(async () => fireEvent.press(view.getByRole('button', { name: 'Take live photo' })));
  expect(ImagePicker.launchCameraAsync).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: ['images'] }));
  await act(async () => fireEvent.press(view.getByRole('button', { name: 'Save changes' })));
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
    media: [expect.objectContaining({
      localUri,
      photoProvenance: { photoSource: 'live_capture', capturedAt: expect.any(String) },
    })],
  }));
});

it('does not confirm an edited address using the old coordinates when searching fails', async () => {
  (Location.geocodeAsync as jest.Mock).mockResolvedValue([]);
  const screen = render(<DraftDetailsEditor initial={initial} initialPinConfirmed={false} firstLocation onCancel={jest.fn()} onSave={jest.fn()} />);
  fireEvent.changeText(screen.getByLabelText('Address or nearby landmark'), 'Another town');
  expect(screen.getByRole('button', { name: 'Use this location' })).toBeDisabled();
  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Find this place' })));
  expect(screen.getByRole('button', { name: 'Use this location' })).toBeDisabled();
  expect(screen.getByText(/We could not find that address/)).toBeTruthy();
});

it('changing the address and time stays a draft until Save changes is pressed', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const onSave = jest.fn().mockResolvedValue(undefined);
  const screen = render(<DraftDetailsEditor initial={initial} initialPinConfirmed onCancel={jest.fn()} onSave={onSave} />);
  fireEvent.press(screen.getByRole('button', { name: 'Change incident address' }));
  expect(screen.getByLabelText('Address or nearby landmark')).toBeTruthy();
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole('button', { name: 'Use this location' }));
  fireEvent.press(screen.getByRole('button', { name: 'Yesterday' }));
  expect(onSave).not.toHaveBeenCalled();
  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Save changes' })));
  // Android's extra label spacing must never enter resident facts.
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(onSave).toHaveBeenCalledWith({ ...initial, occurredAtText: 'Yesterday' });
});

it('Cancel closes the editor without saving or submitting its changes', () => {
  const onSave = jest.fn();
  const onCancel = jest.fn();
  const screen = render(<DraftDetailsEditor initial={initial} initialPinConfirmed onCancel={onCancel} onSave={onSave} />);
  fireEvent.changeText(screen.getByLabelText('What happened?'), 'Updated draft details');
  fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onSave).not.toHaveBeenCalled();
});

it('keeps a short description editable and only saves after it meets the database minimum', async () => {
  const onSave = jest.fn().mockResolvedValue(undefined);
  const screen = render(<DraftDetailsEditor initial={{ ...initial, description: 'may sunog' }} initialPinConfirmed onCancel={jest.fn()} onSave={onSave} />);
  expect(screen.getByText(/Describe what happened using 10/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
  expect(onSave).not.toHaveBeenCalled();
  expect(screen.getByLabelText('What happened?').props.value).toBe('may sunog');
  fireEvent.changeText(screen.getByLabelText('What happened?'), 'may sunog sa bahay');
  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Save changes' })));
  expect(onSave).toHaveBeenCalledWith({ ...initial, description: 'may sunog sa bahay' });
});

it('does not let whitespace satisfy the description minimum', () => {
  mockLanguage = 'tl';
  const screen = render(<DraftDetailsEditor initial={{ ...initial, description: '  may sunog  ' }} initialPinConfirmed onCancel={jest.fn()} onSave={jest.fn()} />);
  expect(screen.getByText(/Ikuwento ang nangyari gamit ang 10/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'I-save ang pagbabago' })).toBeDisabled();
});

it('scopes a search to Camarines Norte and replaces typed text with the resolved address', async () => {
  const onSave = jest.fn().mockResolvedValue(undefined);
  (Location.geocodeAsync as jest.Mock).mockResolvedValue([{ latitude: initial.latitude, longitude: initial.longitude }]);
  (reverseGeocodeWithOSM as jest.Mock).mockResolvedValue({ formattedAddress: 'Jollibee Daet, Barangay II, Daet, Camarines Norte' });
  const screen = render(<DraftDetailsEditor initial={initial} initialPinConfirmed={false} firstLocation onCancel={jest.fn()} onSave={onSave} />);
  fireEvent.changeText(screen.getByLabelText('Address or nearby landmark'), 'Jollibee Daet');
  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Find this place' })));
  expect(Location.geocodeAsync).toHaveBeenCalledWith('Jollibee Daet, Camarines Norte, Philippines');
  expect(screen.getByLabelText('Address or nearby landmark').props.value).toBe('Jollibee Daet, Barangay II, Daet, Camarines Norte');
  fireEvent.press(screen.getByRole('button', { name: 'Use this location' }));
  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Save draft' })));
  expect(onSave).toHaveBeenCalledWith({ ...initial, address: 'Jollibee Daet, Barangay II, Daet, Camarines Norte' });
});

it('does not confirm a searched address when reverse lookup can only return coordinates', async () => {
  (Location.geocodeAsync as jest.Mock).mockResolvedValue([{ latitude: initial.latitude, longitude: initial.longitude }]);
  (reverseGeocodeWithOSM as jest.Mock).mockResolvedValue({ formattedAddress: `${initial.latitude}, ${initial.longitude}` });
  const screen = render(<DraftDetailsEditor initial={initial} initialPinConfirmed={false} firstLocation onCancel={jest.fn()} onSave={jest.fn()} />);
  fireEvent.changeText(screen.getByLabelText('Address or nearby landmark'), 'Unverified result');
  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Find this place' })));
  expect(screen.getByRole('button', { name: 'Use this location' })).toBeDisabled();
  expect(screen.getByText(/We could not find that address/)).toBeTruthy();
});
