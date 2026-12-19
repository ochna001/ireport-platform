import type { RegisteredAgency } from '../../shared/agency';

export type AgencyKey = string;
const registry = new Map<string, RegisteredAgency>();
export function registerAgencies(agencies: RegisteredAgency[]) {
  registry.clear();
  agencies.forEach((agency) => registry.set(agency.short_name.trim().toLowerCase(), agency));
}
export function isRegisteredAgency(code: string) { return registry.has(code); }

export interface AgencyPresentation {
  key: AgencyKey;
  isApproved: boolean;
  shortLabel: string;
  fullLabel: string;
  markerColor: string;
  badgeClass: string;
}

export function normalizeAgency(value?: string | null): AgencyKey {
  const agency = String(value || '').trim().toLowerCase();
  if (agency === 'pnp' || agency === 'bfp' || agency === 'mdrrmo') return agency;
  if (agency === 'pdrrmo') return 'mdrrmo';
  if (registry.has(agency)) return agency;
  return 'awaiting';
}

export function getAgencyPresentation(value?: string | null): AgencyPresentation {
  switch (normalizeAgency(value)) {
    case 'pnp':
      return {
        key: 'pnp',
        isApproved: true,
        shortLabel: 'PNP',
        fullLabel: registry.get('pnp')?.name || 'Philippine National Police',
        markerColor: '#2563eb',
        badgeClass: 'bg-blue-600 text-white',
      };
    case 'bfp':
      return {
        key: 'bfp',
        isApproved: true,
        shortLabel: 'BFP',
        fullLabel: registry.get('bfp')?.name || 'Bureau of Fire Protection',
        markerColor: '#dc2626',
        badgeClass: 'bg-red-600 text-white',
      };
    case 'mdrrmo':
      return {
        key: 'mdrrmo',
        isApproved: true,
        shortLabel: 'MDRRMO',
        fullLabel: registry.get('mdrrmo')?.name || 'Municipal Disaster Risk Reduction Management Office',
        markerColor: '#0891b2',
        badgeClass: 'bg-cyan-600 text-white',
      };
    default: {
      const code = normalizeAgency(value);
      if (code !== 'awaiting') return {
        key: code, isApproved: true, shortLabel: code.toUpperCase(),
        fullLabel: registry.get(code)?.name || code.toUpperCase(),
        markerColor: '#7c3aed', badgeClass: 'bg-violet-600 text-white',
      };
      return {
        key: 'awaiting',
        isApproved: false,
        shortLabel: 'Agency not assigned',
        fullLabel: 'Agency assignment pending',
        markerColor: '#475569',
        badgeClass: 'bg-amber-100 text-amber-900 ring-1 ring-inset ring-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-800',
      };
    }
  }
}
