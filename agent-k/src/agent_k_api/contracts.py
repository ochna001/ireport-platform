"""Strict request contracts for the Phase 4 resident-facing HTTP routes.

These are transport-only payloads. They deliberately carry **no** owner field:
the resident owner is always derived server-side from the validated resident
access token, never from the request body. They also carry no status, agency,
assignment, or notification field, so no caller (and no model) can smuggle an
authoritative command through an append.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import AwareDatetime, Field, model_validator

from agent_k_core.media_provenance import GalleryUploadReason, PhotoSource
from agent_k_core.models import ContractModel, NonEmptyStr


class PhotoAttachmentProvenance(ContractModel):
    photo_source: PhotoSource
    captured_at: AwareDatetime | None = None
    gallery_upload_reason: GalleryUploadReason | None = None

    @model_validator(mode="after")
    def check_gallery_reason(self):
        if (self.photo_source == "gallery") != (self.gallery_upload_reason is not None):
            raise ValueError("gallery photos require a gallery upload reason")
        return self


class IncidentMediaReviewRequest(ContractModel):
    media_urls: tuple[NonEmptyStr, ...] = Field(min_length=1, max_length=4)
    acknowledge: bool = False
    photo_provenance_by_url: dict[NonEmptyStr, PhotoAttachmentProvenance] = Field(default_factory=dict, max_length=4)

    @model_validator(mode="after")
    def check_photo_urls(self):
        if not self.photo_provenance_by_url.keys() <= set(self.media_urls):
            raise ValueError("photo provenance must belong to an attachment")
        if self.acknowledge and self.photo_provenance_by_url:
            raise ValueError("supply photo provenance when requesting the review")
        return self


class AppendEvidenceRequest(ContractModel):
    """Body for appending resident evidence to an already-accepted incident.

    ``operation_key`` is the durable append idempotency key chosen by the client
    for this one append. Replaying the same key returns the same update instead
    of creating a second one.
    """

    operation_key: NonEmptyStr
    update_text: str = Field(min_length=1, max_length=4000)


class AppendCorrectionRequest(ContractModel):
    """Body for appending a resident correction. Append-only; never overwrites."""

    operation_key: NonEmptyStr
    update_text: str = Field(min_length=1, max_length=4000)


class ResidentDeviceLocation(ContractModel):
    latitude: float = Field(ge=-90, le=90, allow_inf_nan=False)
    longitude: float = Field(ge=-180, le=180, allow_inf_nan=False)
    address: str | None = Field(default=None, max_length=1000)


class ResidentHelpRequest(ContractModel):
    """A conversational resident question that must not create a report scope."""

    text: str = Field(min_length=1, max_length=2000)
    resident_location: ResidentDeviceLocation | None = None


class TranscriptMessageInput(ContractModel):
    message_id: NonEmptyStr = Field(max_length=120)
    role: Literal["resident", "assistant"]
    content: str = Field(min_length=1, max_length=12000)
    created_at: datetime


class IncidentTranscriptUploadRequest(ContractModel):
    """Opt-in transcript upload for the legacy resident chat path."""

    consent: bool
    messages: tuple[TranscriptMessageInput, ...] = Field(min_length=1, max_length=100)


__all__ = [
    "AppendCorrectionRequest",
    "AppendEvidenceRequest",
    "IncidentTranscriptUploadRequest",
    "ResidentHelpRequest",
    "TranscriptMessageInput",
]
