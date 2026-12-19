"""Export this backend, its selected models, and tunnel for a future Linux VM.

The output contains credentials and must stay private. It is created under the
ignored runtime directory and never overwrites an older export.
"""
from __future__ import annotations

from datetime import datetime
import json
import os
from pathlib import Path
import shutil
import sys

from host_backend import ROOT, TUNNEL_ID, environment


def main() -> int:
    os.environ.update(environment())
    sys.path.insert(0, str(ROOT / "src"))
    from agent_k_workers import WorkerSettings
    from huggingface_hub import snapshot_download

    settings = WorkerSettings.from_env()
    target = ROOT / ".agent_k_runtime" / "exports" / datetime.now().strftime("agent-k-vm-%Y%m%d-%H%M%S-%f")
    target.mkdir(parents=True, exist_ok=False)
    source = target / "backend"
    source.mkdir()
    for name in ("Dockerfile", "pyproject.toml", "constraints.txt", ".dockerignore"):
        shutil.copy2(ROOT / name, source / name)
    shutil.copytree(ROOT / "src", source / "src", ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    artifacts = target / "artifacts"
    artifacts.mkdir()
    model = Path(settings.siglip_model_name)
    if not model.is_dir():
        model = Path(snapshot_download(settings.siglip_model_name, local_files_only=True))
    shutil.copytree(model, artifacts / "base-model", symlinks=False)
    siglip = {
        "model_name": "/opt/agent-k/artifacts/base-model",
        "confidence_threshold": settings.siglip_confidence_threshold,
        "margin_threshold": settings.siglip_margin_threshold,
        "context_cue_threshold": settings.siglip_context_cue_threshold,
        "device": "cpu",
    }
    for attribute, field, name in (
        ("siglip_processor_path", "processor_path", "processor"),
        ("siglip_mlp_head_path", "mlp_head_path", "incident-head.pt"),
        ("siglip_context_head_path", "context_head_path", "context-head.pt"),
        ("siglip_calibration_path", "calibration_path", "calibration.json"),
        ("siglip_lora_adapter_path", "lora_adapter_path", "lora-adapter"),
    ):
        configured = getattr(settings, attribute)
        if not configured:
            continue
        original = Path(configured)
        if original.is_dir():
            shutil.copytree(original, artifacts / name, symlinks=False)
        else:
            shutil.copy2(original, artifacts / name)
        siglip[field] = f"/opt/agent-k/artifacts/{name}"
    profile = {
        "gemini": {
            "base_url": settings.gemini_base_url,
            "model": settings.gemini_model,
            "reasoning_model": settings.gemini_reasoning_model,
            "api_key": "${GEMINI_API_KEY}",
            "api_key_backup": "${GEMINI_API_KEY_BACKUP}",
            "timeout_seconds": settings.gemini_timeout_seconds,
            "max_retries": settings.gemini_max_retries,
            "max_media": settings.gemini_max_media,
        },
        "siglip": siglip,
        "media": {"allowed_hosts": settings.media_allowed_hosts, "max_download_bytes": settings.media_max_download_bytes},
    }
    (target / "providers.json").write_text(json.dumps(profile, indent=2) + "\n", encoding="utf-8")
    # Only the credentials needed by this host; never include Cloudflare's account certificate.
    names = (
        "SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY",
        "AGENT_K_API_KEY", "AGENT_K_TRANSCRIPT_ENCRYPTION_KEY",
        "GEMINI_API_KEY", "GEMINI_API_KEY_BACKUP",
    )
    env_text = "".join(f"{name}={json.dumps(os.environ[name])}\n" for name in names if os.environ.get(name))
    env_text += (
        "AGENT_K_VERSION=v2\nIREPORT_ENV=capstone_vps\nAGENT_K_QUEUE_OWNER=vps_capstone_v2\n"
        "AGENT_K_QUEUE_WRITES_ENABLED=0\nAGENT_K_SCHEDULER_ENABLED=0\nAI_WORKER_PULL_MODE=0\n"
        "AI_WORKER_ID=agent-k-v2-capstone-vps-portable\n"
        "AGENT_K_CLOUD_WORKER_IDS=agent-k-mimo-1,agent-k-gemini-1\nAGENT_K_REAL_WORKERS=1\n"
    )
    (target / "agent-k.env").write_text(env_text, encoding="utf-8")
    session_path = Path(os.environ.get("AGENT_K_SESSION_STORE") or Path(os.environ["LOCALAPPDATA"]) / "iReportAgentK/sessions")
    if session_path.is_dir():
        shutil.copytree(session_path, target / "sessions")
    else:
        (target / "sessions").mkdir()
    shutil.copy2(Path.home() / ".cloudflared" / f"{TUNNEL_ID}.json", target / "tunnel-credentials.json")
    (target / "tunnel.yml").write_text(
        f"tunnel: {TUNNEL_ID}\ncredentials-file: /etc/cloudflared/credentials.json\n"
        "ingress:\n  - hostname: agent-k-v2.example.com\n    service: http://agent-k-v2:8011\n"
        "  - service: http_status:404\n", encoding="utf-8"
    )
    shutil.copy2(ROOT / "deploy/compose.portable.yaml", target / "compose.yaml")
    (target / "start.sh").write_text(
        "#!/bin/sh\nset -eu\ncd -- \"$(dirname -- \"$0\")\"\n"
        "mkdir -p sessions\nchown -R 10001:10001 sessions\n"
        "chmod 600 agent-k.env tunnel-credentials.json\n"
        "docker compose up -d --build\n", encoding="utf-8"
    )
    (target / "README.txt").write_text(
        "PRIVATE: includes backend keys, tunnel credentials, and conversation snapshots.\n"
        "1. For the final move: STOP the PC host, then create a fresh export.\n"
        "2. Transfer this entire folder privately to the new Linux VM.\n"
        "3. Install Docker Engine with Compose, then run: sudo sh start.sh\n"
        "4. Check: curl https://agent-k-v2.example.com/health\n"
        "5. Keep the PC host stopped while the VM owns this tunnel.\n"
        "Apps keep the same URL; no APK rebuild or DNS change is needed.\n"
        "To switch back, stop the VM containers before starting the PC host.\n"
        "Bring back the latest sessions folder first if ongoing drafts must survive.\n"
        "The database remains in Supabase. This export does not start or provision a VM.\n",
        encoding="utf-8"
    )
    print(json.dumps({"export": str(target), "contains_credentials": True, "selected_incident_head": str(settings.siglip_mlp_head_path), "context_head_enabled": bool(settings.siglip_context_head_path)}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
