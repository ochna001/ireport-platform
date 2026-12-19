export interface SubmissionDescriptionInput {
  userDescription?: string | null;
  suggestedDescription?: string | null;
  summary?: string | null;
}

/**
 * The incidents table requires a meaningful description (at least 10
 * characters). Keep the client-side review state and submission payload on
 * the same rule so a visible Send action cannot reach a guaranteed DB error.
 */
export function getSubmissionDescription(input: SubmissionDescriptionInput): string | null {
  const candidate = [input.userDescription, input.suggestedDescription, input.summary]
    .map((value) => String(value || '').trim())
    .find((value) => value.length >= 10);
  return candidate || null;
}
