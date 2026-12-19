"""Authoritative Phase 3 tool entry points.

Only these functions may submit reports, look up authoritative status, or
append evidence/corrections. They enforce the report-integrity invariants from
``AGENTS.md``:

- A confirmed submission produces exactly one incident and one canonical
  receipt (DB-enforced idempotency on ``idempotency_key``).
- Evidence and corrections are append-only and never create or overwrite an
  incident.
- No tool changes status, assigns an agency/officer, creates a notification,
  rejects, or closes an incident.
"""

from __future__ import annotations

from .contracts import (
    AppendUpdate,
    IncidentNotFoundError,
    StatusLookupInput,
    StatusLookupResult,
    SubmitReportInput,
    SubmitReportResult,
)
from .repo import IncidentRepository


def submit_report(
    repo: IncidentRepository, input_: SubmitReportInput
) -> SubmitReportResult:
    """Persist exactly one authoritative incident and return its receipt.

    Idempotency is enforced by the repository on ``idempotency_key``: replaying
    the same confirmed submission returns the same incident rather than a
    duplicate.
    """
    return repo.submit_incident(input_)


def lookup_status(
    repo: IncidentRepository,
    *,
    incident_reference: str | None = None,
    incident_id: str | None = None,
    owner_id: str,
) -> StatusLookupResult | None:
    """Read authoritative status. Never mutates anything.

    ``owner_id`` is the server-derived resident owner. When supplied, the
    repository filters by both the canonical identifier and ``reporter_id`` so a
    wrong-owner lookup returns the same not-found outcome as a missing incident.
    """
    input_ = StatusLookupInput(
        incident_reference=incident_reference,
        incident_id=incident_id,
        owner_id=owner_id,
    )
    return repo.lookup_status(input_)


def append_evidence(
    repo: IncidentRepository,
    *,
    incident_id: str,
    update_text: str,
    operation_key: str,
    owner_id: str,
    source: str = "citizen",
    created_at,
) -> "object":
    """Append evidence to an existing incident.

    Requires a durable ``operation_key`` so replay derives the same update id and
    never duplicates. When ``owner_id`` is supplied the target incident must be
    owned by that owner. Raises ``IncidentNotFoundError`` when the target incident
    does not exist or is not owned by the caller.
    """
    return repo.append_update(
        AppendUpdate(
            incident_id=incident_id,
            update_type="attachment",
            update_text=update_text,
            source=source,
            visible_to_reporter=True,
            owner_id=owner_id,
            operation_key=operation_key,
            created_at=created_at,
        )
    )


def append_correction(
    repo: IncidentRepository,
    *,
    incident_id: str,
    update_text: str,
    operation_key: str,
    owner_id: str,
    source: str = "citizen",
    created_at,
) -> "object":
    """Append a correction to an existing incident. Append-only, never creates."""
    return repo.append_update(
        AppendUpdate(
            incident_id=incident_id,
            update_type="correction",
            update_text=update_text,
            source=source,
            visible_to_reporter=True,
            owner_id=owner_id,
            operation_key=operation_key,
            created_at=created_at,
        )
    )


__all__ = [
    "IncidentNotFoundError",
    "append_correction",
    "append_evidence",
    "lookup_status",
    "submit_report",
]
