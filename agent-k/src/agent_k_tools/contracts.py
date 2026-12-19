"""Strict typed contracts for the Phase 3 authoritative tools.

These models mirror the deployed shared-Supabase ``public.incidents`` contract
(see the Phase 3 implementation record for the authoritative DDL comparison).
They are frozen, strict, and reject unknown fields so an untrusted model or a
malformed client payload can never smuggle a command, a status mutation, or a
stray column into an authoritative write.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from agent_k_core.models import (
    ContractModel,
    IncidentAssessment,
    NonEmptyStr,
    VisionPhotoObservation,
)


class PersistedAssessment(ContractModel):
    """Canonical, versioned Agent K assessment retained with an incident.

    This is the durable box for Stage 7: the complete incident intelligence
    (conclusion, reasoning, per-photo evidence, verification flags, provider
    provenance) survives the coordinator session and can be read by the admin
    and responder surfaces. It is advisory evidence, never an authoritative
    assignment.

    A fresh incident carries version ``1``.  A later re-assessment (for example
    the admin reanalysis writer, which shares ``incident_triage_assessments``)
    writes a higher version and marks older versions superseded.
    """

    incident_id: NonEmptyStr
    assessment_version: int = Field(ge=1, default=1)
    created_at: datetime | None = None
    is_current: bool = True
    assessment: IncidentAssessment | None = None
    photo_observations: tuple[VisionPhotoObservation, ...] = ()


class SubmitReportInput(ContractModel):
    """Payload required to persist a canonical authoritative incident row.

    Mirrors the fast-report contract used by the resident app
    (``app/fast-report-summary.tsx``): ``agency_type='unknown'``,
    ``status='ai_routing'``, ``is_fast_report=true``, and the row is inserted with
    conflict-ignore on ``idempotency_key`` so a replayed submission never creates a
    duplicate and never overwrites the accepted report.

    ``reporter_id`` carries the server-derived resident owner. It is never taken
    from an untrusted client field; the transport/resolution layer binds it from
    the authenticated request identity before the tool persists anything.
    """

    idempotency_key: NonEmptyStr
    conversation_id: NonEmptyStr
    report_scope_id: NonEmptyStr
    reporter_id: NonEmptyStr
    reporter_name: str = Field(min_length=2, max_length=100)
    reporter_age: int = Field(ge=13, le=120)
    reporter_phone: str | None = None
    reporter_latitude: float | None = None
    reporter_longitude: float | None = None
    report_context: dict = Field(default_factory=dict)
    description: str = Field(min_length=10, max_length=4000)
    latitude: float | None = Field(default=None, ge=4, le=22)
    longitude: float | None = Field(default=None, ge=116, le=127)
    location_address: str | None = None
    media_urls: tuple[str, ...] = Field(default=(), max_length=10)
    classification: str | None = None
    created_at: datetime
    # Agent K's complete advisory output at submit time. The repository wraps
    # these into a versioned :class:`PersistedAssessment` when it writes.
    assessment: IncidentAssessment | None = None
    photo_observations: tuple[VisionPhotoObservation, ...] = ()

    @field_validator("description", "reporter_name")
    @classmethod
    def require_trimmed_length(cls, value: str, info) -> str:
        minimum = 10 if info.field_name == "description" else 2
        if len(value.strip()) < minimum:
            raise ValueError("report field is too short")
        return value


class SubmitReportResult(ContractModel):
    """Canonical receipt for a confirmed submission."""

    incident_id: NonEmptyStr
    incident_reference: NonEmptyStr
    created: bool = True
    accepted_at: datetime


class StatusLookupInput(ContractModel):
    """Look up authoritative status by incident reference or id.

    ``owner_id`` is the server-derived resident owner. When supplied, the
    repository filters by both the canonical identifier and ``reporter_id`` so a
    wrong-owner lookup is indistinguishable from a missing incident.
    """

    incident_reference: str | None = None
    incident_id: str | None = None
    owner_id: NonEmptyStr

    @model_validator(mode="after")
    def require_one_identifier(self) -> "StatusLookupInput":
        if not self.incident_reference and not self.incident_id:
            raise ValueError("status lookup requires incident_reference or incident_id")
        return self


class StatusLookupResult(ContractModel):
    incident_id: NonEmptyStr
    incident_reference: NonEmptyStr
    status: NonEmptyStr
    agency_type: str | None = None
    ai_status: str | None = None
    created_at: datetime
    updated_at: datetime | None = None


UpdateType = Literal["attachment", "correction"]
UpdateSource = Literal["citizen", "agency", "system"]


class AppendUpdate(ContractModel):
    """One append-only row in ``public.incident_updates``.

    Evidence and corrections are append-only: the target ``incident_id`` must
    already exist (never created here) and the row is never overwritten.

    ``owner_id`` is the server-derived resident owner. When supplied, the
    repository verifies the target incident is owned by that owner before
    appending, so a wrong-owner append is indistinguishable from a missing
    incident. ``operation_key`` is the authoritative update idempotency key;
    replaying the same operation key derives the same deterministic update id and
    returns the existing row with ``created=False`` instead of inserting a
    duplicate.
    """

    incident_id: NonEmptyStr
    update_type: UpdateType
    update_text: str = Field(min_length=1, max_length=4000)
    source: UpdateSource = "citizen"
    visible_to_reporter: bool = True
    owner_id: NonEmptyStr
    operation_key: NonEmptyStr
    created_at: datetime


class AppendResult(ContractModel):
    update_id: NonEmptyStr
    incident_id: NonEmptyStr
    appended_at: datetime
    created: bool = True


class IncidentNotFoundError(RuntimeError):
    """Raised when an append targets an incident that does not exist."""
