# Agent K local capability lab

This is the repeatable local test path for the current canonical Agent K v2
implementation. It is designed to answer three questions before deployment:

1. What does the resident-facing coordinator do with different messages?
2. Does a confirmed report produce one canonical receipt and append-only updates?
3. Does the Admin v2 boundary receive an advisory triage and call-summary draft?

The lab uses `FakeIncidentRepo` and `FakeAdminIncidentStore` by default. It does
not write Supabase, `ai_jobs`, notifications, assignments, or a queue. The
optional real-provider mode calls Mimo/Gemini but still keeps the repository in
memory.

## Run the deterministic dry run

```powershell
Set-Location C:\Projects\ireportAi-agentK-v1
$py = '.\.venv\Scripts\python.exe'
& $py .\scripts\capability_lab.py
```

The equivalent wrapper is:

```powershell
& .\scripts\run-capability-lab.ps1
```

The command prints a transcript and writes the same safe summary to
`.agent_k_lab\latest.json` (the directory is ignored by Git). The transcript
covers:

- photo/text report analysis and clarification;
- a general question that must not change report facts;
- fixed emergency guidance for a trapped person/spreading fire;
- a natural-language “send it” turn that cannot submit by itself;
- explicit review and confirmation;
- canonical receipt, evidence append, and correction append;
- Admin reanalysis, triage read-back, and call-summary draft.

The artifact also lists known limitations visible from this local run. A green
lab is a coordinator/API contract result, not proof that a provider classified a
real photograph correctly.

## Exercise real Mimo/Gemini (still no database writes)

Use a local `.env` only in the Agent K project. The loader does not print or
persist its values:

```powershell
Set-Location C:\Projects\ireportAi-agentK-v1
$py = '.\.venv\Scripts\python.exe'
& $py .\scripts\capability_lab.py --provider-mode real --env-file .env
```

Or use `& .\scripts\run-capability-lab.ps1 -ProviderMode real`.

This runs a text-only analysis through the configured reasoning provider. For a
vision run, pass a short-lived signed Supabase Storage URL that matches the
configured media host allow-list:

```powershell
& $py .\scripts\capability_lab.py `
  --provider-mode real --env-file .env `
  --media-url 'https://<signed-object>.supabase.co/storage/v1/object/sign/...'
```

Do not pass a production or permanent public URL. The URL is used only in
memory and is not written to the transcript artifact.

## Connect the actual apps

The resident app already selects v2 only when
`EXPO_PUBLIC_AGENT_K_VERSION=v2`; its local endpoint is the API at port 8011.
For a real device/manual journey, start the API using the existing fail-closed
script, then run the resident app with its v2 `.env.local` values:

```powershell
Set-Location C:\Projects\ireportAi-agentK-v1
.\scripts\start-local-api.ps1 -EnvFile .env -Port 8011
```

The server process must be kept in a separate terminal. The default server
profile is safe only when the service-role key is absent; otherwise it uses the
configured Supabase repository. Use a dedicated test project and synthetic
accounts before enabling that shared-store path.

The Admin desktop has a separate v2 adapter. It never falls back from v2 to the
legacy `AI_WORKER_URL`. To exercise the actual Electron screens, configure the
Admin process (without committing the values):

```text
AGENT_K_V2_ADMIN_URL=http://127.0.0.1:8011
AGENT_K_V2_ADMIN_API_KEY=<same local Agent K service key>
```

The Admin request still requires a real signed-in Admin Supabase session and an
incident visible to that Admin's agency/station. The dry-run verifies the same
HTTP boundary with synthetic identities; it intentionally does not fake a
desktop login or point production Admin routes at port 8011.

## Interpreting failures

- A provider-mode failure means credentials, provider availability, schema
  validation, or the optional media URL needs attention; it is not a database
  failure.
- A failed “explicit confirmation” or receipt check is a coordinator regression
  and should be fixed before any deployment work.
- A mismatch between the dry-run transcript and the desired Codex/Claude Code
  behavior is a capability gap to record for the next interaction-hardening
  change. The lab deliberately exposes those gaps instead of silently treating
  a deterministic stub as general intelligence.
