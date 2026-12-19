# Run Agent K on this PC or a VM

The apps keep `https://agent-k-v2.example.com`. The Cloudflare Worker in
`deploy/failover` sends requests to the PC while its Agent K origin is healthy.
TierHive serves the same URL when that origin is unreachable. The PC and VPS
use separate tunnels and read the latest saved conversation state from the
service-only Supabase draft table. Both hosts need `AGENT_K_SHARED_DRAFTS=1`.
The public `/health` response identifies the serving host in `X-Agent-K-Origin`.
No router port forwarding or app URL changes are needed.

## PC

Double-click **Agent K Host.cmd** in the project folder to start. It starts the
backend and its dedicated tunnel, restarts either after a process exit, and
prevents automatic system sleep while hosting. It does not keep the display on.
Windows starts it again after Kenji signs in.
Manually stopping the host also pauses automatic startup until you run `start`
again, so a later Windows sign-in cannot accidentally take traffic back from a VM.

From this project directory:

```powershell
.\.venv\Scripts\python.exe scripts\host_backend.py status
.\.venv\Scripts\python.exe scripts\host_backend.py stop
.\.venv\Scripts\python.exe scripts\host_backend.py start
```

Logs are in `.agent_k_runtime/host/`. Configuration and credentials remain in
the existing private `.env`, provider profile, and `.cloudflared` directory.
The PC must remain on and connected to the Internet. Closing the Admin window
does not stop Agent K. Sleep is permitted again after stopping the host.

## Manual transfer using the original tunnel

Remove the Worker route from the public hostname before using the original
tunnel for a manual transfer. The export uses local snapshots, so first export
any newer drafts from the shared store if users need to resume them.

1. Stop the PC host before the final export so conversation snapshots are consistent.
2. Run **Export Agent K for VM.cmd**. Each run creates a new private folder in
   `.agent_k_runtime/exports/` with current source, the selected model artifacts,
   backend credentials, conversation snapshots, and tunnel credentials.
3. Transfer that whole folder privately to a Linux VM with Docker and Compose.
4. On that VM run `sudo sh start.sh`, then check the public `/health` URL.

The export preserves the API key and Supabase connection. Only the host identity
and filesystem paths change. It does not provision or start a cloud VM.

Run the original tunnel on **one host at a time** during a manual transfer.
Two copies of that tunnel can route requests to hosts with different local
drafts. To return to the PC, stop the VM containers, copy back the latest
sessions if needed, then
start the PC host. Submitted incidents remain in Supabase.

Exports contain secrets and resident drafts: keep them private and out of Git.
The VM package's Compose configuration can be checked locally; its Docker build
and operation still need checking on the future VM.
