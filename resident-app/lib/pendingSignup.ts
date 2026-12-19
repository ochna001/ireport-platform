// Passwords must not appear in Expo Router URLs/history. Keep this draft in memory
// only, for biometric setup immediately after verification in the same app run.
let credentials: { email: string; password: string } | null = null;

export function rememberSignupCredentials(email: string, password: string) {
  credentials = { email: email.trim().toLowerCase(), password };
}

export function takeSignupPassword(email: string): string | undefined {
  const draft = credentials;
  credentials = null;
  return draft?.email === email.trim().toLowerCase() ? draft.password : undefined;
}

export function clearSignupCredentials() {
  credentials = null;
}
