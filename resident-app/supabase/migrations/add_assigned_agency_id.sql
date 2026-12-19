-- Add assigned_agency_id column to incidents table
ALTER TABLE public.incidents 
ADD COLUMN IF NOT EXISTS assigned_agency_id INTEGER REFERENCES public.agencies(id) ON DELETE SET NULL;

-- Create index for faster queries
CREATE INDEX IF NOT EXISTS idx_incidents_assigned_agency ON public.incidents(assigned_agency_id);

-- Add comment for documentation
COMMENT ON COLUMN public.incidents.assigned_agency_id IS 'The agency that this incident is assigned to (auto-assigned based on nearest station)';
