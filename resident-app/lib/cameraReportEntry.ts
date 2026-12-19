/**
 * Camera-first report entry — single source of truth for the redesign's
 * "one handler, two entry points" contract.
 *
 * The handoff (`resident-ui-redesign-handoff.md`) requires that every camera
 * entry point reaches the *same* camera/report draft route so behavior cannot
 * drift, and that FAB visibility is derived centrally from route + modal +
 * keyboard state.
 *
 * Both rules live here as pure functions so they can be unit-tested in the
 * node-env Jest runner without mounting the navigator.
 *
 * This module deliberately contains NO submission logic. Supabase submission,
 * anonymous auth, location, media upload, idempotency, and the offline queue
 * all stay in the existing guided-intake flow that these routes land on.
 */

/** Guided intake route that both capture entry points funnel into. */
export const GUIDED_INTAKE_ROUTE = '/(tabs)/chat-report' as const;

/**
 * Bottom padding surfaces with a persistent Capture FAB must reserve so
 * scrollable content and CTAs are never trapped underneath it.
 *
 * The FAB sits 76px above the window bottom and the tab bar is 64px tall, so it
 * overlaps the scene by 12px + its own 48px height = 60px. 112px leaves room for
 * that plus safe-area growth and a comfortable gap.
 */
export const FAB_CONTENT_CLEARANCE = 112;

/**
 * Route segments rendered *inside* the tab navigator where reporting is not a
 * safe interruption. Non-tab flows (camera, incident-form, confirm-report,
 * incident-details, report-success, modals) live outside the navigator and are
 * therefore already FAB-free; they are listed anyway so the predicate stays
 * correct if any of them is ever moved under `(tabs)`.
 */
export const FAB_HIDDEN_SEGMENTS = [
  'chat-report',
  'reports',
  'profile',
  'camera',
  'incident-form',
  'incident-details',
  'confirm-report',
  'fast-report',
  'report-success',
  'onboarding',
  'call-center',
  'modal',
] as const;

/**
 * Report home has its own prominent Capture button, and Account is intentionally
 * kept free of a floating action, so neither primary tab needs the persistent
 * FAB.
 */
export const REPORT_HOME_PATHS = ['/', '/index', '/(tabs)', '/(tabs)/index'] as const;

export interface CameraFabVisibilityState {
  /** Active route path from `usePathname()`. */
  pathname: string;
  /** True while the software keyboard is on screen. */
  keyboardOpen?: boolean;
  /** True while a modal/sheet owns the screen. */
  modalOpen?: boolean;
}

/**
 * Centralized FAB visibility rule.
 *
 * Visible on the Account surface and hidden on Report home (which has its own
 * prominent Capture button), guided chat/intake, detail, confirmation,
 * permission, modal, and full-screen camera states, or whenever the keyboard
 * would be covered.
 */
export function isCameraFabVisible({
  pathname,
  keyboardOpen = false,
  modalOpen = false,
}: CameraFabVisibilityState): boolean {
  if (keyboardOpen || modalOpen) {
    return false;
  }
  if (!pathname) {
    return false;
  }

  const normalizedPathname = pathname.replace(/\/+$/, '') || '/';
  if ((REPORT_HOME_PATHS as readonly string[]).includes(normalizedPathname)) {
    return false;
  }

  const segments = pathname.split('/').filter(Boolean);
  return !segments.some((segment) =>
    (FAB_HIDDEN_SEGMENTS as readonly string[]).includes(segment)
  );
}

/** Discriminated outcome of the shared camera capture, mirrored from the hook. */
export type CameraEntryOutcome =
  | { status: 'captured'; uri: string; capturedAt?: string }
  | { status: 'cancelled' }
  | { status: 'denied' }
  | { status: 'error' };

export interface CameraEntryNavigation {
  pathname: typeof GUIDED_INTAKE_ROUTE;
  params?: { attachedImage?: string; attachedImageCapturedAt?: string; entryIntent: 'new_report' };
}

/**
 * Maps a capture outcome to the navigation the resident should get.
 *
 * - `captured` → guided intake with the compressed photo preattached.
 * - `denied`   → guided intake *without* a photo, so a camera refusal always
 *                leaves a working non-camera reporting path (acceptance
 *                criterion: "Camera denial produces a clear explanation plus a
 *                non-camera reporting path"). The explanation itself is the
 *                alert raised by `useCameraCapture`.
 * - `cancelled` / `error` → stay put; the resident chose to back out or already
 *                saw an error alert, and navigating would lose their context.
 */
export function resolveCameraEntryNavigation(
  outcome: CameraEntryOutcome
): CameraEntryNavigation | null {
  switch (outcome.status) {
    case 'captured':
      return {
        pathname: GUIDED_INTAKE_ROUTE,
        params: {
          attachedImage: outcome.uri,
          ...(outcome.capturedAt ? { attachedImageCapturedAt: outcome.capturedAt } : {}),
          entryIntent: 'new_report',
        },
      };
    case 'denied':
      return {
        pathname: GUIDED_INTAKE_ROUTE,
        params: { entryIntent: 'new_report' },
      };
    case 'cancelled':
    case 'error':
    default:
      return null;
  }
}
