"""Load the configured local SigLIP2, LoRA adapter, and trained MLP head.

This is a startup/readiness check only. It does not call Gemini/Mimo, upload an
image, or write to Supabase.
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path

from agent_k_api.workers_adapter import validate_real_worker_settings
from agent_k_workers.contracts import WorkerSettings
from agent_k_workers.vision_siglip_mlp import _TorchSigLIPBackend


ROOT = Path(__file__).resolve().parents[1]


def load_env(path: Path) -> None:
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        name = name.strip()
        value = value.strip().strip('"')
        if name and name not in os.environ:
            os.environ[name] = value


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--image", type=Path)
    args = parser.parse_args()
    load_env(ROOT / ".env")
    local_profile = ROOT / "config" / "providers.local.json"
    if not os.environ.get("AGENT_K_PROVIDER_CONFIG") and local_profile.is_file():
        os.environ["AGENT_K_PROVIDER_CONFIG"] = str(local_profile)
    settings = validate_real_worker_settings(WorkerSettings.from_env())
    backend = _TorchSigLIPBackend(settings)
    backend._load()
    if backend._head is None or not backend._labels:
        raise RuntimeError("trained SigLIP MLP head did not load")
    if settings.siglip_lora_adapter_path and "Peft" not in type(backend._model).__name__:
        raise RuntimeError("configured SigLIP LoRA adapter did not load")
    print("SigLIP runtime ready")
    print(f"  device: {backend._device}")
    print(f"  labels: {len(backend._labels)}")
    print(f"  artifact: {backend._artifact_version}")
    print("  LoRA adapter: loaded")
    print("  trained MLP head: loaded")
    if args.image is not None:
        if not args.image.is_file():
            raise FileNotFoundError(args.image)
        result = backend.classify(str(args.image), None)
        print("  inference: completed")
        print(f"  top label: {result.get('top_label') or 'none'}")
        print(f"  accepted: {bool(result.get('accepted'))}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
