"""Load and validate the configured real-worker runtime without serving traffic."""

from __future__ import annotations

from .workers_adapter import validate_real_worker_settings
from agent_k_workers.vision_siglip_mlp import _TorchSigLIPBackend


def main() -> int:
    settings = validate_real_worker_settings()
    if settings.siglip_lora_adapter_path is not None:
        raise RuntimeError("deployment preflight requires the frozen SigLIP backbone")
    if settings.siglip_calibration_path is not None:
        raise RuntimeError("deployment preflight requires uncalibrated MLP thresholds")

    backend = _TorchSigLIPBackend(settings)
    backend._load()
    if backend._head is None or backend._head_dim != 768 or len(backend._labels) != 7:
        raise RuntimeError("SigLIP MLP artifact shape is invalid")

    print("validated frozen SigLIP2 plus 7-class MLP topology")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
