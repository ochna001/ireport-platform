import { BFP_CHOICES, BFP_COUNTS, type BfpStatistics } from '../../shared/bfpReporting';

const labels: Record<string, string> = {
  operation: 'Operation performed',
  fireGroup: 'Fire category',
  occupancy: 'Structural occupancy',
  nonStructural: 'Non-structural involvement',
  vehicle: 'Vehicle / transport type',
  causeGroup: 'Reviewed cause group',
  arrivalAlarm: 'Alarm upon arrival at scene',
  rescueType: 'Technical rescue type',
};

const FIRE_ONLY_KEYS = new Set(['fireGroup', 'occupancy', 'nonStructural', 'vehicle', 'causeGroup', 'arrivalAlarm']);

export default function BfpStatisticsFields({
  value,
  onChange,
  readOnly,
  hideOperation = false,
  rescueTypeError,
}: {
  value: BfpStatistics;
  onChange: (v: BfpStatistics) => void;
  readOnly?: boolean;
  hideOperation?: boolean;
  rescueTypeError?: string;
}) {
  const input = 'w-full rounded-lg border border-slate-300 bg-white p-2 text-slate-900 dark:border-slate-600 dark:bg-slate-700 dark:text-white';
  const update = (key: string, v: string | number | null) => onChange({ ...value, [key]: v });
  const operation = String(value.operation || '');
  const visibleChoices = Object.entries(BFP_CHOICES).filter(([key]) => {
    if (hideOperation && key === 'operation') return false;
    if (operation === 'Technical rescue') return key === 'rescueType';
    if (operation === 'Other emergency') return false;
    if (operation === 'Fire') return key !== 'rescueType';
    return true;
  });

  return (
    <fieldset disabled={readOnly} className="space-y-4 rounded-xl border border-slate-200 p-4 dark:border-slate-600">
      <legend className="px-2 font-semibold">BFP reporting details</legend>
      <p className="text-sm text-slate-500">For monthly and quarterly reports. Record verified findings; leave unknown values blank. Enter 0 only when zero is confirmed.</p>
      {visibleChoices.length > 0 && (
        <div className="grid gap-4 md:grid-cols-2">
          {visibleChoices.map(([key, options]) => {
            const isRequiredRescue = key === 'rescueType' && operation === 'Technical rescue';
            return (
              <label key={key} className="text-sm">
                <span>
                  {labels[key]}
                  {isRequiredRescue && <span className="text-red-500"> *</span>}
                </span>
                <select
                  aria-label={labels[key]}
                  aria-invalid={isRequiredRescue && Boolean(rescueTypeError)}
                  className={`${input} ${isRequiredRescue && rescueTypeError ? 'border-red-500' : ''}`}
                  value={String(value[key] ?? '')}
                  onChange={e => update(key, e.target.value || null)}
                >
                  <option value="">Not recorded</option>
                  {options.map(o => <option key={o} value={o}>{o}</option>)}
                </select>
                {isRequiredRescue && rescueTypeError && <span className="mt-1 block text-xs text-red-600">{rescueTypeError}</span>}
              </label>
            );
          })}
        </div>
      )}
      <p className="text-xs text-slate-500">
        {operation === 'Technical rescue'
          ? 'Fire-specific fields are hidden for technical rescue operations. Select the technical rescue type above.'
          : operation === 'Other emergency'
            ? 'Fire-specific and technical rescue fields are hidden for other emergency operations.'
            : FIRE_ONLY_KEYS.size > 0
              ? 'Fill fire fields for fire operations and rescue type for technical rescue. Fire category is separate from fire class. Alarm upon arrival may differ from the highest alarm raised.'
              : ''}
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        {Object.entries(BFP_COUNTS).map(([key, label]) => (
          <label key={key} className="text-sm">
            {label}
            <input
              className={input}
              type="number"
              min="0"
              step="1"
              value={value[key] ?? ''}
              onChange={e => {
                const v = e.target.value;
                if (v === '' || /^\d+$/.test(v)) update(key, v === '' ? null : Number(v));
              }}
            />
          </label>
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {[['callReceivedAt', 'Call received'], ['sceneArrivalAt', 'Arrived at scene']].map(([key, label]) => (
          <label key={key} className="text-sm">
            {label} (Philippine time)
            <input
              type="datetime-local"
              className={input}
              value={typeof value[key] === 'string' && Number.isFinite(Date.parse(String(value[key]))) ? new Date(Date.parse(String(value[key])) + 28800000).toISOString().slice(0, 16) : ''}
              onChange={e => update(key, e.target.value ? e.target.value + ':00+08:00' : null)}
            />
          </label>
        ))}
      </div>
      {value.callReceivedAt && value.sceneArrivalAt && Date.parse(String(value.sceneArrivalAt)) < Date.parse(String(value.callReceivedAt)) && (
        <p role="alert" className="text-sm text-red-600">Arrival is before the call. Correct the date or time; this interval will not be counted as a valid response time.</p>
      )}
    </fieldset>
  );
}
