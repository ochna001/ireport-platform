"""Focused Phase 6 feature-selection and ownership startup guards."""

from __future__ import annotations

import pytest

from agent_k_api.server import (
    MissingConfigError,
    deployment_settings,
    resolve_backend_version,
)
from agent_k_api.workers_adapter import validate_real_worker_settings
from agent_k_workers.contracts import WorkerSettings


SAFE_ENV = {
    "AGENT_K_VERSION": "v2",
    "IREPORT_ENV": "capstone_local",
    "AGENT_K_QUEUE_OWNER": "local_capstone_v2",
    "AGENT_K_QUEUE_WRITES_ENABLED": "0",
    "AGENT_K_SCHEDULER_ENABLED": "0",
    "AI_WORKER_PULL_MODE": "0",
    "AI_WORKER_ID": "agent-k-v2-capstone-local-1",
    "AGENT_K_CLOUD_WORKER_IDS": "agent-k-mimo-1,agent-k-gemini-1",
}

VPS_ENV = {
    **SAFE_ENV,
    "IREPORT_ENV": "capstone_vps",
    "AGENT_K_QUEUE_OWNER": "vps_capstone_v2",
    "AI_WORKER_ID": "agent-k-v2-capstone-vps-1",
}


def apply_safe_env(monkeypatch):
    for name, value in SAFE_ENV.items():
        monkeypatch.setenv(name, value)


@pytest.mark.parametrize("raw", [None, "", "v1", "V2", " v2 ", "true"])
def test_backend_version_defaults_strictly_to_v1(raw):
    assert resolve_backend_version(raw) == "v1"


def test_exact_v2_is_the_only_opt_in():
    assert resolve_backend_version("v2") == "v2"


def test_safe_local_v2_profile_is_accepted(monkeypatch):
    apply_safe_env(monkeypatch)
    settings = deployment_settings()
    assert settings.backend_version == "v2"
    assert settings.environment == "capstone_local"
    assert settings.queue_owner == "local_capstone_v2"
    assert settings.worker_id == "agent-k-v2-capstone-local-1"


def test_safe_vps_v2_profile_is_accepted(monkeypatch):
    for name, value in VPS_ENV.items():
        monkeypatch.setenv(name, value)

    settings = deployment_settings()

    assert settings.backend_version == "v2"
    assert settings.environment == "capstone_vps"
    assert settings.queue_owner == "vps_capstone_v2"
    assert settings.worker_id == "agent-k-v2-capstone-vps-1"


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("AGENT_K_VERSION", "v1"),
        ("AGENT_K_VERSION", " v2 "),
        ("IREPORT_ENV", "capstone_shared"),
        ("IREPORT_ENV", "production"),
        ("AGENT_K_QUEUE_OWNER", "local_capstone"),
        ("AGENT_K_QUEUE_WRITES_ENABLED", "1"),
        ("AGENT_K_SCHEDULER_ENABLED", "1"),
        ("AI_WORKER_PULL_MODE", "1"),
        ("AI_WORKER_ID", "agent-k-mimo-1"),
    ],
)
def test_unsafe_or_v1_cloud_profile_is_rejected(monkeypatch, name, value):
    apply_safe_env(monkeypatch)
    monkeypatch.setenv(name, value)
    with pytest.raises(MissingConfigError):
        deployment_settings()


def test_worker_id_cannot_overlap_declared_cloud_ids(monkeypatch):
    apply_safe_env(monkeypatch)
    monkeypatch.setenv(
        "AGENT_K_CLOUD_WORKER_IDS", "agent-k-v2-capstone-local-1,agent-k-mimo-1"
    )
    with pytest.raises(MissingConfigError, match="overlaps"):
        deployment_settings()


def test_real_worker_preflight_requires_provider_keys_and_existing_artifacts():
    with pytest.raises(RuntimeError, match="GEMINI"):
        validate_real_worker_settings(WorkerSettings())
    with pytest.raises(RuntimeError, match="artifact"):
        validate_real_worker_settings(WorkerSettings(mimo_api_key="m", gemini_api_key="g", siglip_mlp_head_path="C:/agent-k-missing/head.pt"))
    assert validate_real_worker_settings(WorkerSettings(gemini_api_key="g")).gemini_api_key == "g"


def test_real_worker_preflight_rejects_lora_with_mlp():
    with pytest.raises(RuntimeError, match="cannot be combined"):
        validate_real_worker_settings(
            WorkerSettings(
                mimo_api_key="m",
                gemini_api_key="g",
                siglip_lora_adapter_path="adapter",
                siglip_mlp_head_path="head.pt",
            )
        )


def test_real_worker_preflight_rejects_lora_with_frozen_embedding_context_head():
    with pytest.raises(RuntimeError, match="SIGLIP_CONTEXT_HEAD_PATH requires frozen base embeddings"):
        validate_real_worker_settings(
            WorkerSettings(
                mimo_api_key="m",
                gemini_api_key="g",
                siglip_lora_adapter_path="adapter",
                siglip_context_head_path="context-head.pt",
            )
        )
