const manilaDateTime = new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Manila',
});

export function readMediaTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return;
  if (Number.isFinite(Date.parse(value))) return value;
}

export function ReportMediaTimestamp({ receivedAt, capturedAt, compact = false }: {
  receivedAt?: string;
  capturedAt?: string;
  compact?: boolean;
}) {
  if (!receivedAt && !capturedAt) return null;
  return (
    <>
      {receivedAt && <span className="block">
        <span className="font-semibold">Report received</span>{' '}
        <time dateTime={receivedAt}>{manilaDateTime.format(new Date(receivedAt))} PHT</time>
      </span>}
      {capturedAt && (!compact || !receivedAt) && <span className="block">
        <span className="font-semibold">Photo captured</span>{' '}
        <time dateTime={capturedAt}>{manilaDateTime.format(new Date(capturedAt))} PHT</time>
      </span>}
    </>
  );
}
