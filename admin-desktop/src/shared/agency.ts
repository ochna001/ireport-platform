export interface AgencyConfigurationInput {
  name: string;
  short_name: string;
  auto_routing_enabled?: boolean;
  routing_role?: 'primary' | 'support' | 'both';
  report_template?: 'general' | 'pnp' | 'bfp' | 'mdrrmo';
  capabilities?: string[];
}

export interface RegisteredAgency extends AgencyConfigurationInput {
  id: number;
}

export interface DispatchCapability {
  code: string;
  label: string;
}
