begin;

create table if not exists public.agent_k_draft_sessions (
    conversation_id text primary key,
    owner_id text not null,
    snapshot jsonb not null,
    lease_id uuid,
    lease_expires_at timestamptz
);

alter table public.agent_k_draft_sessions enable row level security;
revoke all on public.agent_k_draft_sessions from public, anon, authenticated;
grant select, insert, update on public.agent_k_draft_sessions to service_role;

create or replace function public.agent_k_claim_draft(
    draft_id text, draft_owner text, request_id uuid
) returns jsonb
language sql
set search_path = ''
as $$
    update public.agent_k_draft_sessions
    set lease_id = request_id, lease_expires_at = now() + interval '3 minutes'
    where conversation_id = draft_id and owner_id = draft_owner
      and (lease_id is null or lease_expires_at <= now())
    returning snapshot;
$$;

revoke all on function public.agent_k_claim_draft(text, text, uuid) from public, anon, authenticated;
grant execute on function public.agent_k_claim_draft(text, text, uuid) to service_role;

commit;
