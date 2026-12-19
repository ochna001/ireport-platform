import { PIN_ADMIN_EMAIL } from './pinAdminSession';
/** Auth-admin metadata is required; an email or renderer role alone grants nothing. */
export function isVerifiedPinReportAdmin(user: { email?: string; app_metadata?: Record<string, unknown> } | null | undefined): boolean {
  return user?.email === PIN_ADMIN_EMAIL && user?.app_metadata?.ireport_pin_admin === true;
}
