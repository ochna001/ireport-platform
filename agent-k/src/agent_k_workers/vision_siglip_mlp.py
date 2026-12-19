"""SigLIP2 + trained MLP local vision evidence adapter.

Reuses existing artifacts from the reference project through configuration only
(no files are copied or overwritten here):

- Base model: ``google/siglip2-base-patch16-384``
- LoRA adapter: reference ``version1.1/models/siglip2_7class/lora_adapter``
- Calibration: reference ``version1.1/config/calibration/siglip2_7class.json``
- Trained head: reference ``version1.1/models/siglip2_supervised_head_5th/mlp_head.pt``

The heavy model loads lazily on first ``analyze``. Importing this module and
running unit tests never downloads models or requires GPU memory.
"""

from __future__ import annotations

import time
from io import BytesIO
from pathlib import Path
from typing import Any, Callable, Protocol

from ._transport import default_http_get

from ._class_map import CLASS_TO_AGENCY
from .contracts import (
    IncidentTypeSignal,
    MediaReference,
    ProviderMetadata,
    SigLIPEvidence,
    SigLIPObservation,
    UncertaintyReason,
    VisionWorkerRequest,
    VisionWorkerResult,
    WorkerFact,
    WorkerSettings,
)
from .errors import ProviderError, UnsupportedMediaError

SOURCE = "siglip2_frozen_mlp_5th"
FALLBACK_ARTIFACT_VERSION = "siglip2_supervised_head_5th"


class SigLIPBackend(Protocol):
    """Backend boundary so tests never touch torch/transformers."""

    def classify(
        self, image_path: str | None, image_bytes: bytes | None
    ) -> dict[str, Any]:
        """Return a result dict shaped like the torch backend below."""


class _TorchSigLIPBackend:
    """Real backend. Everything heavy is imported lazily inside ``_load``."""

    def __init__(self, settings: WorkerSettings) -> None:
        self.settings = settings
        self._processor = None
        self._model = None
        self._head = None
        self._context_head = None
        self._context_labels: list[str] = []
        self._context_artifact_version = ""
        self._labels: list[str] = []
        self._head_dim = 0
        self._artifact_version = FALLBACK_ARTIFACT_VERSION
        self._device = None

    def _load(self) -> None:
        if self._model is not None:
            return
        import torch  # noqa: PLC0415  (lazy: requires GPU/local RAM)
        from transformers import AutoProcessor, SiglipVisionModel  # noqa: PLC0415

        device_name = self.settings.siglip_device or (
            "cuda" if torch.cuda.is_available() else "cpu"
        )
        self._device = torch.device(device_name)
        processor_path = self.settings.siglip_processor_path or self.settings.siglip_model_name
        self._processor = AutoProcessor.from_pretrained(processor_path)
        # The saved adapter was trained against ``SiglipVisionModel`` directly
        # (its checkpoint keys start at ``base_model.model.encoder``). Loading it
        # onto the combined text+vision SiglipModel silently leaves every LoRA
        # key unmatched, so use the same vision-only base class as training.
        self._model = SiglipVisionModel.from_pretrained(self.settings.siglip_model_name)
        lora_path = self.settings.siglip_lora_adapter_path
        if lora_path:
            if self.settings.siglip_context_head_path:
                raise ValueError("SIGLIP_CONTEXT_HEAD_PATH requires frozen base embeddings without a LoRA adapter")
            from peft import PeftModel  # noqa: PLC0415

            self._model = PeftModel.from_pretrained(self._model, lora_path)
        self._model.to(self._device).eval()

        head_path = self.settings.siglip_mlp_head_path
        if head_path:
            self._load_head(head_path)
            self._artifact_version = (
                Path(head_path).parent.name or FALLBACK_ARTIFACT_VERSION
            )
        context_path = self.settings.siglip_context_head_path
        if context_path:
            self._context_head, self._context_labels, context_dim = self._load_checkpoint_head(context_path)
            if context_dim != getattr(self._head, "_agent_k_embedding_dim", context_dim):
                raise ValueError("SigLIP incident and context heads use different embedding dimensions")
            self._context_artifact_version = Path(context_path).parent.name or "experimental_context_head"
        if not head_path:
            # LoRA zero-shot classification is intentionally out of scope for
            # this adapter; the trained MLP head is the classification path.
            self._head = None
            self._labels = []
            self._artifact_version = self._context_artifact_version or "lora_zero_shot_unsupported"

    def _load_head(self, head_path: str) -> None:
        head, labels, dim = self._load_checkpoint_head(head_path)
        self._head = head
        self._labels = labels
        self._head_dim = dim

    def _load_checkpoint_head(self, head_path: str):
        import torch  # noqa: PLC0415
        import torch.nn as nn  # noqa: PLC0415

        class _Head(nn.Module):
            """Match the frozen checkpoint's ``net.*`` state-dict namespace."""

            def __init__(self, dim: int, classes: int):
                super().__init__()
                self.net = nn.Sequential(
                    nn.LayerNorm(dim),
                    nn.Linear(dim, 512),
                    nn.GELU(),
                    nn.Dropout(0.3),
                    nn.Linear(512, classes),
                )

            def forward(self, values):
                return self.net(values)

        path = Path(head_path)
        if not path.is_file():
            raise FileNotFoundError(f"Supervised head not found: {head_path}")
        try:
            checkpoint = torch.load(path, map_location="cpu", weights_only=True)
        except TypeError:
            checkpoint = torch.load(path, map_location="cpu")
        labels = list(checkpoint["labels"])
        state = checkpoint["state_dict"]
        dim = int(checkpoint["embedding_dim"])
        classes = len(labels)
        head = _Head(dim, classes)
        head.load_state_dict(state)
        head.to(self._device).eval()
        head._agent_k_embedding_dim = dim
        return head, labels, dim

    def classify(
        self, image_path: str | None, image_bytes: bytes | None
    ) -> dict[str, Any]:
        import torch  # noqa: PLC0415
        from PIL import Image  # noqa: PLC0415

        self._load()
        if self._head is None and self._context_head is None:
            return {
                "label": None,
                "top_label": None,
                "confidence": 0.0,
                "margin": 0.0,
                "accepted": False,
                "scores": {},
                "source": SOURCE,
                "artifact_version": self._artifact_version,
                "requires_human_review": True,
                "reason": "lora_zero_shot_classification_not_implemented",
            }
        try:
            if image_bytes is not None:
                image = Image.open(BytesIO(image_bytes)).convert("RGB")
            elif image_path:
                image = Image.open(image_path).convert("RGB")
            else:
                return _empty_backend("missing_image_source")
        except Exception as exc:  # noqa: BLE001 - decode failures are uncertain
            return _empty_backend(f"image_decode_failed: {exc}")

        inputs = self._processor(images=image, return_tensors="pt")
        for key, value in inputs.items():
            inputs[key] = value.to(self._device)

        with torch.no_grad():
            if hasattr(self._model, "get_image_features"):
                features = self._model.get_image_features(pixel_values=inputs["pixel_values"])
            else:
                features = self._model(pixel_values=inputs["pixel_values"])
            if torch.is_tensor(features):
                features = features
            elif getattr(features, "pooler_output", None) is not None:
                features = features.pooler_output
            elif getattr(features, "last_hidden_state", None) is not None:
                features = features.last_hidden_state[:, 0]
            features = torch.nn.functional.normalize(features.float(), dim=-1)
            if self._head is not None:
                logits = self._head(features)
                probabilities = torch.softmax(logits.float(), dim=-1)[0]
            else:
                probabilities = None
            context_scores = {}
            if self._context_head is not None:
                cue_probabilities = self._context_head(features).sigmoid()[0]
                context_scores = {
                    label: float(cue_probabilities[index])
                    for index, label in enumerate(self._context_labels)
                }

        ordered = sorted(
            ((label, float(probabilities[index])) for index, label in enumerate(self._labels)),
            key=lambda item: item[1], reverse=True,
        ) if probabilities is not None else []
        top_label, top_probability = ordered[0] if ordered else (None, 0.0)
        second_probability = ordered[1][1] if len(ordered) > 1 else 0.0
        margin = top_probability - second_probability
        accepted = bool(ordered) and (
            top_probability >= self.settings.siglip_confidence_threshold
            and margin >= self.settings.siglip_margin_threshold
        )
        return {
            "label": top_label if accepted else None,
            "top_label": top_label,
            "confidence": round(top_probability, 6),
            "margin": round(margin, 6),
            "accepted": accepted,
            "scores": {label: round(score, 6) for label, score in ordered},
            "source": SOURCE,
            "artifact_version": self._artifact_version,
            "context_scores": context_scores,
            "context_artifact_version": self._context_artifact_version or None,
            "requires_human_review": not accepted,
            "reason": None if accepted else "confidence_or_margin_below_threshold",
        }


def _empty_backend(reason: str) -> dict[str, Any]:
    return {
        "label": None,
        "top_label": None,
        "confidence": 0.0,
        "margin": 0.0,
        "accepted": False,
        "scores": {},
        "source": SOURCE,
        "artifact_version": FALLBACK_ARTIFACT_VERSION,
        "requires_human_review": True,
        "reason": reason,
    }


class SigLIPMLPVisionWorker:
    """Fast local vision evidence worker. Heavy backend loads lazily."""

    def __init__(
        self,
        settings: WorkerSettings | None = None,
        *,
        backend: SigLIPBackend | None = None,
        http_get: Callable[[str, dict[str, str] | None, int], bytes] | None = None,
    ) -> None:
        self.settings = settings or WorkerSettings()
        self.backend = backend
        self.http_get = http_get or default_http_get
        self._lazy_backend: _TorchSigLIPBackend | None = None

    def warm_up(self) -> None:
        if self.backend is None:
            self._get_lazy_backend()._load()

    def analyze(self, request: VisionWorkerRequest) -> SigLIPEvidence:
        started = time.monotonic()
        if not request.media:
            return self._uncertain(started, "unsupported_media", "no media references supplied")
        backend = self.backend or self._get_lazy_backend()
        observations: list[SigLIPObservation] = []
        for media in request.media:
            try:
                data = self._resolve_bytes(media)
            except (UnsupportedMediaError, ProviderError) as exc:
                observations.append(
                    _failed_observation(
                        media.media_id,
                        str(exc),
                        model_name=self.settings.siglip_model_name,
                    )
                )
                continue
            result = backend.classify(media.media_path, data)
            observations.append(
                _observation_from_backend(
                    result,
                    media.media_id,
                    model_name=self.settings.siglip_model_name,
                    context_cue_threshold=self.settings.siglip_context_cue_threshold,
                )
            )
        if not observations:
            return self._uncertain(
                started, "unsupported_media", "none of the media references could be read"
            )
        best = max(observations, key=lambda item: item.confidence)
        return _aggregate_evidence(best, tuple(observations))

    def _get_lazy_backend(self) -> _TorchSigLIPBackend:
        if self._lazy_backend is None:
            self._lazy_backend = _TorchSigLIPBackend(self.settings)
        return self._lazy_backend

    def _resolve_bytes(self, media: MediaReference) -> bytes:
        if media.media_path:
            try:
                return Path(media.media_path).read_bytes()
            except OSError as exc:
                raise UnsupportedMediaError(f"cannot read media {media.media_id}: {exc}") from exc
        if media.media_url:
            if self.http_get is default_http_get:
                return self.http_get(
                    media.media_url,
                    None,
                    self.settings.gemini_timeout_seconds,
                    allowed_hosts=self.settings.media_allowed_hosts,
                    max_bytes=self.settings.media_max_download_bytes,
                )
            return self.http_get(
                media.media_url, None, self.settings.gemini_timeout_seconds
            )
        raise UnsupportedMediaError(f"media {media.media_id} has no local path source")

    def _uncertain(self, started: float, code: str, reason: str) -> SigLIPEvidence:
        return SigLIPEvidence(
            accepted=False,
            label=None,
            top_label=None,
            confidence=0.0,
            margin=0.0,
            scores={},
            source=SOURCE,
            artifact_version=FALLBACK_ARTIFACT_VERSION,
            requires_human_review=True,
            reason=reason,
            observations=(),
        )


def _observation_from_backend(
    result: dict[str, Any], media_id: str, *, model_name: str,
    context_cue_threshold: float = 0.6,
) -> SigLIPObservation:
    scores = {
        str(key): float(value) for key, value in (result.get("scores") or {}).items()
    }
    accepted = bool(result.get("accepted", False))
    label = result.get("label") or None
    top_label = result.get("top_label") or None
    artifact_version = str(result.get("artifact_version") or FALLBACK_ARTIFACT_VERSION)
    provider = ProviderMetadata(
        provider="siglip2_mlp",
        model=model_name,
        source_version=artifact_version,
    )
    uncertainty = ()
    if not accepted:
        uncertainty = (
            UncertaintyReason(
                code="low_margin" if top_label is not None else "unsupported_media",
                reason=str(result.get("reason") or "low confidence or margin"),
            ),
        )
    context_scores = {
        str(key): float(value)
        for key, value in (result.get("context_scores") or {}).items()
    }
    context_facts = ()
    staged_score = context_scores.get("staged_or_prop_cues", 0.0)
    if staged_score >= context_cue_threshold:
        context_version = str(result.get("context_artifact_version") or "experimental_context_head")
        context_facts = (WorkerFact(
            key="verification_staged_scene",
            value=(
                f"An experimental visual-cue head scored possible staging, drill, or prop cues "
                f"at {staged_score:.2f} (threshold {context_cue_threshold:.2f}; {context_version}). "
                "This score is an uncalibrated review cue, not proof that the report is false."
            ),
            source_type="siglip2_auxiliary_head",
            source_id=media_id,
            confidence_band="low",
        ),)
    return SigLIPObservation(
        media_id=media_id,
        accepted=accepted,
        candidate_facts=context_facts,
        incident_type_signals=(
            IncidentTypeSignal(
                incident_type=label if accepted else None,
                confidence=float(result.get("confidence", 0.0)),
                source=str(result.get("source") or SOURCE),
                uncertain=not accepted,
            ),
        ),
        image_quality="clear" if accepted else "unclear",
        uncertainty_reasons=uncertainty,
        provider_provenance=(provider,),
        provider=provider,
        label=label,
        top_label=top_label,
        confidence=float(result.get("confidence", 0.0)),
        margin=float(result.get("margin", 0.0)),
        scores=scores,
        source=str(result.get("source") or SOURCE),
        artifact_version=artifact_version,
        requires_human_review=bool(result.get("requires_human_review", True)),
        reason=result.get("reason"),
    )


def _failed_observation(
    media_id: str, reason: str, *, model_name: str
) -> SigLIPObservation:
    provider = ProviderMetadata(provider="siglip2_mlp", model=model_name)
    return SigLIPObservation(
        media_id=media_id,
        accepted=False,
        image_quality="unsupported",
        uncertainty_reasons=(
            UncertaintyReason(code="unsupported_media", reason=reason),
        ),
        provider_provenance=(provider,),
        provider=provider,
        confidence=0.0,
        margin=0.0,
        source=SOURCE,
        artifact_version=FALLBACK_ARTIFACT_VERSION,
        requires_human_review=True,
        reason=reason,
    )


def _aggregate_evidence(
    best: SigLIPObservation, observations: tuple[SigLIPObservation, ...]
) -> SigLIPEvidence:
    return SigLIPEvidence(
        accepted=best.accepted,
        label=best.label,
        top_label=best.top_label,
        confidence=best.confidence,
        margin=best.margin,
        scores=best.scores,
        source=best.source,
        artifact_version=best.artifact_version,
        requires_human_review=best.requires_human_review,
        reason=best.reason,
        observations=observations,
    )


def siglip_to_vision_result(
    evidence: SigLIPEvidence,
    request: VisionWorkerRequest,
    settings: WorkerSettings | None = None,
) -> VisionWorkerResult:
    """Map local SigLIP evidence into the typed vision result.

    Never maps uncertain/unknown output to an agency, and never escalates the
    normal/non-emergency class into an incident.
    """
    settings = settings or WorkerSettings()
    observations = evidence.observations or (
        SigLIPObservation(
            media_id=request.media[0].media_id,
            accepted=evidence.accepted,
            label=evidence.label,
            top_label=evidence.top_label,
            confidence=evidence.confidence,
            margin=evidence.margin,
            scores=evidence.scores,
            source=evidence.source,
            artifact_version=evidence.artifact_version,
            requires_human_review=evidence.requires_human_review,
            reason=evidence.reason,
        ),
    )
    signals = [
        IncidentTypeSignal(
            incident_type=observation.label if observation.accepted else None,
            confidence=observation.confidence,
            source=observation.source,
            uncertain=not observation.accepted,
        )
        for observation in observations
        if observation.label is not None or observation.top_label is not None
    ]
    agency = None
    if evidence.accepted and evidence.label is not None:
        agency = CLASS_TO_AGENCY.get(evidence.label)
    facts = tuple(
        WorkerFact(
            key="observed_hazard",
            value=f"{observation.top_label or 'unknown'} scene",
            source_type="siglip2_mlp",
            source_id=observation.media_id,
            confidence_band=_band(observation.confidence),
        )
        for observation in observations
        if observation.accepted and observation.label is not None
    )
    photo_observations = tuple(
        _with_siglip_provenance(observation, settings) for observation in observations
    )
    return VisionWorkerResult(
        schema_version="1.0",
        accepted=evidence.accepted,
        candidate_facts=facts,
        incident_type_signals=tuple(signals),
        image_quality="clear" if evidence.accepted else "unclear",
        recommended_agency=agency,
        uncertainty_reasons=(
            tuple(
                UncertaintyReason(
                    code=_observation_uncertainty_code(observation),
                    reason=f"{observation.media_id}: {observation.reason or 'low confidence/margin'}",
                )
                for observation in observations
                if not observation.accepted
            )
        ),
        photo_observations=photo_observations,
        provider=ProviderMetadata(
            provider="siglip2_mlp",
            model=settings.siglip_model_name,
            source_version=evidence.artifact_version,
            latency_ms=None,
            retry_count=0,
        ),
    )


def _with_siglip_provenance(
    observation: SigLIPObservation, settings: WorkerSettings
) -> SigLIPObservation:
    """Upgrade historical SigLIP observation fixtures with generic provenance."""
    provider = observation.provider or ProviderMetadata(
        provider="siglip2_mlp",
        model=settings.siglip_model_name,
        source_version=observation.artifact_version,
    )
    provenance = observation.provider_provenance or (provider,)
    signals = observation.incident_type_signals
    if not signals and (observation.label is not None or observation.top_label is not None):
        signals = (
            IncidentTypeSignal(
                incident_type=observation.label if observation.accepted else None,
                confidence=observation.confidence,
                source=observation.source,
                uncertain=not observation.accepted,
            ),
        )
    uncertainty = observation.uncertainty_reasons
    if not observation.accepted and not uncertainty:
        uncertainty = (
            UncertaintyReason(
                code="low_margin" if observation.top_label is not None else "unsupported_media",
                reason=observation.reason or "low confidence or margin",
            ),
        )
    return observation.model_copy(
        update={
            "provider": provider,
            "provider_provenance": provenance,
            "incident_type_signals": signals,
            "image_quality": (
                "clear"
                if observation.accepted and observation.image_quality == "unknown"
                else observation.image_quality
            ),
            "uncertainty_reasons": uncertainty,
        }
    )


def _observation_uncertainty_code(
    observation: SigLIPObservation,
) -> str:
    if observation.top_label is None:
        return "unsupported_media"
    return "low_margin"


def _band(confidence: float) -> str:
    if confidence >= 0.8:
        return "high"
    if confidence >= 0.6:
        return "medium"
    return "low"
