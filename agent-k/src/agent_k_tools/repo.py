"""Repository boundary for the Phase 3 authoritative tools.

``IncidentRepository`` is the seam that keeps the tools deterministic in the
default test suite and real against the shared Supabase backend in the gated
live path. The fake repo below mirrors the *deployed* Supabase contract:

- ``public.incidents``: reference assigned as ``INC-<year>-<number:05d>``,
  ``status='ai_routing'``, ``agency_type='unknown'``, ``is_fast_report=true``.
- Idempotency is enforced on ``idempotency_key`` (partial unique index in the
  deployed DB; enforced here by the same rule: keyless rows are never deduped).
  Conflicting inserts resolve to *do nothing*, never to a merge, so an accepted
  report is never overwritten and its ``reporter_id`` is never reassigned.
- Evidence/corrections append to ``public.incident_updates`` only for an
  existing incident and are never overwritten.
"""

from __future__ import annotations

import hashlib
import logging
import math
from abc import ABC, abstractmethod
from datetime import datetime, timedelta, timezone
from uuid import uuid4

_logger = logging.getLogger(__name__)

from .contracts import (
    AppendResult,
    AppendUpdate,
    IncidentNotFoundError,
    PersistedAssessment,
    StatusLookupInput,
    StatusLookupResult,
    SubmitReportInput,
    SubmitReportResult,
)
from .related import (
    RelatedReportCandidate,
    RelatedReportMatch,
    RelatedReportQuery,
    rank_related_reports,
)


def _parse_dt(value: object, *, required: bool = False) -> datetime | None:
    """Parse an authoritative PostgREST timestamp as a tz-aware datetime.

    Missing, malformed, or timezone-naive values are rejected instead of being
    interpreted or replaced locally. Required authoritative timestamps raise a
    controlled repository error.
    """
    parsed: datetime | None = None
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str):
        text = value.strip()
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        try:
            parsed = datetime.fromisoformat(text)
        except ValueError:
            parsed = None
    if parsed is not None and parsed.tzinfo is None:
        parsed = None
    if required and parsed is None:
        raise RuntimeError("supabase returned an invalid authoritative timestamp")
    return parsed


def _update_id(incident_id: str, operation_key: str) -> int:
    """Derive an incident-scoped deterministic positive bigint update id.

    The deployed ``public.incident_updates.id`` primary key supplies the durable
    uniqueness rule without adding a speculative table or column. The incident id
    is part of the hash domain so independently generated operation keys cannot
    alias updates across reports, and it is length-prefixed so no pair of
    ``(incident_id, operation_key)`` values can produce the same hash input.
    Setting bit 62 keeps generated ids in the upper positive bigint range, away
    from the table's ordinary sequence values.
    """
    material = f"{len(incident_id)}:{incident_id}\0{operation_key}"
    digest = hashlib.sha256(material.encode("utf-8")).digest()
    return (int.from_bytes(digest[:8], "big") & ((1 << 62) - 1)) | (1 << 62)


def _same_update(existing: dict, input_: AppendUpdate) -> bool:
    """Return whether an existing row is the exact replay of an append command."""
    return (
        str(existing.get("incident_id")) == input_.incident_id
        and existing.get("update_type") == input_.update_type
        and existing.get("update_text") == input_.update_text
        and existing.get("source") == input_.source
        and existing.get("visible_to_reporter") is input_.visible_to_reporter
        and existing.get("author_id") == input_.owner_id
    )


def _same_incident(existing: dict, input_: SubmitReportInput) -> bool:
    """Return whether an existing row is the exact replay of a submit command.

    Compares the owner, the idempotency key, and the resident-authored content
    that a receipt speaks for. ``created_at`` is deliberately excluded because a
    legitimate offline sync replays the same confirmed report with a later effect
    timestamp, and the geographic columns are excluded because the database
    returns them as its own numeric types rather than the submitted floats.
    """
    return (
        existing.get("reporter_id") == input_.reporter_id
        and existing.get("idempotency_key") == input_.idempotency_key
        and existing.get("reporter_name") == input_.reporter_name
        and existing.get("reporter_age") == input_.reporter_age
        and existing.get("description") == input_.description
    )



class IncidentRepository(ABC):
    @abstractmethod
    def submit_incident(self, input_: SubmitReportInput) -> SubmitReportResult:
        """Persist exactly one incident per idempotency key."""

    @abstractmethod
    def lookup_status(self, input_: StatusLookupInput) -> StatusLookupResult | None:
        """Return authoritative status or None when not found."""

    @abstractmethod
    def append_update(self, input_: AppendUpdate) -> AppendResult:
        """Append one update; raise IncidentNotFoundError if the incident is missing."""

    def find_related_reports(
        self, query: RelatedReportQuery
    ) -> tuple[RelatedReportMatch, ...]:
        """Return advisory candidates; repositories may safely return none."""
        return ()

    def find_related_reports_for_incident(
        self, incident_id: str
    ) -> tuple[RelatedReportMatch, ...]:
        """Retrieve advisory candidates for an already accepted incident."""
        return ()

    def get_situational_db_context(
        self,
        *,
        latitude: float | None = None,
        longitude: float | None = None,
        location_address: str | None = None,
        report_time: datetime | None = None,
        exclude_incident_id: str | None = None,
        reporter_id: str | None = None,
    ) -> dict:
        """Return bounded area + reporter DB activity summary for contextual cross-checking."""
        return {}

    def get_incident_assessments(
        self, incident_id: str
    ) -> tuple[PersistedAssessment, ...]:
        """Return the canonical, versioned assessments for an incident.

        Older versions are superseded (``is_current=False``); at least the
        latest remains for audit and review. Friendly default for repositories
        that do not persist assessments.
        """
        return ()

    def get_incident_content(self, incident_id: str) -> dict | None:
        """Return the stored incident content (description + media URLs).

        Used by the resident append routes for advisory re-assessment after a
        resident appends evidence or a correction. Repositories that cannot
        satisfy the read return ``None`` and the re-analysis is skipped.
        """
        return None

    def persist_reassessment(
        self,
        incident_id: str,
        *,
        classification: str | None = None,
        assessment=None,
        photo_observations=(),
        created_at: datetime | None = None,
    ) -> None:
        """Record a newer versioned advisory assessment for an incident.

        Advisory-only and never authoritative. The default no-ops; repositories
        that persist assessments (fake + Supabase) version-and-supersede so a
        resident correction/evidence append leaves an audit trail.
        """
        return None


class FakeIncidentRepo(IncidentRepository):
    """Deterministic in-memory repository mirroring the deployed Supabase rules.

    Reference numbers increment per calendar year. Submitting with an existing
    idempotency key returns the same incident with ``created=False``. Updates
    are append-only and require an existing incident id.
    """

    def __init__(self) -> None:
        self._incidents: dict[str, dict] = {}
        self._by_key: dict[str, str] = {}
        self._counters: dict[int, int] = {}
        self._updates: dict[str, list[dict]] = {}
        self._update_by_id: dict[str, dict] = {}
        self._assessments: dict[str, list[PersistedAssessment]] = {}

    # -- private helpers ----------------------------------------------------

    def _next_reference(self, year: int) -> str:
        number = self._counters.get(year, 0) + 1
        self._counters[year] = number
        return f"INC-{year}-{number:05d}"

    # -- repository interface ------------------------------------------------

    def submit_incident(self, input_: SubmitReportInput) -> SubmitReportResult:
        if input_.idempotency_key in self._by_key:
            incident_id = self._by_key[input_.idempotency_key]
            row = self._incidents[incident_id]
            if not _same_incident(row, input_):
                raise RuntimeError("submission operation conflicts with an existing report")
            return SubmitReportResult(
                incident_id=incident_id,
                incident_reference=row["incident_reference"],
                created=False,
                accepted_at=row["created_at"],
            )
        incident_id = str(uuid4())
        reference = self._next_reference(input_.created_at.year)
        self._incidents[incident_id] = {
            "id": incident_id,
            "incident_reference": reference,
            "status": "ai_routing",
            "agency_type": "unknown",
            "ai_status": "pending",
            "is_fast_report": True,
            "reporter_id": input_.reporter_id,
            "reporter_name": input_.reporter_name,
            "reporter_age": input_.reporter_age,
            "reporter_phone": input_.reporter_phone,
            "reporter_latitude": input_.reporter_latitude,
            "reporter_longitude": input_.reporter_longitude,
            "report_context": input_.report_context,
            "description": input_.description,
            "latitude": input_.latitude,
            "longitude": input_.longitude,
            "location_address": input_.location_address,
            "media_urls": list(input_.media_urls),
            "classification": input_.classification,
            "idempotency_key": input_.idempotency_key,
            "created_at": input_.created_at,
            "updated_at": input_.created_at,
        }
        self._by_key[input_.idempotency_key] = incident_id
        self._persist_assessment(incident_id, input_)
        return SubmitReportResult(
            incident_id=incident_id,
            incident_reference=reference,
            created=True,
            accepted_at=input_.created_at,
        )

    def _annex_assessment(
        self,
        incident_id: str,
        *,
        created_at: datetime,
        assessment=None,
        photo_observations=(),
    ) -> None:
        """Append one canonical advisory snapshot, versioned and superseded.

        A fresh incident gets version ``1``. Re-submission (a replay, or the
        same incident re-analyzed with new evidence) writes the next version
        and marks prior versions superseded, so the reasoning that led to an
        earlier conclusion is never lost.
        """
        records = self._assessments.setdefault(incident_id, [])
        version = max(
            (record.assessment_version for record in records), default=0
        ) + 1
        superseded: list[PersistedAssessment] = []
        for index, record in enumerate(records):
            if record.is_current:
                superseded.append(
                    (index, record.model_copy(update={"is_current": False}))
                )
        snapshot = PersistedAssessment(
            incident_id=incident_id,
            assessment_version=version,
            created_at=created_at,
            is_current=True,
            assessment=assessment,
            photo_observations=photo_observations,
        )
        for index, replacement in superseded:
            records[index] = replacement
        records.append(snapshot)

    def _persist_assessment(
        self, incident_id: str, input_: SubmitReportInput
    ) -> None:
        """Record Agent K's canonical assessment output for a fresh submission."""
        self._annex_assessment(
            incident_id,
            created_at=input_.created_at,
            assessment=input_.assessment,
            photo_observations=input_.photo_observations,
        )

    def get_incident_content(self, incident_id: str) -> dict | None:
        row = self._incidents.get(incident_id)
        if row is None:
            return None
        return dict(row)

    def persist_reassessment(
        self,
        incident_id: str,
        *,
        classification: str | None = None,
        assessment=None,
        photo_observations=(),
        created_at: datetime | None = None,
    ) -> None:
        """Bump a new versioned snapshot and supersede the prior current row.

        The coordinator may re-analyze without a fresh full assessment (e.g. an
        uncertain pass retaining only photo evidence); carrying the stored full
        assessment + photos forward keeps that reasoning retrievable as current
        instead of stranding it in history.
        """
        records = self._assessments.get(incident_id, ())
        prior = None
        for record in records:
            if record.is_current:
                prior = record
                break
        if assessment is None and prior is not None and prior.assessment is not None:
            assessment = prior.assessment
        if not photo_observations and prior is not None and prior.photo_observations:
            photo_observations = prior.photo_observations
        self._annex_assessment(
            incident_id,
            created_at=created_at or FakeIncidentRepo.utcnow(),
            assessment=assessment,
            photo_observations=photo_observations,
        )

    def get_incident_assessments(
        self, incident_id: str
    ) -> tuple[PersistedAssessment, ...]:
        return tuple(self._assessments.get(incident_id, ()))

    def lookup_status(self, input_: StatusLookupInput) -> StatusLookupResult | None:
        row = self._find(input_)
        if row is None:
            return None
        return StatusLookupResult(
            incident_id=row["id"],
            incident_reference=row["incident_reference"],
            status=row["status"],
            agency_type=row["agency_type"],
            ai_status=row["ai_status"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    def append_update(self, input_: AppendUpdate) -> AppendResult:
        incident = self._incidents.get(input_.incident_id)
        if incident is None:
            raise IncidentNotFoundError(input_.incident_id)
        if incident.get("reporter_id") != input_.owner_id:
            raise IncidentNotFoundError(input_.incident_id)
        update_id = str(_update_id(input_.incident_id, input_.operation_key))
        existing = self._update_by_id.get(update_id)
        if existing is not None:
            if not _same_update(existing, input_):
                raise RuntimeError("append operation key conflicts with an existing update")
            return AppendResult(
                update_id=update_id,
                incident_id=input_.incident_id,
                appended_at=existing["created_at"],
                created=False,
            )
        row = {
            "id": update_id,
            "incident_id": input_.incident_id,
            "author_id": input_.owner_id,
            "update_type": input_.update_type,
            "update_text": input_.update_text,
            "source": input_.source,
            "visible_to_reporter": input_.visible_to_reporter,
            "created_at": input_.created_at,
        }
        self._updates.setdefault(input_.incident_id, []).append(row)
        self._update_by_id[update_id] = row
        return AppendResult(
            update_id=update_id,
            incident_id=input_.incident_id,
            appended_at=input_.created_at,
            created=True,
        )

    # -- test/audit helpers --------------------------------------------------

    def _find(self, input_: StatusLookupInput) -> dict | None:
        row: dict | None = None
        if input_.incident_id:
            row = self._incidents.get(input_.incident_id)
        elif input_.incident_reference:
            for candidate in self._incidents.values():
                if candidate["incident_reference"] == input_.incident_reference:
                    row = candidate
                    break
        if row is None:
            return None
        if row.get("reporter_id") != input_.owner_id:
            return None
        return row

    def incident_count(self) -> int:
        return len(self._incidents)

    def updates_for(self, incident_id: str) -> list[dict]:
        return list(self._updates.get(incident_id, []))

    def get_incident(self, incident_id: str) -> dict | None:
        return self._incidents.get(incident_id)

    def find_related_reports(
        self, query: RelatedReportQuery
    ) -> tuple[RelatedReportMatch, ...]:
        candidates = [
            RelatedReportCandidate(
                incident_id=row["id"],
                reference=row["incident_reference"],
                description=row.get("description") or "",
                latitude=row.get("latitude"),
                longitude=row.get("longitude"),
                location_address=row.get("location_address"),
                reported_at=row["created_at"],
                incident_type=row.get("classification"),
                status=row.get("status"),
            )
            for row in self._incidents.values()
        ]
        return rank_related_reports(query, candidates)

    def find_related_reports_for_incident(
        self, incident_id: str
    ) -> tuple[RelatedReportMatch, ...]:
        row = self._incidents.get(incident_id)
        if row is None:
            return ()
        return self.find_related_reports(RelatedReportQuery(
            description=row.get("description") or "",
            latitude=row.get("latitude"), longitude=row.get("longitude"),
            location_address=row.get("location_address"), report_time=row["created_at"],
            incident_type=row.get("classification"), exclude_incident_id=incident_id,
        ))

    def get_situational_db_context(
        self,
        *,
        latitude: float | None = None,
        longitude: float | None = None,
        location_address: str | None = None,
        report_time: datetime | None = None,
        exclude_incident_id: str | None = None,
        reporter_id: str | None = None,
    ) -> dict:
        del location_address
        ref_time = report_time or self.utcnow()
        all_rows = [
            {
                "id": row["id"],
                "incident_reference": row.get("incident_reference") or row["id"],
                "description": row.get("description") or "",
                "latitude": row.get("latitude"),
                "longitude": row.get("longitude"),
                "location_address": row.get("location_address"),
                "created_at": row["created_at"],
                "status": row.get("status"),
                "agency_type": row.get("agency_type"),
                "incident_type": row.get("classification"),
                "reporter_id": row.get("reporter_id"),
            }
            for row in self._incidents.values()
        ]
        reporter_rows = (
            [row for row in all_rows if row.get("reporter_id") == reporter_id]
            if reporter_id
            else None
        )
        return _summarize_situational_rows(
            area_rows=all_rows,
            reporter_rows=reporter_rows,
            latitude=latitude,
            longitude=longitude,
            report_time=ref_time,
            exclude_incident_id=exclude_incident_id,
        )

    @staticmethod
    def utcnow() -> datetime:
        return datetime.now(timezone.utc)


class SupabaseIncidentRepo(IncidentRepository):
    """Real repository backed by the shared Supabase ``public`` schema.

    Used only in the gated live path (``pytest -m live``). Uses the REST API
    directly (no Supabase SDK dependency) with the service-role key injected at
    construction; the key is never printed or logged.

    Mirrors the resident app's fast-report insert-on-``idempotency_key``
    contract (``app/fast-report-summary.tsx``) so a replay returns the same
    incident, and appends to ``public.incident_updates`` for evidence and
    corrections. Both writes use ``resolution=ignore-duplicates`` so a
    conflicting insert is an immutable no-op rather than a merge.
    """

    def __init__(
        self,
        *,
        url: str,
        service_role_key: str,
        timeout_seconds: float = 15.0,
        httpx_client=None,
    ) -> None:
        self._url = url.rstrip("/")
        self._key = service_role_key
        self._timeout = timeout_seconds
        self._httpx = httpx_client or self._import_httpx()

    @staticmethod
    def _import_httpx():
        import httpx

        return httpx

    def record_incident_media_review(self, incident_id, owner_id, urls, warning, acknowledge, *, photo_provenance_by_url=None):
        payload = {
            "p_incident_id": incident_id, "p_actor_id": owner_id,
            "p_media_urls": list(urls), "p_warning": warning, "p_acknowledge": acknowledge,
        }
        if photo_provenance_by_url:
            payload["p_photo_provenance_by_url"] = photo_provenance_by_url
        result = self._httpx.post(
            f"{self._url}/rest/v1/rpc/record_incident_media_review",
            headers=self._headers(), timeout=self._timeout, json=payload,
        )
        result.raise_for_status()

    def _headers(self) -> dict:
        return {
            "apikey": self._key,
            "Authorization": f"Bearer {self._key}",
            "Content-Type": "application/json",
        }

    @staticmethod
    def _numeric(value) -> float | None:
        try:
            number = float(value)
        except (TypeError, ValueError):
            return None
        return number if math.isfinite(number) else None

    def submit_incident(self, input_: SubmitReportInput) -> SubmitReportResult:
        # Honor the deployed partial-unique-index idempotency rule. The pre-read is
        # only a fast path: it cannot be authoritative because the read and the
        # insert are not one transaction. Correctness comes from the insert itself
        # being non-destructive (see the ignore-duplicates POST below), so a lost
        # pre-read race can never overwrite an existing incident or reassign its
        # reporter_id.
        existing = self._find_by_idempotency_key(input_.idempotency_key)
        if existing is not None:
            return self._replay_incident(existing, input_)
        payload = {
            "idempotency_key": input_.idempotency_key,
            "reporter_name": input_.reporter_name,
            "reporter_age": input_.reporter_age,
            "reporter_phone": input_.reporter_phone,
            "reporter_latitude": input_.reporter_latitude,
            "reporter_longitude": input_.reporter_longitude,
            "report_context": input_.report_context,
            "description": input_.description,
            "latitude": input_.latitude,
            "longitude": input_.longitude,
            "location_address": input_.location_address,
            "media_urls": list(input_.media_urls),
            "agency_type": "unknown",
            "status": "ai_routing",
            "is_fast_report": True,
        }
        payload["reporter_id"] = input_.reporter_id
        resp = self._httpx.post(
            f"{self._url}/rest/v1/incidents",
            params={"on_conflict": "idempotency_key"},
            headers={
                **self._headers(),
                "Prefer": "return=representation,resolution=ignore-duplicates",
            },
            json=payload,
            timeout=self._timeout,
        )
        resp.raise_for_status()
        rows = resp.json()
        if rows:
            row = rows[0]
            self._persist_advisory_classification(
                row["id"],
                input_.classification,
                assessment=input_.assessment,
                photo_observations=input_.photo_observations,
            )
            return SubmitReportResult(
                incident_id=row["id"],
                incident_reference=row["incident_reference"],
                created=True,
                accepted_at=_parse_dt(row.get("created_at"), required=True),
            )
        # The insert lost the race against a concurrent or restarted submission.
        # Ignore-on-conflict left the winning row immutable; read it back and prove
        # it is the same confirmed report by the same owner before issuing a receipt.
        existing = self._find_by_idempotency_key(input_.idempotency_key)
        if existing is None:
            raise RuntimeError("submission conflict did not resolve safely")
        return self._replay_incident(existing, input_)

    @staticmethod
    def _normalize_classification(value: str | None) -> str | None:
        allowed = {
            "fire",
            "flood",
            "water_rescue",
            "drowning",
            "maritime_incident",
            "emergency_transport",
            "special_emergency",
            "public_safety",
            "geohazard_or_structural_damage",
            "medical_emergency",
            "obstruction_or_utility_hazard",
            "road_crash",
            "normal_or_non_emergency",
        }
        normalized = str(value or "").strip().lower()
        return normalized if normalized in allowed else None

    @staticmethod
    def _advisory_emergency_state(classification: str) -> str:
        if classification == "normal_or_non_emergency":
            return "non_emergency"
        return "possible_emergency"

    @staticmethod
    def _advisory_priority(classification: str) -> tuple[None, None, None]:
        """A category alone cannot establish severity or response priority."""
        return None, None, None

    # Assessment urgency words -> PostgREST urgency rubric (U1..U4), and
    # assessment emergency-state vocabulary -> the triage column's allowed
    # values. These encode the same display rules the rubric applies, so a
    # concrete ``IncidentAssessment`` never contradicts the thin columns.
    _URGENCY_TO_RUBRIC = {
        "immediate": "U1",
        "urgent": "U2",
        "soon": "U3",
        "routine": "U4",
        "unknown": None,
    }
    _EMERGENCY_STATE_TO_COLUMN = {
        "visible_emergency": "confirmed_emergency",
        "possible_emergency": "possible_emergency",
        "unclear_evidence": "insufficient_information",
        "normal_non_emergency": "non_emergency",
    }

    @classmethod
    def _assessment_triage_columns(cls, assessment) -> tuple[int | None, str | None, int | None, str] | None:
        """Only explicit response rules supply current advisory priority columns."""
        response = getattr(assessment, "response_requirements", None)
        if response is None:
            return None
        from agent_k_core.response_requirements import compatibility_priority
        severity, urgency, priority = compatibility_priority(response)
        emergency_state = cls._EMERGENCY_STATE_TO_COLUMN.get(
            getattr(assessment, "emergency_state", ""), "insufficient_information")
        return severity, urgency, priority, emergency_state

    @staticmethod
    def _resident_assessment_label(classification: str | None) -> str:
        labels = {
            "fire": "fire-related incident",
            "flood": "flood-related incident",
            "geohazard_or_structural_damage": "geohazard or structural damage",
            "medical_emergency": "medical emergency",
            "obstruction_or_utility_hazard": "obstruction or utility hazard",
            "road_crash": "road crash",
            "normal_or_non_emergency": "no clear emergency",
            "water_rescue": "water rescue or possible drowning",
            "drowning": "reported drowning",
            "maritime_incident": "possible boat or vessel emergency",
            "emergency_transport": "emergency patient transport request",
            "special_emergency": "other reported emergency",
            "public_safety": "possible crime or violence",
        }
        return labels.get(classification or "", "no specific incident category")

    def _persist_resident_ai_report(
        self,
        incident_id: str,
        classification: str | None,
        severity: int | None,
        urgency: str | None,
        dispatch_priority: int | None,
        *,
        assessment=None,
    ) -> None:
        """Expose a narrow, resident-readable projection of Agent K's result.

        The detailed structured triage remains operator-only. This compatibility
        projection feeds the existing resident ``Photo assessment`` card and the
        Admin AI overview without exposing provider output or internal routing
        commands.
        """
        label = self._resident_assessment_label(classification)
        if classification == "normal_or_non_emergency":
            summary = "The submitted photo does not show a clear emergency."
        elif classification:
            summary = f"The submitted photo appears consistent with a {label}."
        else:
            summary = "The submitted photo does not provide enough visual information for a specific incident category."
        if getattr(assessment, "response_requirements", None) is not None:
            summary = assessment.overview
        payload = {
            "incident_id": incident_id,
            "status": "completed",
            "severity": severity,
            "hazards": [],
            "summary": summary,
            "raw_vlm_output": {
                "source": "agent-k-v2",
                "incident_type": classification or "unknown",
            },
            "model_metadata": {
                "source": "agent-k-v2",
                "incident_type": classification or "unknown",
                "urgency": urgency,
                "dispatch_priority": dispatch_priority,
                "resident_safe": True,
            },
        }
        try:
            response = self._httpx.post(
                f"{self._url}/rest/v1/incident_ai_reports",
                params={"on_conflict": "incident_id"},
                headers={
                    **self._headers(),
                    "Prefer": "return=minimal,resolution=merge-duplicates",
                },
                json=payload,
                timeout=self._timeout,
            )
            response.raise_for_status()
        except Exception:
            # The canonical receipt and operator triage remain valid if this
            # compatibility projection is unavailable.
            return

    def _persist_advisory_classification(
        self,
        incident_id: str,
        classification: str | None,
        assessment=None,
        photo_observations=(),
    ) -> None:
        """Persist classification and complete the transient AI intake state.

        ``ai_routing`` is the insert-time state, not the finished-analysis
        state. Once Agent K has a validated classification, the report moves to
        ``pending`` (the dispatcher review queue) and ``ai_status`` becomes
        ``completed``. The conditional patch only matches rows that are still
        ``ai_routing``; it cannot overwrite an assignment or a later operator
        decision.

        When the full advisory assessment is available it is retained inside the
        ``evidence`` JSONB under a reserved ``agent_k_assessment`` key (plus the
        per-photo evidence under ``agent_k_photo_observations``), so the thin
        display columns remain untouched and the durable reasoning survives the
        coordinator session.

        The accepted contextual conclusion supplies the incident type. Only
        sourced response-requirement rules supply dispatch-review urgency;
        neither model severity nor a category fallback supplies that priority. The lighter vision-signal
        ``classification`` only substitutes when the assessment is missing,
        rejected, or does not resolve a type.
        """
        assessment_type = self._normalize_classification(
            getattr(assessment, "likely_incident_type", None)
            if assessment is not None
            else None
        )
        # An accepted contextual assessment is the final advisory synthesis,
        # including when it concludes that the evidence is still unknown. Do
        # not replace that uncertainty with a coarse image-classifier signal;
        # doing so makes the thin row contradict the stored reasoning and can
        # produce an unsafe agency recommendation. Rejected/absent assessments
        # still fall back to the validated classifier as before.
        if assessment is not None and getattr(assessment, "accepted", False):
            incident_type = assessment_type
        else:
            incident_type = assessment_type or self._normalize_classification(
                classification
            )
        if incident_type is None:
            # An uncertain/unknown result is still a completed analysis. It
            # must not leave the report looking like the worker is running
            # forever; the dispatcher review queue is where uncertainty is
            # resolved. When the worker produced a full advisory assessment it
            # is still retained under the agent_k_assessment evidence key so the
            # reasoning survives, but no triage row is fabricated for an
            # evidence-less unknown result.
            if assessment is not None or photo_observations:
                self._persist_triage_row(
                    incident_id,
                    incident_type=None,
                    severity=None,
                    urgency=(self._assessment_triage_columns(assessment) or (None, None, None, None))[1],
                    dispatch_priority=(self._assessment_triage_columns(assessment) or (None, None, None, None))[2],
                    emergency_state=(self._assessment_triage_columns(assessment) or (None, None, None, "insufficient_information"))[3],
                    classification=None,
                    assessment=assessment,
                    photo_observations=photo_observations,
                )
            columns = self._assessment_triage_columns(assessment) or (None, None, None, None)
            self._persist_resident_ai_report(incident_id, None, columns[0], columns[1], columns[2], assessment=assessment)
            self._mark_analysis_complete(incident_id)
            self._route_intake(incident_id, assessment, classification, photo_observations=photo_observations)
            return
        columns = self._assessment_triage_columns(assessment)
        if columns is not None:
            severity, urgency, dispatch_priority, emergency_state = columns
        else:
            severity, urgency, dispatch_priority = self._advisory_priority(
                incident_type
            )
            emergency_state = self._advisory_emergency_state(incident_type)
        self._persist_triage_row(
            incident_id,
            incident_type=incident_type,
            severity=severity,
            urgency=urgency,
            dispatch_priority=dispatch_priority,
            emergency_state=emergency_state,
            classification=incident_type,
            assessment=assessment,
            photo_observations=photo_observations,
        )
        self._persist_resident_ai_report(
            incident_id,
            incident_type,
            severity,
            urgency,
            dispatch_priority,
            assessment=assessment,
        )
        self._mark_analysis_complete(incident_id)
        self._route_intake(incident_id, assessment, classification, photo_observations=photo_observations)

    def _route_intake(self, incident_id: str, assessment, classification=None, *, photo_observations=()) -> None:
        from agent_k_core.intake_routing import suggest_intake
        response = getattr(assessment, "response_requirements", None)
        try:
            current = self._read_latest_assessment(incident_id)
            if current is not None:
                evidence = current.get("evidence") or {}
                # Do not label a late worker's evidence with a newer version.
                # The RPC then also rechecks that this exact version is current.
                if assessment is not None and evidence.get("agent_k_assessment") != assessment.model_dump(mode="json"):
                    return
                if photo_observations and evidence.get("agent_k_photo_observations") != [
                    photo.model_dump(mode="json") for photo in photo_observations
                ]:
                    return
            # Canonical resident evidence, not generated alternative scenarios or
            # related reports. A failed optional read must not stop desk routing.
            resident_sources = ()
            try:
                content = self.get_incident_content(incident_id) or {}
                resident_sources = (("description", str(content.get("description") or "")), *(
                    (f"resident_evidence:{entry['source_id']}", entry["text"])
                    for entry in content.get("_response_evidence", ()) if entry.get("text")
                ))
            except Exception:
                pass
            suggestion = suggest_intake(assessment, classification,
                photo_observations=photo_observations, resident_sources=resident_sources)
            result = self._httpx.post(f"{self._url}/rest/v1/rpc/route_incident_intake",
                headers=self._headers(), timeout=self._timeout, json={
                    "p_incident_id": incident_id, "p_agency": suggestion.agency,
                    "p_assessment_version": current["assessment_version"] if current else None,
                    "p_required_capabilities": list(suggestion.required_capabilities),
                    "p_basis": {"reason": suggestion.reason, "supporting_agencies": list(suggestion.supporting_agencies),
                        "review_routing_version": "agency-review-2", "provisional_review": suggestion.provisional,
                        "review_evidence": [{"source_id": source, "quote": quote} for source, quote in suggestion.evidence],
                        "agency_selection": "configured_capabilities" if response and suggestion.required_capabilities else "suggested_agency",
                        "input_snapshot_hash": response.input_snapshot_hash if response else None,
                        "rules_version": response.rules_version if response else None},
                })
            result.raise_for_status()
        except Exception as exc:
            # Receipt survives; an unrouted report remains in the main review queue.
            _logger.warning("intake review routing unavailable", extra={"error_type": type(exc).__name__})
            return

    def _persist_triage_row(
        self,
        incident_id: str,
        *,
        incident_type: str | None,
        severity: int | None,
        urgency: str | None,
        dispatch_priority: int | None,
        emergency_state: str | None,
        classification: str | None,
        assessment=None,
        photo_observations=(),
    ) -> None:
        """Write one versioned advisory triage row for a completed analysis.

        Both the known-classification and the uncertain/unknown path share this
        writer so full ``IncidentAssessment`` reasoning is never dropped: the
        known path stores it under the ``agent_k_assessment`` evidence key, and
        the unknown path retains it the same way even though the incident type
        column stays null.

        A fresh incident gets version ``1``. A later coordinator re-analysis
        (re-assessment after new evidence) writes the next version and marks
        the previous row superseded, mirroring the admin re-analysis writer, so
        the reasoning that produced an earlier conclusion is never overwritten.
        A pure replay of an identical advisory is a no-op, so the idempotency
        contract of the confirmed submission is preserved.
        """
        evidence: dict = {
            "classification": classification or "unknown",
            "emergency_state": emergency_state,
            "source": "agent-k-v2",
        }
        if assessment is not None:
            evidence["agent_k_assessment"] = assessment.model_dump(mode="json")
        if photo_observations:
            evidence["agent_k_photo_observations"] = [
                observation.model_dump(mode="json")
                for observation in photo_observations
            ]
        try:
            latest = self._read_latest_assessment(incident_id)
        except Exception:
            # Advisory persistence is best-effort: a failed pre-read falls back
            # to the idempotent v1 write rather than blocking the receipt.
            latest = None
        if latest is not None and self._same_assessment(
            latest, classification, evidence
        ):
            # Replay of an already-persisted advisory: nothing to supersede.
            return
        # A superseding write must never drop reasoning that a prior row already
        # recorded. The coordinator can re-analyze without a fresh full
        # assessment (e.g. an uncertain pass that only retained photo evidence);
        # carrying the stored full assessment forward keeps it retrievable as
        # current instead of stranding it in history.
        if latest is not None:
            prior_evidence = latest.get("evidence") or {}
            for key in ("agent_k_assessment", "agent_k_photo_observations"):
                if key not in evidence and key in prior_evidence:
                    evidence[key] = prior_evidence[key]
                    if key == "agent_k_assessment":
                        evidence["agent_k_response_requirements_stale"] = True
        version = (latest["assessment_version"] + 1) if latest else 1
        payload = {
            "incident_id": incident_id,
            "assessment_version": version,
            "assessment_source": "ai",
            "incident_type": incident_type,
            "emergency_state": emergency_state,
            "severity": severity,
            "urgency": urgency,
            "dispatch_priority": dispatch_priority,
            "evidence_confidence": "medium",
            "evidence": evidence,
            "model_metadata": {
                "source": "agent-k-v2",
                "classification": classification or "unknown",
                "emergency_state": emergency_state,
            },
            # The database has a partial unique index allowing only one current
            # row per incident. Insert a superseding version as historical,
            # retire the old current row, then promote this version below.
            "is_current": version == 1,
        }
        try:
            response = self._httpx.post(
                f"{self._url}/rest/v1/incident_triage_assessments",
                params={"on_conflict": "incident_id,assessment_version"},
                headers={
                    **self._headers(),
                    "Prefer": "return=representation,resolution=merge-duplicates",
                },
                json=payload,
                timeout=self._timeout,
            )
            # The shared capstone database predates the optional
            # ``emergency_state`` column. Keep the value in ``evidence`` and
            # model metadata, then retry the same advisory write without the
            # absent projection column. This preserves the full Agent K
            # assessment instead of silently leaving only the thin AI report.
            response_text = str(getattr(response, "text", "") or "")
            if (
                getattr(response, "status_code", 0) == 400
                and "emergency_state" in response_text
                and ("42703" in response_text or "PGRST204" in response_text)
            ):
                compatible_payload = dict(payload)
                compatible_payload.pop("emergency_state", None)
                response = self._httpx.post(
                    f"{self._url}/rest/v1/incident_triage_assessments",
                    params={"on_conflict": "incident_id,assessment_version"},
                    headers={
                        **self._headers(),
                        "Prefer": "return=representation,resolution=merge-duplicates",
                    },
                    json=compatible_payload,
                    timeout=self._timeout,
                )
            response.raise_for_status()
        except Exception:
            # The canonical incident receipt remains valid if advisory triage is
            # temporarily unavailable; the admin analysis path can retry it.
            return
        if version > 1:
            if self._supersede_prior_assessments(incident_id, version):
                self._promote_assessment(incident_id, version)

    def _read_latest_assessment(self, incident_id: str) -> dict | None:
        """Return the newest triage row for an incident, or ``None``."""
        response = self._httpx.get(
            f"{self._url}/rest/v1/incident_triage_assessments",
            params={
                "select": "assessment_version,evidence",
                "incident_id": f"eq.{incident_id}",
                "order": "assessment_version.desc",
                "limit": "1",
            },
            headers=self._headers(),
            timeout=self._timeout,
        )
        response.raise_for_status()
        rows = response.json()
        return rows[0] if isinstance(rows, list) and rows else None

    @staticmethod
    def _same_assessment(
        row: dict, classification: str | None, evidence: dict
    ) -> bool:
        """True when the incoming advisory duplicates the stored one (replay)."""
        stored = row.get("evidence") or {}
        return (
            stored.get("classification") == (classification or "unknown")
            and stored.get("agent_k_assessment")
            == evidence.get("agent_k_assessment")
            and stored.get("agent_k_photo_observations")
            == evidence.get("agent_k_photo_observations")
        )

    def _supersede_prior_assessments(self, incident_id: str, version: int) -> bool:
        """Mark every older current row for the incident as superseded."""
        try:
            self._httpx.patch(
                f"{self._url}/rest/v1/incident_triage_assessments",
                params={
                    "incident_id": f"eq.{incident_id}",
                    "assessment_version": f"lt.{version}",
                    "is_current": "eq.true",
                },
                headers={**self._headers(), "Prefer": "return=minimal"},
                json={"is_current": False},
                timeout=self._timeout,
            ).raise_for_status()
            return True
        except Exception:
            # Supersession is advisory bookkeeping; the fresh row stays current
            # for the dispatcher even if this housekeeping write is unavailable.
            return False

    def _promote_assessment(self, incident_id: str, version: int) -> None:
        """Make an inserted superseding version current after retiring v1..n."""
        try:
            self._httpx.patch(
                f"{self._url}/rest/v1/incident_triage_assessments",
                params={
                    "incident_id": f"eq.{incident_id}",
                    "assessment_version": f"eq.{version}",
                    "is_current": "eq.false",
                },
                headers={**self._headers(), "Prefer": "return=minimal"},
                json={"is_current": True},
                timeout=self._timeout,
            ).raise_for_status()
        except Exception:
            # The inserted assessment remains durable history and can be
            # promoted by a retry/admin refresh without corrupting v1..n.
            return

    def _mark_analysis_complete(self, incident_id: str) -> None:
        """Promote only an untouched intake row into the dispatcher queue."""
        try:
            response = self._httpx.patch(
                f"{self._url}/rest/v1/incidents",
                params={
                    "id": f"eq.{incident_id}",
                    "status": "eq.ai_routing",
                },
                headers={**self._headers(), "Prefer": "return=minimal"},
                json={
                    "status": "pending",
                    "ai_status": "completed",
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                },
                timeout=self._timeout,
            )
            response.raise_for_status()
        except Exception:
            # A receipt and the advisory row remain valid if this narrow
            # lifecycle promotion is temporarily unavailable. The database
            # watchdog/admin refresh can still recover the visible state.
            return

    def _replay_incident(
        self, existing: dict, input_: SubmitReportInput
    ) -> SubmitReportResult:
        """Return the canonical receipt for an already-persisted submission.

        A different owner, or the same key carrying different resident content, is
        rejected rather than merged: an accepted report is never overwritten and its
        ``reporter_id`` is never reassigned by a later submit.
        """
        if not _same_incident(existing, input_):
            raise RuntimeError("submission operation conflicts with an existing report")
        self._persist_advisory_classification(
            existing["id"],
            input_.classification,
            assessment=input_.assessment,
            photo_observations=input_.photo_observations,
        )
        return SubmitReportResult(
            incident_id=existing["id"],
            incident_reference=existing["incident_reference"],
            created=False,
            accepted_at=_parse_dt(existing.get("created_at"), required=True),
        )

    def _find_by_idempotency_key(self, idempotency_key: str) -> dict | None:
        if not idempotency_key:
            return None
        resp = self._httpx.get(
            f"{self._url}/rest/v1/incidents",
            params={
                "select": (
                    "id,incident_reference,reporter_id,reporter_name,reporter_age,"
                    "description,idempotency_key,created_at"
                ),
                "idempotency_key": f"eq.{idempotency_key}",
                "limit": "1",
            },
            headers=self._headers(),
            timeout=self._timeout,
        )
        resp.raise_for_status()
        rows = resp.json()
        return rows[0] if rows else None

    def _related_candidate_rows(self, query: RelatedReportQuery) -> list[dict]:
        """Fetch a bounded Supabase candidate set; exact ranking stays local."""
        start = (query.report_time - timedelta(hours=24)).isoformat()
        end = (query.report_time + timedelta(hours=2)).isoformat()
        params: dict[str, str] = {
            "select": "id,incident_reference,description,latitude,longitude,location_address,created_at,status",
            "created_at": f"gte.{start}",
            "order": "created_at.desc",
            "limit": "100",
        }
        # PostgREST cannot express two filters for one column in a dict. Its
        # bounded past window is sufficient here because future rows are later
        # rejected by the scoring window; report_time is normally current.
        if query.latitude is not None and query.longitude is not None:
            lat_delta = 2_000 / 111_320
            lon_scale = max(math.cos(math.radians(query.latitude)), 0.2)
            lon_delta = 2_000 / (111_320 * lon_scale)
            params.update({
                "latitude": f"gte.{query.latitude - lat_delta}",
                "longitude": f"gte.{query.longitude - lon_delta}",
            })
            # The lower-bound query is intentionally followed by exact distance
            # filtering.  Upper bounds are applied through an `and` expression.
            params["and"] = (
                f"(latitude.lte.{query.latitude + lat_delta},"
                f"longitude.lte.{query.longitude + lon_delta},created_at.lte.{end})"
            )
        else:
            params["and"] = f"(created_at.lte.{end})"
        response = self._httpx.get(
            f"{self._url}/rest/v1/incidents", params=params,
            headers=self._headers(), timeout=self._timeout,
        )
        response.raise_for_status()
        rows = response.json()
        return rows if isinstance(rows, list) else []

    def _current_triage_types(self, incident_ids: list[str]) -> dict[str, str]:
        if not incident_ids:
            return {}
        encoded = ",".join(incident_ids)
        response = self._httpx.get(
            f"{self._url}/rest/v1/incident_triage_assessments",
            params={
                "select": "incident_id,incident_type",
                "incident_id": f"in.({encoded})",
                "is_current": "eq.true",
                "limit": str(len(incident_ids)),
            },
            headers=self._headers(), timeout=self._timeout,
        )
        response.raise_for_status()
        return {
            str(row.get("incident_id")): str(row.get("incident_type"))
            for row in response.json()
            if row.get("incident_id") and row.get("incident_type")
        }

    def find_related_reports(
        self, query: RelatedReportQuery
    ) -> tuple[RelatedReportMatch, ...]:
        rows = self._related_candidate_rows(query)
        types = self._current_triage_types([str(row.get("id")) for row in rows if row.get("id")])
        candidates: list[RelatedReportCandidate] = []
        for row in rows:
            reported_at = _parse_dt(row.get("created_at"))
            if reported_at is None or not row.get("id"):
                continue
            candidates.append(RelatedReportCandidate(
                incident_id=str(row["id"]),
                reference=str(row.get("incident_reference") or row["id"]),
                description=str(row.get("description") or ""),
                latitude=self._numeric(row.get("latitude")),
                longitude=self._numeric(row.get("longitude")),
                location_address=str(row.get("location_address")) if row.get("location_address") else None,
                reported_at=reported_at,
                incident_type=types.get(str(row["id"])),
                status=str(row.get("status")) if row.get("status") else None,
            ))
        return rank_related_reports(query, candidates)

    def find_related_reports_for_incident(
        self, incident_id: str
    ) -> tuple[RelatedReportMatch, ...]:
        response = self._httpx.get(
            f"{self._url}/rest/v1/incidents",
            params={
                "select": "id,description,latitude,longitude,location_address,created_at",
                "id": f"eq.{incident_id}", "limit": "1",
            }, headers=self._headers(), timeout=self._timeout,
        )
        response.raise_for_status()
        rows = response.json()
        if not rows:
            return ()
        row = rows[0]
        reported_at = _parse_dt(row.get("created_at"))
        if reported_at is None:
            return ()
        incident_type = self._current_triage_types([incident_id]).get(incident_id)
        return self.find_related_reports(RelatedReportQuery(
            description=str(row.get("description") or ""),
            latitude=self._numeric(row.get("latitude")), longitude=self._numeric(row.get("longitude")),
            location_address=str(row.get("location_address")) if row.get("location_address") else None,
            report_time=reported_at, incident_type=incident_type, exclude_incident_id=incident_id,
        ))

    def get_situational_db_context(
        self,
        *,
        latitude: float | None = None,
        longitude: float | None = None,
        location_address: str | None = None,
        report_time: datetime | None = None,
        exclude_incident_id: str | None = None,
        reporter_id: str | None = None,
    ) -> dict:
        del location_address
        ref_time = report_time or datetime.now(timezone.utc)
        ref_utc = ref_time.astimezone(timezone.utc) if ref_time.tzinfo else ref_time.replace(tzinfo=timezone.utc)
        start_24h = (ref_utc - timedelta(hours=24)).isoformat()
        end_window = (ref_utc + timedelta(hours=1)).isoformat()

        area_params: dict[str, str] = {
            "select": "id,incident_reference,description,latitude,longitude,location_address,created_at,status,agency_type",
            "created_at": f"gte.{start_24h}",
            "order": "created_at.desc",
            "limit": "40",
        }
        if latitude is not None and longitude is not None:
            lat_delta = 10_000 / 111_320
            lon_scale = max(math.cos(math.radians(latitude)), 0.2)
            lon_delta = 10_000 / (111_320 * lon_scale)
            area_params["latitude"] = f"gte.{latitude - lat_delta}"
            area_params["longitude"] = f"gte.{longitude - lon_delta}"
            area_params["and"] = (
                f"(latitude.lte.{latitude + lat_delta},"
                f"longitude.lte.{longitude + lon_delta},created_at.lte.{end_window})"
            )
        else:
            area_params["and"] = f"(created_at.lte.{end_window})"

        area_rows: list[dict] = []
        try:
            resp = self._httpx.get(
                f"{self._url}/rest/v1/incidents",
                params=area_params,
                headers=self._headers(),
                timeout=min(self._timeout, 5.0),
            )
            resp.raise_for_status()
            raw_area = resp.json()
            if isinstance(raw_area, list):
                ids = [str(r.get("id")) for r in raw_area if r.get("id")]
                types = self._current_triage_types(ids) if ids else {}
                for r in raw_area:
                    area_rows.append({
                        "id": str(r.get("id") or ""),
                        "incident_reference": str(r.get("incident_reference") or r.get("id") or ""),
                        "description": str(r.get("description") or ""),
                        "latitude": self._numeric(r.get("latitude")),
                        "longitude": self._numeric(r.get("longitude")),
                        "location_address": r.get("location_address"),
                        "created_at": _parse_dt(r.get("created_at")),
                        "status": r.get("status"),
                        "agency_type": r.get("agency_type"),
                        "incident_type": types.get(str(r.get("id") or "")),
                    })
        except Exception:  # noqa: BLE001 - fail-open advisory DB context
            area_rows = []

        reporter_rows: list[dict] | None = None
        if reporter_id:
            start_7d = (ref_utc - timedelta(days=7)).isoformat()
            try:
                rep_resp = self._httpx.get(
                    f"{self._url}/rest/v1/incidents",
                    params={
                        "select": "id,incident_reference,status,agency_type,created_at,location_address",
                        "reporter_id": f"eq.{reporter_id}",
                        "created_at": f"gte.{start_7d}",
                        "order": "created_at.desc",
                        "limit": "15",
                    },
                    headers=self._headers(),
                    timeout=min(self._timeout, 5.0),
                )
                rep_resp.raise_for_status()
                raw_rep = rep_resp.json()
                if isinstance(raw_rep, list):
                    reporter_rows = [
                        {
                            "id": str(r.get("id") or ""),
                            "incident_reference": str(r.get("incident_reference") or r.get("id") or ""),
                            "status": r.get("status"),
                            "agency_type": r.get("agency_type"),
                            "created_at": _parse_dt(r.get("created_at")),
                            "location_address": r.get("location_address"),
                        }
                        for r in raw_rep
                    ]
            except Exception:  # noqa: BLE001 - fail-open advisory DB context
                reporter_rows = None

        return _summarize_situational_rows(
            area_rows=area_rows,
            reporter_rows=reporter_rows,
            latitude=latitude,
            longitude=longitude,
            report_time=ref_utc,
            exclude_incident_id=exclude_incident_id,
        )

    def lookup_status(self, input_: StatusLookupInput) -> StatusLookupResult | None:
        params = {
            "select": "id,incident_reference,status,agency_type,ai_status,created_at,updated_at",
            "limit": "1",
        }
        if input_.incident_id:
            params["id"] = f"eq.{input_.incident_id}"
        elif input_.incident_reference:
            params["incident_reference"] = f"eq.{input_.incident_reference}"
        else:
            return None
        params["reporter_id"] = f"eq.{input_.owner_id}"
        resp = self._httpx.get(
            f"{self._url}/rest/v1/incidents",
            params=params,
            headers=self._headers(),
            timeout=self._timeout,
        )
        resp.raise_for_status()
        rows = resp.json()
        if not rows:
            return None
        row = rows[0]
        return StatusLookupResult(
            incident_id=row["id"],
            incident_reference=row["incident_reference"],
            status=row["status"],
            agency_type=row.get("agency_type"),
            ai_status=row.get("ai_status"),
            created_at=_parse_dt(row.get("created_at"), required=True),
            updated_at=_parse_dt(row["updated_at"]) if row.get("updated_at") else None,
        )

    def append_update(self, input_: AppendUpdate) -> AppendResult:
        # Verify the target incident exists before appending (append-only rule).
        # When an owner is supplied, the lookup filters by both incident id and
        # reporter_id, so a wrong-owner append is indistinguishable from a
        # missing incident.
        verify = StatusLookupInput(
            incident_id=input_.incident_id, owner_id=input_.owner_id
        )
        if not self.lookup_status(verify):
            raise IncidentNotFoundError(input_.incident_id)

        update_id = _update_id(input_.incident_id, input_.operation_key)
        existing = self._find_update_by_id(update_id)
        if existing is not None:
            if not _same_update(existing, input_):
                raise RuntimeError("append operation key conflicts with an existing update")
            return AppendResult(
                update_id=str(update_id),
                incident_id=input_.incident_id,
                appended_at=_parse_dt(existing.get("created_at"), required=True),
                created=False,
            )

        payload = {
            "id": update_id,
            "incident_id": input_.incident_id,
            "update_type": input_.update_type,
            "update_text": input_.update_text,
            "source": input_.source,
            "visible_to_reporter": input_.visible_to_reporter,
        }
        payload["author_id"] = input_.owner_id
        resp = self._httpx.post(
            f"{self._url}/rest/v1/incident_updates",
            params={"on_conflict": "id"},
            headers={
                **self._headers(),
                "Prefer": "return=representation,resolution=ignore-duplicates",
            },
            json=payload,
            timeout=self._timeout,
        )
        resp.raise_for_status()
        rows = resp.json()
        if rows:
            return AppendResult(
                update_id=str(rows[0]["id"]),
                incident_id=input_.incident_id,
                appended_at=_parse_dt(rows[0].get("created_at"), required=True),
                created=True,
            )
        # A concurrent/restarted replay can lose the insert race. Ignore-on-conflict
        # leaves the original row immutable; read it back and prove it is the exact
        # same command before returning the canonical replay result.
        existing = self._find_update_by_id(update_id)
        if existing is None or not _same_update(existing, input_):
            raise RuntimeError("append operation conflict did not resolve safely")
        return AppendResult(
            update_id=str(update_id),
            incident_id=input_.incident_id,
            appended_at=_parse_dt(existing.get("created_at"), required=True),
            created=False,
        )

    def get_incident_assessments(
        self, incident_id: str
    ) -> tuple[PersistedAssessment, ...]:
        """Read the canonical versioned assessments for an incident.

        Assessments are read back from the shared ``incident_triage_assessments``
        rows. A row carries the full advisory payload under the reserved
        ``evidence.agent_k_assessment`` key so the durable reasoning survives;
        rows written before that key existed simply contribute a classification
        summary instead.
        """
        response = self._httpx.get(
            f"{self._url}/rest/v1/incident_triage_assessments",
            params={
                "select": (
                    "incident_id,assessment_version,severity,urgency,dispatch_priority,"
                    "evidence,model_metadata,is_current,created_at"
                ),
                "incident_id": f"eq.{incident_id}",
                "order": "assessment_version.asc",
            },
            headers=self._headers(),
            timeout=self._timeout,
        )
        response.raise_for_status()
        rows = response.json()
        assessments: list[PersistedAssessment] = []
        for row in rows:
            evidence = row.get("evidence") or {}
            assessment_payload = evidence.get("agent_k_assessment")
            if isinstance(assessment_payload, dict) and evidence.get("agent_k_response_requirements_stale"):
                assessment_payload = {**assessment_payload, "response_requirements": None,
                                      "severity": 0, "urgency": "unknown"}
            photo_payloads = evidence.get("agent_k_photo_observations") or ()
            assessment = None
            if isinstance(assessment_payload, dict):
                from agent_k_core.models import IncidentAssessment

                try:
                    # A JSON round-trip serializes tuple fields as lists and enum
                    # values as their string form; the strict contract rejects
                    # both. Relaxing strictness only at this advisory read-back
                    # lets pydantic coerce the stored payload back into the
                    # durable reasoning without weakening the live contracts.
                    assessment = IncidentAssessment.model_validate(
                        assessment_payload, strict=False
                    )
                except Exception:  # noqa: BLE001 - advisory data, keep the row readable
                    assessment = None

            from agent_k_core.models import VisionPhotoObservation

            photo_observations = tuple(
                VisionPhotoObservation.model_validate(item, strict=False)
                for item in photo_payloads
                if isinstance(item, dict)
            )
            created_at = _parse_dt(row.get("created_at"))
            assessments.append(
                PersistedAssessment(
                    incident_id=str(row["incident_id"]),
                    assessment_version=int(row["assessment_version"]),
                    created_at=created_at,
                    is_current=bool(row.get("is_current", False)),
                    assessment=assessment,
                    photo_observations=photo_observations,
                )
            )
        return tuple(assessments)

    def get_incident_content(self, incident_id: str) -> dict | None:
        """Return the stored incident content for advisory re-assessment."""
        try:
            response = self._httpx.get(
                f"{self._url}/rest/v1/incidents",
                params={
                # ``classification`` is not a column in the shared incidents
                # table; Agent K's classification is stored in the advisory
                # triage row. Keeping it out of this read lets re-analysis
                # reach the real image pipeline on the deployed capstone
                # schema.
                "select": "id,description,latitude,longitude,location_address,media_urls,status,created_at,report_context",
                    "id": f"eq.{incident_id}",
                    "limit": "1",
                },
                headers=self._headers(),
                timeout=self._timeout,
            )
            response.raise_for_status()
        except Exception:
            # Re-assessment is advisory; an unreadable incident skips it.
            return None
        rows = response.json()
        if not rows:
            return None
        content = dict(rows[0])
        from .resident_evidence import read_resident_evidence
        content["_response_evidence"] = read_resident_evidence(self._httpx,
            url=self._url, headers=self._headers(), timeout=self._timeout, incident_id=incident_id)
        return content

    def persist_reassessment(
        self,
        incident_id: str,
        *,
        classification: str | None = None,
        assessment=None,
        photo_observations=(),
        created_at: datetime | None = None,
    ) -> None:
        """Record a newer versioned advisory assessment for an incident.

        Reuses the same writer as the coordinator so version bumping, the
        ``is_current`` retirement, and the carry-forward of prior full reasoning
        behave identically for resident-triggered re-analyses.
        """
        self._persist_advisory_classification(
            incident_id,
            classification,
            assessment=assessment,
            photo_observations=photo_observations,
        )

    def _find_update_by_id(self, update_id: int) -> dict | None:
        resp = self._httpx.get(
            f"{self._url}/rest/v1/incident_updates",
            params={
                "select": "id,incident_id,author_id,update_type,update_text,source,visible_to_reporter,created_at",
                "id": f"eq.{update_id}",
                "limit": "1",
            },
            headers=self._headers(),
            timeout=self._timeout,
        )
        resp.raise_for_status()
        rows = resp.json()
        return rows[0] if rows else None


def _haversine_km_repo(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def _format_age(minutes: float) -> str:
    mins = max(0, round(minutes))
    if mins < 60:
        return f"{mins}m ago"
    hours = mins / 60
    if hours < 48:
        return f"{hours:.1f}h ago"
    return f"{hours / 24:.1f}d ago"


def _summarize_situational_rows(
    *,
    area_rows: list[dict],
    reporter_rows: list[dict] | None,
    latitude: float | None,
    longitude: float | None,
    report_time: datetime,
    exclude_incident_id: str | None = None,
) -> dict:
    ref_utc = (
        report_time.astimezone(timezone.utc)
        if report_time.tzinfo is not None
        else report_time.replace(tzinfo=timezone.utc)
    )
    has_coords = latitude is not None and longitude is not None
    filtered_area: list[tuple[float, float, dict]] = []
    within_2h = 0
    type_counts: dict[str, int] = {}
    status_counts: dict[str, int] = {}

    for row in area_rows:
        row_id = str(row.get("id") or "")
        if exclude_incident_id and row_id == str(exclude_incident_id):
            continue
        dt = row.get("created_at")
        if not isinstance(dt, datetime):
            continue
        dt_utc = dt.astimezone(timezone.utc) if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
        minutes = abs((ref_utc - dt_utc).total_seconds()) / 60.0
        if minutes > 24 * 60:
            continue
        dist_km: float | None = None
        if has_coords and row.get("latitude") is not None and row.get("longitude") is not None:
            dist_km = _haversine_km_repo(
                float(latitude), float(longitude),
                float(row["latitude"]), float(row["longitude"]),
            )
            if dist_km > 10.0:
                continue
        if minutes <= 120:
            within_2h += 1
        kind = str(row.get("incident_type") or row.get("agency_type") or "unclassified").strip()
        type_counts[kind] = type_counts.get(kind, 0) + 1
        st = str(row.get("status") or "unknown").strip()
        status_counts[st] = status_counts.get(st, 0) + 1
        filtered_area.append((dist_km if dist_km is not None else 999.0, minutes, row))

    filtered_area.sort(key=lambda item: (item[0], item[1]))
    scope_phrase = "within 10 km" if has_coords else "in the database"
    if not filtered_area:
        area_summary = f"0 other incidents recorded {scope_phrase} in the past 24 hours"
    else:
        types_text = ", ".join(f"{cnt} {k}" for k, cnt in sorted(type_counts.items(), key=lambda kv: -kv[1])[:4])
        statuses_text = ", ".join(f"{cnt} {k}" for k, cnt in sorted(status_counts.items(), key=lambda kv: -kv[1])[:4])
        area_summary = (
            f"{len(filtered_area)} other incident(s) {scope_phrase} in the past 24h "
            f"({within_2h} within 2h): {types_text}; statuses: {statuses_text}"
        )

    nearby_bullets: list[str] = []
    for dist_km, minutes, row in filtered_area[:5]:
        ref = str(row.get("incident_reference") or row.get("id") or "incident")
        parts = [ref]
        if dist_km < 999.0:
            parts.append(f"{dist_km:.1f} km away")
        parts.append(_format_age(minutes))
        kind = str(row.get("incident_type") or row.get("agency_type") or "").strip()
        if kind and kind != "unknown":
            parts.append(kind)
        if row.get("status"):
            parts.append(str(row["status"]))
        snippet = str(row.get("description") or "").strip().replace("\n", " ")[:90]
        if snippet:
            parts.append(f'"{snippet}"')
        nearby_bullets.append(" · ".join(parts))

    reporter_summary: str | None = None
    if reporter_rows is not None:
        other_rep: list[tuple[float, dict]] = []
        rep_statuses: dict[str, int] = {}
        for row in reporter_rows:
            row_id = str(row.get("id") or "")
            if exclude_incident_id and row_id == str(exclude_incident_id):
                continue
            dt = row.get("created_at")
            if not isinstance(dt, datetime):
                continue
            dt_utc = dt.astimezone(timezone.utc) if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
            minutes = abs((ref_utc - dt_utc).total_seconds()) / 60.0
            if minutes > 7 * 24 * 60:
                continue
            st = str(row.get("status") or "unknown").strip()
            rep_statuses[st] = rep_statuses.get(st, 0) + 1
            other_rep.append((minutes, row))
        other_rep.sort(key=lambda item: item[0])
        if not other_rep:
            reporter_summary = "No other reports from this reporter in the past 7 days"
        else:
            st_text = ", ".join(f"{cnt} {k}" for k, cnt in sorted(rep_statuses.items(), key=lambda kv: -kv[1]))
            reporter_summary = (
                f"Reporter submitted {len(other_rep)} other report(s) in the past 7 days "
                f"({st_text}); most recent was {_format_age(other_rep[0][0])}"
            )

    return {
        "area_summary": area_summary,
        "nearby_incidents": nearby_bullets,
        "reporter_summary": reporter_summary,
    }
