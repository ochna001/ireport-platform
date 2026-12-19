# iReport Agent K — Clean Implementation

This is the canonical implementation workspace for the clean Agent K rebuild.

The folder name is `ireportAi-agentK-v1`, but the architecture is the clean successor to the existing Agent K implementation in `C:\Projects\ireportAI-v1`.

## Start here

- `docs/LEAN_IMPLEMENTATION_PLAN.md` — approved implementation sequence and scope
- `AGENTS.md` — non-negotiable engineering and safety rules

## Related workspaces

- `C:\Projects\ireportAI-v1` — current working Agent K and rollback baseline; do not replace in place
- `C:\Projects\ireport-agent-k-v2` — earlier architecture/planning reference; no implementation should be added there
- `C:\Projects\ireport_v1` — resident mobile app
- `C:\Projects\ireport-admin` — admin desktop app
- `C:\Projects\Ireport` — responder Android app

## Current status

Phase 1 is implemented and verified: a framework-independent Python coordinator core, deterministic stub workers, an in-memory effect runner, focused scenario/invariant tests, and generated JSON Schemas. See `docs/PHASE1_IMPLEMENTATION_RECORD.md` for the exact scope and verification results.

Real model providers, FastAPI, Supabase mutations, Docker deployment, and application integration remain deferred to later phases.

## Local snapshot retention

When enabled, coordinator snapshots default to `%LOCALAPPDATA%\\iReportAgentK\\sessions`, outside the source tree. The directory is created with owner-only permissions where the platform supports them. Snapshots contain workflow state and owner metadata; signed media URLs are deliberately excluded. Set `AGENT_K_SESSION_STORE` only to an operator-protected local directory, and delete its contents after the recovery window required for the demo.
