import { decodeReportValue, reportContentEntries, reportFieldLabel, reportFieldValue } from '../utils/finalReportDocument';

function PreviewValue({ value, field }: { value: unknown; field: string }) {
  const decoded = decodeReportValue(value);
  if (Array.isArray(decoded)) {
    if (decoded.length === 0) return <span className="text-slate-500 dark:text-slate-400">No entries recorded</span>;
    return <ol className="space-y-2">
      {decoded.map((item, index) => <li key={index} className="border-l-2 border-slate-200 pl-3 dark:border-slate-700">
        {typeof decodeReportValue(item) === 'object' && decodeReportValue(item) !== null && (
          <p className="mb-1 font-medium">{reportFieldLabel(field)} {index + 1}</p>
        )}
        <PreviewValue value={item} field={field} />
      </li>)}
    </ol>;
  }
  if (decoded && typeof decoded === 'object') {
    const entries = reportContentEntries(decoded);
    return <dl className="space-y-2">
      {entries.map(([key, item]) => <div key={key} className="flex flex-wrap gap-x-1">
        <dt className="font-medium text-slate-600 dark:text-slate-300">{reportFieldLabel(key)}:</dt>
        <dd className="min-w-0 whitespace-pre-wrap break-words"><PreviewValue value={item} field={key} /></dd>
      </div>)}
    </dl>;
  }
  if (field === 'media_urls' && typeof decoded === 'string' && /^https?:\/\//i.test(decoded)) {
    return <button type="button" onClick={() => window.api.openExternal(decoded)}
      className="text-blue-700 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-300">
      Open attachment
    </button>;
  }
  if (decoded === null || decoded === undefined || decoded === '') {
    return <span className="text-slate-500 dark:text-slate-400">Not provided</span>;
  }
  return <>{reportFieldValue(field, decoded)}</>;
}

export default function ResponderReportPreview({ details }: { details: unknown }) {
  return <div className="mt-3 rounded-lg bg-slate-50 p-3 text-sm leading-6 text-slate-800 dark:bg-slate-950 dark:text-slate-100">
    <PreviewValue value={details} field="Report" />
  </div>;
}
