import { useRouter } from 'expo-router';
import { useCallback } from 'react';
import {
  resolveCameraEntryNavigation,
  type CameraEntryOutcome,
} from '../lib/cameraReportEntry';
import { useCameraCapture } from './useCameraCapture';

/**
 * The single `startCameraReport()` handler required by the redesign handoff.
 *
 * Every camera-first entry point — the persistent Capture FAB, the Report-home
 * hero, and the Updates empty-state CTA — calls this hook so the three can
 * never drift apart. It composes the shared capture sequence
 * (`useCameraCapture`) with the shared navigation rule
 * (`resolveCameraEntryNavigation`).
 *
 * Reporting semantics are untouched: this only gets the resident into guided
 * intake with a photo attached. Submission, anonymous auth, location, media
 * upload, idempotency, and offline queueing all remain owned by the guided
 * intake flow.
 */
export function useCameraReportEntry() {
  const router = useRouter();
  const { capture, capturing } = useCameraCapture();

  const startCameraReport = useCallback(async (): Promise<CameraEntryOutcome> => {
    const outcome = await capture();
    const navigation = resolveCameraEntryNavigation(outcome);
    if (navigation) {
      router.push(navigation);
    }
    return outcome;
  }, [capture, router]);

  return { startCameraReport, capturing };
}
