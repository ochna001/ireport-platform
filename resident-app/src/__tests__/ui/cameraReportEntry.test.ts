/**
 * Unit tests for the centralized camera-first report entry rules.
 *
 * These cover the two behavioral contracts from
 * `outputs/resident-ui-redesign-handoff.md`:
 *
 *   1. FAB visibility — visible on the Account surface, hidden on Report home
 *      (which has its own primary Capture button), detail/chat/confirmation/
 *      permission/modal/full-screen-camera states, and whenever the software
 *      keyboard is open.
 *   2. Shared camera entry — both the FAB and the hero action reach the same
 *      camera/report-draft route, and a camera denial still leaves a working
 *      non-camera reporting path.
 *
 * Pure functions are tested here (node env) so the rules are verified without
 * mounting the navigator; the rendered FAB is covered by the component test in
 * src/__tests__/components/CameraFab.test.tsx.
 */
import {
  FAB_CONTENT_CLEARANCE,
  FAB_HIDDEN_SEGMENTS,
  GUIDED_INTAKE_ROUTE,
  isCameraFabVisible,
  resolveCameraEntryNavigation,
} from '../../../lib/cameraReportEntry';

describe('isCameraFabVisible — suppressed surfaces', () => {
  const suppressed = [
    ['Report home', '/'],
    ['Report home (explicit)', '/index'],
    ['Report home (tab group)', '/(tabs)/index'],
    ['Report home (trailing slash)', '/(tabs)/'],
    ['Account', '/profile'],
    ['guided chat intake', '/chat-report'],
    ['guided chat intake (nested)', '/(tabs)/chat-report'],
    ['full-screen camera', '/camera'],
    ['incident form', '/incident-form'],
    ['report detail', '/incident-details'],
    ['confirmation', '/confirm-report'],
    ['fast report', '/fast-report'],
    ['success', '/report-success'],
    ['onboarding/permission', '/onboarding'],
    ['modal', '/modal'],
    ['Updates', '/reports'],
  ] as const;

  it.each(suppressed)('hides the FAB on %s', (_label, pathname) => {
    expect(isCameraFabVisible({ pathname })).toBe(false);
  });

  it('hides the FAB while the keyboard is open, even on Account', () => {
    expect(isCameraFabVisible({ pathname: '/profile', keyboardOpen: true })).toBe(false);
  });

  it('hides the FAB while a modal owns the screen', () => {
    expect(isCameraFabVisible({ pathname: '/', modalOpen: true })).toBe(false);
  });

  it('hides the FAB when the pathname is not resolved yet', () => {
    expect(isCameraFabVisible({ pathname: '' })).toBe(false);
  });

  it('never treats a hidden segment as a substring match on another route', () => {
    expect(FAB_HIDDEN_SEGMENTS).toContain('report-success');
    expect(isCameraFabVisible({ pathname: '/report-successful' })).toBe(true);
  });
});

describe('resolveCameraEntryNavigation — one handler, two entry points', () => {
  it('sends a captured photo into guided intake as a preattached image', () => {
    const nav = resolveCameraEntryNavigation({
      status: 'captured',
      uri: 'file:///tmp/compressed-incident.jpg',
    });

    expect(nav).toEqual({
      pathname: GUIDED_INTAKE_ROUTE,
      params: {
        attachedImage: 'file:///tmp/compressed-incident.jpg',
        entryIntent: 'new_report',
      },
    });
  });

  it('keeps a non-camera reporting path open when permission is denied', () => {
    const nav = resolveCameraEntryNavigation({ status: 'denied' });

    expect(nav).toEqual({
      pathname: GUIDED_INTAKE_ROUTE,
      params: { entryIntent: 'new_report' },
    });
  });

  it('does not navigate when the resident cancels the camera', () => {
    expect(resolveCameraEntryNavigation({ status: 'cancelled' })).toBeNull();
  });

  it('does not navigate on capture failure (the hook already explained it)', () => {
    expect(resolveCameraEntryNavigation({ status: 'error' })).toBeNull();
  });

  it('routes every outcome to the same guided-intake route (no behavior drift)', () => {
    const targets = [
      resolveCameraEntryNavigation({ status: 'captured', uri: 'file:///a.jpg' }),
      resolveCameraEntryNavigation({ status: 'denied' }),
    ].map((nav) => nav?.pathname);

    expect(new Set(targets).size).toBe(1);
    expect(targets[0]).toBe(GUIDED_INTAKE_ROUTE);
  });
});

describe('FAB_CONTENT_CLEARANCE', () => {
  it('reserves enough room that content is never trapped under the FAB', () => {
    // FAB overlaps the scene by (76 - 64) + 48 = 60px above the tab bar.
    expect(FAB_CONTENT_CLEARANCE).toBeGreaterThanOrEqual(60);
  });
});
