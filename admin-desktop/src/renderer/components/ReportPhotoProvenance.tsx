const galleryReasons: Readonly<Record<string, string>> = {
  taken_earlier: 'Taken earlier on my phone',
  witness: 'From a witness or family member',
  cctv_dashcam: 'CCTV or dashcam',
  other: 'Another source',
};

const badgeStyles = {
  live: {
    label: 'Live capture',
    className: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200',
  },
  recent: {
    label: 'Gallery · Recent',
    className: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  },
  unverified: {
    label: 'Gallery · Old / No metadata',
    className: 'bg-orange-100 text-orange-900 dark:bg-orange-950 dark:text-orange-200',
  },
};

export function readReportPhotoProvenance(source: unknown, reason: unknown, capturedAt: string | undefined, reportedAt: string) {
  if (source === 'live_capture') return badgeStyles.live;
  if (source !== 'gallery') return undefined;
  // Measure recency relative to when the report was created, even when viewed later.
  const age = capturedAt ? Date.parse(reportedAt) - Date.parse(capturedAt) : NaN;
  const badge = age >= 0 && age <= 30 * 60 * 1000 ? badgeStyles.recent : badgeStyles.unverified;
  const reasonLabel = typeof reason === 'string' && Object.prototype.hasOwnProperty.call(galleryReasons, reason)
    ? galleryReasons[reason] : undefined;
  return { ...badge, reason: reasonLabel };
}

export function ReportPhotoProvenance({ provenance, showReason = false }: {
  provenance: ReturnType<typeof readReportPhotoProvenance>;
  showReason?: boolean;
}) {
  if (!provenance) return null;
  return (
    <>
      <span className={`inline-block rounded px-1.5 py-0.5 text-xs font-semibold ${provenance.className}`}>
        {provenance.label}
      </span>
      {showReason && 'reason' in provenance && provenance.reason && (
        <span className="block text-xs">Resident’s reason: {provenance.reason}</span>
      )}
    </>
  );
}
