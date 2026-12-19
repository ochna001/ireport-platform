import { useEffect, useState } from 'react';
import type { DeviceLocationAddress } from '../../main/deviceLocationAddress';

export default function DeviceLocation({ latitude, longitude }: { latitude: number; longitude: number }) {
  const coordinates = `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
  const [resolved, setResolved] = useState<{ coordinates: string; result: DeviceLocationAddress | null } | null>(null);
  useEffect(() => {
    let active = true;
    window.api.getDeviceLocationAddress({ latitude, longitude })
      .then(result => { if (active) setResolved({ coordinates, result }); })
      .catch(() => { if (active) setResolved({ coordinates, result: null }); });
    return () => { active = false; };
  }, [latitude, longitude, coordinates]);
  const current = resolved?.coordinates === coordinates ? resolved : null;
  return <>
    <span className="block break-words leading-5">{current?.result?.address ?? (current ? 'Address unavailable' : 'Looking up address…')}</span>
    {current?.result?.source === 'osm' && (
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="mt-0.5 block text-[11px] font-normal text-slate-500 underline dark:text-slate-400">© OpenStreetMap contributors</a>
    )}
    {current?.result?.source === 'locality' && <span className="mt-0.5 block text-[11px] font-normal text-slate-500 dark:text-slate-400">Approximate area</span>}
    <span className="mt-1 block break-words font-normal tabular-nums text-slate-500 dark:text-slate-400">{coordinates}</span>
    <span className="mt-1 block font-normal text-slate-500 dark:text-slate-400">Recorded reporter position; navigation uses the incident pin.</span>
  </>;
}
