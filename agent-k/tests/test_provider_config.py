import json

from agent_k_workers.contracts import WorkerSettings


def test_provider_profile_loads_models_artifacts_and_env_secrets(tmp_path, monkeypatch):
    profile = tmp_path / "providers.json"
    profile.write_text(json.dumps({
        "mimo": {
            "model": "mimo-test-model",
            "api_key": "${TEST_MIMO_KEY}",
            "timeout_seconds": 75,
        },
        "gemini": {
            "base_url": "https://gemini.example.test",
            "model": "gemini-test-model",
            "api_key": "${TEST_GEMINI_KEY}",
            "max_media": 6,
        },
        "siglip": {
            "model_name": "/models/siglip2",
            "processor_path": "C:/models/processor",
            "lora_adapter_path": "C:/models/lora",
            "calibration_path": "C:/models/calibration.json",
            "mlp_head_path": "C:/models/head.pt",
            "context_head_path": "C:/models/context/auxiliary_head.pt",
            "context_cue_threshold": 0.65,
            "confidence_threshold": 0.61,
            "margin_threshold": 0.19,
            "device": "cpu",
        },
        "media": {
            "allowed_hosts": ["*.supabase.co", "media.example.test"],
        },
    }), encoding="utf-8")
    monkeypatch.setenv("AGENT_K_PROVIDER_CONFIG", str(profile))
    monkeypatch.setenv("TEST_MIMO_KEY", "mimo-secret")
    monkeypatch.setenv("TEST_GEMINI_KEY", "gemini-secret")

    settings = WorkerSettings.from_env()

    assert settings.mimo_model == "mimo-test-model"
    assert settings.mimo_api_key == "mimo-secret"
    assert settings.reasoning_timeout_seconds == 75
    assert settings.gemini_model == "gemini-test-model"
    assert settings.gemini_base_url == "https://gemini.example.test"
    assert settings.gemini_api_key == "gemini-secret"
    assert settings.gemini_max_media == 6
    assert settings.siglip_mlp_head_path == "C:/models/head.pt"
    assert settings.siglip_context_head_path == "C:/models/context/auxiliary_head.pt"
    assert settings.siglip_context_cue_threshold == 0.65
    assert settings.siglip_model_name == "/models/siglip2"
    assert settings.siglip_device == "cpu"
    assert settings.siglip_confidence_threshold == 0.61
    assert settings.siglip_margin_threshold == 0.19
    assert settings.media_allowed_hosts == ("*.supabase.co", "media.example.test")


def test_environment_overrides_provider_profile(tmp_path, monkeypatch):
    profile = tmp_path / "providers.json"
    profile.write_text(json.dumps({
        "mimo": {"model": "profile-model"},
        "gemini": {"model": "profile-gemini"},
    }), encoding="utf-8")
    monkeypatch.setenv("AGENT_K_PROVIDER_CONFIG", str(profile))
    monkeypatch.setenv("MIMO_MODEL", "environment-model")
    monkeypatch.setenv("SIGLIP_CONFIDENCE_THRESHOLD", "0.72")

    settings = WorkerSettings.from_env()

    assert settings.mimo_model == "environment-model"
    assert settings.gemini_model == "profile-gemini"
    assert settings.siglip_confidence_threshold == 0.72


def test_missing_provider_profile_fails_clearly(monkeypatch, tmp_path):
    monkeypatch.setenv("AGENT_K_PROVIDER_CONFIG", str(tmp_path / "missing.json"))

    try:
        WorkerSettings.from_env()
    except RuntimeError as exc:
        assert "provider config file does not exist" in str(exc)
    else:
        raise AssertionError("missing provider config should fail")
