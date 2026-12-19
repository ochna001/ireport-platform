"""Local development server entrypoint for the Agent K v2 API.

Reads configuration from the process environment (never from a committed file),
builds the FastAPI app with the real Supabase resident-token resolver, and serves
it with uvicorn on a host/port the Android emulator can reach.

Environment variables (see ``.env.example``):

- ``AGENT_K_API_KEY``            required. Trusted *service* credential. Never
                                 placed in the mobile app.
- ``SUPABASE_URL``               required. Existing shared capstone project URL.
- ``SUPABASE_ANON_KEY``          required. Public anon key, used only to call the
                                 Supabase auth user endpoint for token
                                 validation. A service-role key is NOT used here.
- ``SUPABASE_SERVICE_ROLE_KEY``  optional. When present the real Supabase
                                 repository is used; otherwise the deterministic
                                 in-memory repository is used so the app can be
                                 exercised without touching shared data.
- ``AGENT_K_HOST``               default ``0.0.0.0`` so the emulator can reach it
                                 through ``10.0.2.2``.
- ``AGENT_K_PORT``               default ``8011``.

Run:  python -m agent_k_api.server
No secret is ever printed by this module.
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from pathlib import Path

from .app import create_app
from .admin_boundary import (
    FakeAdminIncidentStore,
    SupabaseAdminIncidentStore,
    WorkerAdminAnalyzer,
)
from .supabase_auth import SupabaseAdminAuth, SupabaseResidentAuth
from .transcripts import SupabaseConversationTranscriptStore


class MissingConfigError(RuntimeError):
    """Raised when required configuration is absent. Names only, never values."""


def _required(name: str) -> str:
    value = (os.environ.get(name) or "").strip()
    if not value:
        raise MissingConfigError(f"{name} is not set")
    if "replace-with" in value.lower() or "your-project" in value.lower():
        raise MissingConfigError(f"{name} is still a placeholder")
    return value


@dataclass(frozen=True)
class DeploymentSettings:
    """Non-secret startup identity used to keep v2 isolated from v1/cloud."""

    backend_version: str
    environment: str
    queue_owner: str
    worker_id: str


def resolve_backend_version(raw: str | None) -> str:
    """Only the exact value ``v2`` opts in; every other value is safe v1."""

    return "v2" if raw == "v2" else "v1"


def deployment_settings() -> DeploymentSettings:
    """Validate the operator gate before the v2 API can start.

    Agent K v2 does not consume ``ai_jobs``. These explicit values make that
    non-ownership visible and fail closed if a copied v1/cloud profile is used.
    Error messages name variables only and never include secret values.
    """

    backend_version = resolve_backend_version(os.environ.get("AGENT_K_VERSION"))
    if backend_version != "v2":
        raise MissingConfigError("AGENT_K_VERSION must be exactly v2 to start Agent K v2")

    environment = (os.environ.get("IREPORT_ENV") or "").strip()
    profiles = {
        "capstone_local": {
            "queue_owner": "local_capstone_v2",
            "worker_prefix": "agent-k-v2-capstone-local-",
        },
        # The VPS runs the same v2 API and provider routing, but gets a
        # separate identity so it cannot claim local/cloud worker jobs.
        "capstone_vps": {
            "queue_owner": "vps_capstone_v2",
            "worker_prefix": "agent-k-v2-capstone-vps-",
        },
    }
    profile = profiles.get(environment)
    if profile is None:
        raise MissingConfigError(
            "IREPORT_ENV must be exactly capstone_local or capstone_vps"
        )

    queue_owner = (os.environ.get("AGENT_K_QUEUE_OWNER") or "").strip()
    if queue_owner != profile["queue_owner"]:
        raise MissingConfigError(
            f"AGENT_K_QUEUE_OWNER must be exactly {profile['queue_owner']}"
        )

    if (os.environ.get("AGENT_K_QUEUE_WRITES_ENABLED") or "").strip() != "0":
        raise MissingConfigError("AGENT_K_QUEUE_WRITES_ENABLED must be exactly 0")
    if (os.environ.get("AGENT_K_SCHEDULER_ENABLED") or "").strip() != "0":
        raise MissingConfigError("AGENT_K_SCHEDULER_ENABLED must be exactly 0")
    if (os.environ.get("AI_WORKER_PULL_MODE") or "").strip() != "0":
        raise MissingConfigError("AI_WORKER_PULL_MODE must be exactly 0")

    worker_id = (os.environ.get("AI_WORKER_ID") or "").strip()
    if not worker_id.startswith(profile["worker_prefix"]):
        raise MissingConfigError(
            f"AI_WORKER_ID must start with {profile['worker_prefix']}"
        )
    raw_cloud_worker_ids = (os.environ.get("AGENT_K_CLOUD_WORKER_IDS") or "").strip()
    if not raw_cloud_worker_ids:
        raise MissingConfigError("AGENT_K_CLOUD_WORKER_IDS is not set")
    cloud_worker_ids = {
        item.strip()
        for item in raw_cloud_worker_ids.split(",")
        if item.strip()
    }
    if worker_id in cloud_worker_ids:
        raise MissingConfigError("AI_WORKER_ID overlaps AGENT_K_CLOUD_WORKER_IDS")

    return DeploymentSettings(
        backend_version=backend_version,
        environment=environment,
        queue_owner=queue_owner,
        worker_id=worker_id,
    )


def build_app():
    deployment_settings()
    api_key = _required("AGENT_K_API_KEY")
    supabase_url = _required("SUPABASE_URL")
    anon_key = _required("SUPABASE_ANON_KEY")

    resident_auth = SupabaseResidentAuth(url=supabase_url, anon_key=anon_key)
    admin_auth = SupabaseAdminAuth(url=supabase_url, anon_key=anon_key)

    repo = None
    admin_store = FakeAdminIncidentStore()
    transcript_store = None
    service_role_key = (os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or "").strip()
    shared_draft_store = None
    if os.environ.get("AGENT_K_SHARED_DRAFTS") == "1":
        from .shared_drafts import SharedDraftStore

        shared_draft_store = SharedDraftStore(
            url=supabase_url, service_role_key=_required("SUPABASE_SERVICE_ROLE_KEY")
        )
    transcript_encryption_key = (os.environ.get("AGENT_K_TRANSCRIPT_ENCRYPTION_KEY") or "").strip()
    if service_role_key:
        from agent_k_tools.repo import SupabaseIncidentRepo

        repo = SupabaseIncidentRepo(
            url=supabase_url, service_role_key=service_role_key
        )
        admin_store = SupabaseAdminIncidentStore(
            url=supabase_url, service_role_key=service_role_key
        )
        if transcript_encryption_key:
            try:
                transcript_store = SupabaseConversationTranscriptStore(
                    url=supabase_url,
                    service_role_key=service_role_key,
                    encryption_key=transcript_encryption_key,
                )
            except (ValueError, ImportError):
                logging.getLogger("agent_k_api").warning(
                    "conversation transcript storage disabled: invalid encryption key"
                )
        else:
            logging.getLogger("agent_k_api").info(
                "conversation transcript storage disabled: encryption key not configured"
            )

    vision = reasoning = admin_analyzer = None
    registry = None
    if (os.environ.get("AGENT_K_REAL_WORKERS") or "").strip() in {"1", "true", "True"}:
        from .workers_adapter import EvidenceRegistry, build_real_ports, validate_real_worker_settings

        registry = EvidenceRegistry()
        worker_settings = validate_real_worker_settings()
        vision, reasoning = build_real_ports(
            registry=registry,
            settings=worker_settings,
            related_report_retriever=repo,
            warm_siglip=os.environ.get("AGENT_K_WARM_SIGLIP") == "1",
        )
        admin_analyzer = WorkerAdminAnalyzer(
            reasoning._worker, vision_port=vision, evidence_registry=registry
        )

    return create_app(
        api_key=api_key,
        repo=repo,
        vision=vision,
        reasoning=reasoning,
        resident_auth=resident_auth,
        admin_auth=admin_auth,
        admin_store=admin_store,
        admin_analyzer=admin_analyzer,
        evidence_registry=registry,
        session_store_path=(os.environ.get("AGENT_K_SESSION_STORE") or _default_session_store()).strip(),
        transcript_store=transcript_store,
        shared_draft_store=shared_draft_store,
        host_name=os.environ.get("AGENT_K_ORIGIN_NAME"),
    )


def _default_session_store() -> str:
    """Keep resident snapshots out of the source checkout by default."""
    base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    return str(base / "iReportAgentK" / "sessions")


def main() -> int:
    import uvicorn

    host = (os.environ.get("AGENT_K_HOST") or "0.0.0.0").strip()
    port = int((os.environ.get("AGENT_K_PORT") or "8011").strip())
    uvicorn.run(build_app(), host=host, port=port, log_config=None)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
