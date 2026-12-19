/** Report handlers return user-facing messages; remove Electron's IPC wrapper. */
export function reportErrorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const message = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '').trim();
  const safe = /^(?:Sign in |Your (?:active |account |tally |responsible |sign-in )|Only Admin|An active Admin|Admin online |PIN Admin |No (?:MDRRMO|published)|Choose |The (?:reporting agencies|MDRRMO stations|published final reports|tally|detailed statistics)|Report data could not|Detailed statistics uses)/.test(message);
  return safe && message.length <= 400 ? message : fallback;
}
