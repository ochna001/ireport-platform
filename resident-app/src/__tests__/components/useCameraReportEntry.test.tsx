/**
 * Component-env test for the shared camera-entry handler.
 *
 * The redesign handoff requires that the persistent Capture FAB, the Report
 * home hero, and the Updates empty-state CTA all route through ONE
 * `startCameraReport()` handler so their behavior cannot drift. This test
 * exercises that hook end-to-end with a mocked camera so we verify the real
 * composition (capture -> resolve navigation -> router.push), not just the pure
 * resolver.
 */
import { renderHook } from '@testing-library/react-native';

// `mock`-prefixed names are the only out-of-scope variables Jest allows inside
// a hoisted jest.mock factory.
const mockPush = jest.fn();
const mockCapture = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.mock('../../../hooks/useCameraCapture', () => ({
  useCameraCapture: () => ({ capture: mockCapture, capturing: false }),
}));

// Imported after the mocks so the hook picks them up.
// eslint-disable-next-line import/first
import { useCameraReportEntry } from '../../../hooks/useCameraReportEntry';

describe('useCameraReportEntry', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockCapture.mockReset();
  });

  it('opens guided intake with the captured photo preattached', async () => {
    mockCapture.mockResolvedValue({ status: 'captured', uri: 'file:///incident.jpg' });

    const { result } = renderHook(() => useCameraReportEntry());
    const outcome = await result.current.startCameraReport();

    expect(outcome).toEqual({ status: 'captured', uri: 'file:///incident.jpg' });
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/(tabs)/chat-report',
      params: { attachedImage: 'file:///incident.jpg' },
    });
  });

  it('falls back to a photo-less guided intake when camera access is denied', async () => {
    mockCapture.mockResolvedValue({ status: 'denied' });

    const { result } = renderHook(() => useCameraReportEntry());
    await result.current.startCameraReport();

    expect(mockPush).toHaveBeenCalledWith({ pathname: '/(tabs)/chat-report' });
  });

  it('stays on the current screen when the resident cancels', async () => {
    mockCapture.mockResolvedValue({ status: 'cancelled' });

    const { result } = renderHook(() => useCameraReportEntry());
    await result.current.startCameraReport();

    expect(mockPush).not.toHaveBeenCalled();
  });

  it('stays on the current screen when capture fails', async () => {
    mockCapture.mockResolvedValue({ status: 'error' });

    const { result } = renderHook(() => useCameraReportEntry());
    await result.current.startCameraReport();

    expect(mockPush).not.toHaveBeenCalled();
  });

  it('gives every entry point the identical handler behavior', async () => {
    mockCapture.mockResolvedValue({ status: 'captured', uri: 'file:///same.jpg' });

    // Three independent consumers = FAB, home hero, Updates empty state.
    const fab = renderHook(() => useCameraReportEntry());
    const hero = renderHook(() => useCameraReportEntry());
    const emptyState = renderHook(() => useCameraReportEntry());

    await fab.result.current.startCameraReport();
    await hero.result.current.startCameraReport();
    await emptyState.result.current.startCameraReport();

    expect(mockPush).toHaveBeenCalledTimes(3);
    const [first, second, third] = mockPush.mock.calls.map(([arg]) => arg);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
  });
});
