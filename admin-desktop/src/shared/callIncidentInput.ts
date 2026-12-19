/** Call incidents use confirmed intake values; unknowns must never become map pins or ages. */
export function validateCallIncidentInput(payload: {
  summary?: { description?: string };
  reporter_age?: unknown;
  incident_latitude?: unknown;
  incident_longitude?: unknown;
}) {
  const description = String(payload.summary?.description || '').trim();
  if (description.length < 10 || description.length > 5000) {
    throw new Error('Describe the emergency in 10–5000 characters. You can type notes without AI.');
  }
  const number = (value: unknown) => value == null || String(value).trim() === '' ? NaN : Number(value);
  const age = number(payload.reporter_age);
  if (!Number.isInteger(age) || age < 13 || age > 120) {
    throw new Error('Enter the caller’s actual age (13–120) for the current incident form. Keep the call notes if the age is unknown.');
  }
  const latitude = number(payload.incident_latitude);
  const longitude = number(payload.incident_longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < 4 || latitude > 22 || longitude < 116 || longitude > 127) {
    throw new Error('Confirm the emergency’s map coordinates in the Philippines before creating the incident. No default location will be used.');
  }
  return { description, reporterAge: age, latitude, longitude };
}
