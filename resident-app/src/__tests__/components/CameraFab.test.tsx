/**
 * Component test (React Native Testing Library + jest-expo) for the
 * persistent CameraFab. Verifies the camera-first reporting shortcut against
 * the handoff contract: the specified accessibility label, a 48px minimum
 * touch target, 16px+safe-area right inset, 12px clearance above the 64px tab
 * bar, visible pressed/focus states, an inert busy state, and full removal
 * when hidden (keyboard open / chat / detail / modal flows).
 */
import { fireEvent, render } from '@testing-library/react-native';
import CameraFab from '../../../components/CameraFab';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

/** Flattens Pressable's style array (including the state callback result). */
function flattenStyle(node: { props: { style: unknown } }) {
  const { style } = node.props;
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.filter(Boolean));
  }
  return style as Record<string, unknown>;
}

describe('CameraFab', () => {
  it('uses the accessibility label required by the handoff', () => {
    const { getByTestId } = render(<CameraFab onPress={jest.fn()} />);
    const fab = getByTestId('camera-fab');

    expect(fab.props.accessibilityRole).toBe('button');
    expect(fab.props.accessibilityLabel).toBe('Open camera to capture incident');
  });

  it('renders the "Capture" label alongside the Lucide camera icon', () => {
    const { getByText } = render(<CameraFab onPress={jest.fn()} />);
    expect(getByText('Capture')).toBeTruthy();
  });

  it('meets the 48px target and clears the bottom navigation', () => {
    const { getByTestId } = render(<CameraFab onPress={jest.fn()} />);
    const style = flattenStyle(getByTestId('camera-fab'));

    expect(style.minHeight).toBeGreaterThanOrEqual(48);
    // Right inset: at least 16px plus the safe-area inset (0 in this test).
    expect(style.right).toBeGreaterThanOrEqual(16);
    // 64px tab bar + at least 12px visual clearance.
    expect(style.bottom).toBeGreaterThanOrEqual(76);
  });

  it('fires the shared capture handler on press', () => {
    const onPress = jest.fn();
    const { getByTestId } = render(<CameraFab onPress={onPress} />);
    fireEvent.press(getByTestId('camera-fab'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('shows a visible keyboard-focus ring on focus and drops it on blur', () => {
    const { getByTestId } = render(<CameraFab onPress={jest.fn()} />);
    const fab = getByTestId('camera-fab');

    fireEvent(fab, 'focus');
    expect(flattenStyle(getByTestId('camera-fab')).borderWidth).toBeGreaterThan(0);

    fireEvent(fab, 'blur');
    expect(flattenStyle(getByTestId('camera-fab')).borderWidth).toBeUndefined();
  });

  it('is disabled and does not fire while a capture is in flight', () => {
    const onPress = jest.fn();
    const { getByTestId } = render(<CameraFab onPress={onPress} busy />);
    const fab = getByTestId('camera-fab');

    expect(fab.props.accessibilityState).toMatchObject({ disabled: true, busy: true });
    fireEvent.press(fab);
    expect(onPress).not.toHaveBeenCalled();
  });

  it('renders nothing when hidden (keyboard open / chat / modal flows)', () => {
    const { queryByTestId } = render(<CameraFab onPress={jest.fn()} hidden />);
    expect(queryByTestId('camera-fab')).toBeNull();
  });
});
