"""Typed, advisory-only boundary used by the Admin desktop main process."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal, Protocol
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field
from .supabase_auth import AdminIdentity

ALLOWED_INCIDENT_TYPES = frozenset({
    "drowning", "maritime_incident", "emergency_transport", "special_emergency", "public_safety",
    "water_rescue",
    "fire", "flood", "geohazard_or_structural_damage", "medical_emergency",
    "obstruction_or_utility_hazard", "road_crash", "normal_or_non_emergency",
})


def _as_datetime(value) -> datetime:
    if isinstance(value, datetime):
        return value
    text = str(value or "").strip().replace("Z", "+00:00")
    return datetime.fromisoformat(text)


class AdminContract(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class AdminReanalysisRequest(AdminContract):
    reason: str | None = Field(default=None, max_length=500)


class CallSummarizeRequest(AdminContract):
    transcript: str | list[dict[str, str | None]]
    reporter_name: str | None = Field(default=None, max_length=100)
    reporter_phone: str | None = Field(default=None, max_length=50)
    incident_location: str | None = Field(default=None, max_length=500)
    reporter_location: str | None = Field(default=None, max_length=500)
    dispatcher_notes: str | None = Field(default=None, max_length=2000)
    call_started_at: str | None = None
    call_ended_at: str | None = None


class CallSummaryDraft(AdminContract):
    description: str = Field(min_length=1, max_length=4000)
    hazards: tuple[str, ...] = ()
    severity: int | None = Field(default=None, ge=1, le=5)
    confidence: float | None = Field(default=None, ge=0, le=1)
    missing_info: tuple[str, ...] = ()
    rationale: str | None = None
    draft_status: Literal["review_required"] = "review_required"


class AdvisoryTriage(AdminContract):
    incident_id: str
    assessment_version: int = Field(ge=1)
    incident_type: str | None = None
    emergency_state: Literal[
        "confirmed_emergency", "possible_emergency", "non_emergency", "insufficient_information"
    ]
    summary: str | None = None
    hazards: tuple[str, ...] = ()
    missing_information: tuple[str, ...] = ()
    confidence: float | None = Field(default=None, ge=0, le=1)
    severity: int | None = Field(default=None, ge=1, le=5)
    urgency: str | None = None
    dispatch_priority: int | None = Field(default=None, ge=1, le=5)
    assessment_source: Literal["ai"] = "ai"
    is_current: bool = True
    created_at: datetime


class AdminAnalyzer(Protocol):
    def reanalyze(self, incident: dict) -> dict: ...
    def summarize_call(self, request: CallSummarizeRequest) -> CallSummaryDraft: ...


class AdminIncidentStore(Protocol):
    def get_incident(self, incident_id: str, identity: AdminIdentity) -> dict | None: ...
    def get_triage(self, incident_id: str) -> AdvisoryTriage | None: ...
    def save_triage(
        self,
        triage: AdvisoryTriage,
        *,
        assessment: Any | None = None,
        photo_observations: Any | None = None,
    ) -> AdvisoryTriage: ...


class FakeAdminIncidentStore:
    def __init__(self, incidents: dict[str, dict] | None = None) -> None:
        self.incidents = incidents or {}
        self.triage: dict[str, list[AdvisoryTriage]] = {}

    def get_incident(self, incident_id: str, identity: AdminIdentity) -> dict | None:
        incident = self.incidents.get(incident_id)
        if incident is None:
            return None
        # System Admins review unassigned intake reports before an agency has
        # been approved. Agency/station roles remain scoped to their own rows.
        if identity.role != "Admin" and incident.get("agency_id") != identity.agency_id:
            return None
        station_id = incident.get("station_id")
        return incident if identity.role == "Admin" or station_id is None or station_id == identity.station_id else None

    def get_triage(self, incident_id: str) -> AdvisoryTriage | None:
        rows = self.triage.get(incident_id, [])
        return next((row for row in reversed(rows) if row.is_current), None)

    def save_triage(
        self,
        triage: AdvisoryTriage,
        *,
        assessment: Any | None = None,
        photo_observations: Any | None = None,
    ) -> AdvisoryTriage:
        rows = self.triage.setdefault(triage.incident_id, [])
        for index, current in enumerate(rows):
            if current.is_current:
                rows[index] = current.model_copy(update={"is_current": False})
        saved = triage.model_copy(update={"assessment_version": len(rows) + 1, "is_current": True})
        rows.append(saved)
        return saved


class SupabaseAdminIncidentStore:
    """Service-role store whose only Admin mutation is advisory triage."""

    def __init__(self, *, url: str, service_role_key: str, httpx_client=None, timeout_seconds: float = 15) -> None:
        import httpx
        self._url = url.rstrip("/")
        self._key = service_role_key
        self._httpx = httpx_client or httpx
        self._timeout = timeout_seconds

    def _headers(self) -> dict[str, str]:
        return {"apikey": self._key, "Authorization": f"Bearer {self._key}", "Content-Type": "application/json"}

    def get_incident(self, incident_id: str, identity: AdminIdentity) -> dict | None:
        params = {
            # The live incidents table derives agency scope from the assigned
            # station; it does not have incident-level agency_id/station_id
            # columns.
            "select": "id,description,latitude,longitude,location_address,media_urls,created_at,assigned_station_id,report_context,reporter_id,reporter_latitude,reporter_longitude,agency_type,status",
            "id": f"eq.{incident_id}",
            "limit": "1",
        }
        # Global Admin must be able to inspect unknown/unassigned intake rows.
        # Chief and Desk Officer remain constrained to their server-derived
        # agency; that scope is checked against the assigned station after
        # retrieving the incident because incidents have no agency_id column.
        if identity.role != "Admin":
            if identity.agency_id is None:
                return None
        response = self._httpx.get(
            f"{self._url}/rest/v1/incidents",
            params=params,
            headers=self._headers(), timeout=self._timeout,
        )
        response.raise_for_status()
        rows = response.json()
        if not rows:
            return None
        row = rows[0]
        if identity.role == "Admin":
            return row
        # A routed station can review evidence before any field assignment exists.
        try:
            route_response = self._httpx.get(f"{self._url}/rest/v1/incident_intake_routes",
                params={"select": "owner_station_id,target_station_id", "incident_id": f"eq.{incident_id}"},
                headers=self._headers(), timeout=self._timeout)
            if route_response.status_code == 200:
                route_rows = route_response.json()
                route_stations = {station for route in route_rows for station in
                                  (route.get("owner_station_id"), route.get("target_station_id")) if station is not None}
                if route_stations:
                    station_response = self._httpx.get(f"{self._url}/rest/v1/agency_stations",
                        params={"select": "id,agency_id", "id": "in.(" + ",".join(map(str, route_stations)) + ")",
                                "agency_id": f"eq.{identity.agency_id}"}, headers=self._headers(), timeout=self._timeout)
                    if station_response.status_code == 200 and any(identity.station_id is None or
                            station["id"] == identity.station_id for station in station_response.json()):
                        return row
        except Exception:
            pass

        assigned_station_id = row.get("assigned_station_id")
        if assigned_station_id is None:
            return None
        if identity.station_id is not None and assigned_station_id != identity.station_id:
            return None
        station_response = self._httpx.get(
            f"{self._url}/rest/v1/agency_stations",
            params={
                "select": "id,agency_id",
                "id": f"eq.{assigned_station_id}",
                "agency_id": f"eq.{identity.agency_id}",
                "limit": "1",
            },
            headers=self._headers(), timeout=self._timeout,
        )
        station_response.raise_for_status()
        if not station_response.json():
            return None
        return row

    def get_response_evidence(self, incident_id: str):
        from agent_k_tools.resident_evidence import read_resident_evidence
        return read_resident_evidence(self._httpx, url=self._url, headers=self._headers(),
                                     timeout=self._timeout, incident_id=incident_id)

    def _read_current_triage_row(self, incident_id: str) -> dict | None:
        response = self._httpx.get(
            f"{self._url}/rest/v1/incident_triage_assessments",
            params={"select": "*", "incident_id": f"eq.{incident_id}", "is_current": "eq.true", "limit": "1"},
            headers=self._headers(), timeout=self._timeout,
        )
        response.raise_for_status()
        rows = response.json()
        return rows[0] if rows else None

    def get_triage(self, incident_id: str) -> AdvisoryTriage | None:
        row = self._read_current_triage_row(incident_id)
        if row is None:
            return None
        evidence = row.get("evidence") or {}
        metadata = row.get("model_metadata") or {}
        incident_type = row.get("incident_type")
        emergency_state = row.get("emergency_state") or evidence.get("emergency_state")
        if emergency_state not in {
            "confirmed_emergency", "possible_emergency", "non_emergency", "insufficient_information"
        }:
            emergency_state = (
                "non_emergency" if incident_type == "normal_or_non_emergency"
                else "possible_emergency" if incident_type in ALLOWED_INCIDENT_TYPES
                else "insufficient_information"
            )
        return AdvisoryTriage(
            incident_id=row["incident_id"], assessment_version=row["assessment_version"],
            incident_type=incident_type, emergency_state=emergency_state,
            summary=evidence.get("summary"), hazards=tuple(evidence.get("hazards") or ()),
            missing_information=tuple(evidence.get("missing_information") or ()),
            confidence=metadata.get("confidence"), severity=row.get("severity"),
            urgency=row.get("urgency"), dispatch_priority=row.get("dispatch_priority"),
            created_at=_as_datetime(row["created_at"]),
        )

    def save_triage(
        self,
        triage: AdvisoryTriage,
        *,
        assessment: Any | None = None,
        photo_observations: Any | None = None,
    ) -> AdvisoryTriage:
        # Read the raw current row so a thin admin write carries forward full
        # reasoning when no fresh assessment was produced. A fresh assessment
        # from the analyzer replaces the stored reasoning instead.
        current_row = self._read_current_triage_row(triage.incident_id)
        version = (int(current_row["assessment_version"]) + 1) if current_row else 1
        evidence: dict = {
            "summary": triage.summary, "hazards": list(triage.hazards), "missing_information": list(triage.missing_information), "source": "agent-k-v2-admin",
        }
        if assessment is not None:
            evidence["agent_k_assessment"] = (
                assessment.model_dump(mode="json")
                if hasattr(assessment, "model_dump")
                else assessment
            )
        if photo_observations is not None:
            evidence["agent_k_photo_observations"] = [
                item.model_dump(mode="json") if hasattr(item, "model_dump") else item
                for item in photo_observations
            ]
        if current_row is not None:
            prior_evidence = current_row.get("evidence") or {}
            for key in ("agent_k_assessment", "agent_k_photo_observations"):
                if key not in evidence and key in prior_evidence:
                    evidence[key] = prior_evidence[key]
                    if key == "agent_k_assessment":
                        evidence["agent_k_response_requirements_stale"] = True
        payload = {
            "incident_id": triage.incident_id, "assessment_version": version,
            "assessment_source": "ai", "incident_type": triage.incident_type,
            "severity": triage.severity, "urgency": triage.urgency,
            "dispatch_priority": triage.dispatch_priority,
            "evidence": evidence,
            "model_metadata": {"source": "agent-k-v2-admin", "confidence": triage.confidence},
            "is_current": current_row is None,
        }
        response = self._httpx.post(
            f"{self._url}/rest/v1/incident_triage_assessments",
            params={"on_conflict": "incident_id,assessment_version"},
            headers={**self._headers(), "Prefer": "return=representation,resolution=ignore-duplicates"}, json=payload, timeout=self._timeout,
        )
        response.raise_for_status()
        rows = response.json()
        if not rows:
            # A concurrent writer took this version. Recurse once through the
            # normal fresh-read path rather than modifying its assessment.
            return self.save_triage(
                triage,
                assessment=assessment,
                photo_observations=photo_observations,
            )
        row = rows[0]
        self._httpx.patch(
            f"{self._url}/rest/v1/incident_triage_assessments",
            params={"incident_id": f"eq.{triage.incident_id}", "assessment_version": f"lt.{version}", "is_current": "eq.true"},
            headers={**self._headers(), "Prefer": "return=minimal"}, json={"is_current": False}, timeout=self._timeout,
        ).raise_for_status()
        self._httpx.patch(
            f"{self._url}/rest/v1/incident_triage_assessments",
            params={"incident_id": f"eq.{triage.incident_id}", "assessment_version": f"eq.{version}", "is_current": "eq.false"},
            headers={**self._headers(), "Prefer": "return=minimal"}, json={"is_current": True}, timeout=self._timeout,
        ).raise_for_status()
        return triage.model_copy(update={"assessment_version": row["assessment_version"], "created_at": _as_datetime(row["created_at"])})


class WorkerAdminAnalyzer:
    """Converts untrusted reasoning output into narrow advisory contracts."""

    def __init__(self, worker, *, vision_port=None, evidence_registry=None) -> None:
        self._worker = worker
        self._vision_port = vision_port
        self._registry = evidence_registry

    def _analyze(self, text: str):
        from agent_k_workers.contracts import ReasoningWorkerRequest
        return self._worker.analyze(ReasoningWorkerRequest(conversation_id=f"admin-{uuid4()}", text=text))

    @staticmethod
    def _fact(result, *keys: str) -> str | None:
        wanted = {key.casefold() for key in keys}
        for fact in result.candidate_facts:
            if fact.key.casefold() in wanted:
                return fact.value
        return None

    def reanalyze(self, incident: dict) -> dict:
        description = str(incident.get("description") or "").strip()
        incident_type = None
        summary = None
        hazards: tuple[str, ...] = ()
        missing: tuple[str, ...] = ()
        if self._vision_port is not None and self._registry is not None:
            from agent_k_core.models import AnalyzeEvidence, Fact, FactProvenance, WorkflowStatus
            conversation_id = f"admin-{uuid4()}"
            scope_id = f"scope-{uuid4()}"
            media_urls = tuple(str(url) for url in (incident.get("media_urls") or ()) if url)
            media_urls = tuple(dict.fromkeys((*media_urls, *(str(url) for entry in incident.get("_response_evidence", ()) for url in entry.get("media_urls", ()) if url))))
            media_ids = tuple(f"media-{index}" for index, _ in enumerate(media_urls))
            incident_source_id = str(incident.get("id") or "incident")
            facts = [Fact(key="description", value=description or "No description supplied", source_type="admin_incident", source_id=incident_source_id, confirmation_state=FactProvenance.RESIDENT_REPORTED)]
            from agent_k_tools.resident_evidence import analysis_context_facts
            facts.extend(analysis_context_facts(incident))
            for key in ("latitude", "longitude"):
                if incident.get(key) is not None:
                    facts.append(Fact(key=key, value=str(incident[key]), source_type="admin_incident", source_id=incident_source_id, confirmation_state=FactProvenance.RESIDENT_REPORTED))
            location_address = str(incident.get("location_address") or "").strip()
            if location_address:
                facts.append(Fact(
                    key="location_address",
                    value=location_address,
                    source_type="admin_incident",
                    source_id=incident_source_id,
                    confirmation_state=FactProvenance.RESIDENT_REPORTED,
                ))
            facts.extend(Fact(key=f"media_url:{media_id}", value=url, source_type="admin_incident", source_id=incident_source_id, confirmation_state=FactProvenance.RESIDENT_REPORTED) for media_id, url in zip(media_ids, media_urls))
            facts.extend(Fact(key=f"resident_evidence:{entry['source_id']}", value=entry["text"],
                source_type="resident_message", source_id=entry["source_id"],
                confirmation_state=FactProvenance.RESIDENT_REPORTED)
                for entry in incident.get("_response_evidence", ()) if entry.get("text"))
            self._registry.record_facts(conversation_id=conversation_id, report_scope_id=scope_id, facts=facts)
            result = self._vision_port.analyze(AnalyzeEvidence(
                effect_id=f"effect-{uuid4()}", conversation_id=conversation_id,
                report_scope_id=scope_id, operation_id=f"operation-{uuid4()}",
                expected_state=WorkflowStatus.ANALYZING, created_at=datetime.now(timezone.utc), media_ids=media_ids,
            ))
            incident_type = result.classification
            hazards = tuple(f.value for f in result.candidate_facts if f.key.casefold() in {"hazard", "hazards", "observed_hazard"})
            missing = (result.missing_information,) if result.missing_information else ()
            summary = description or None
            self._registry.forget(conversation_id=conversation_id, report_scope_id=scope_id)
        else:
            result = self._analyze(description)
            raw_type = self._fact(result, "incident_type", "classification", "type")
            incident_type = (raw_type or "").strip().lower() or None
            summary = result.summary
            hazards = tuple(f.value for f in result.candidate_facts if f.key.casefold() in {"hazard", "hazards"})
            missing = tuple(result.missing_facts)
        if incident_type not in ALLOWED_INCIDENT_TYPES:
            incident_type = "normal_or_non_emergency" if "non-emergency" in (summary or "").lower() else None
        analysis = {
            "incident_type": incident_type,
            "emergency_state": "non_emergency" if incident_type == "normal_or_non_emergency" else ("possible_emergency" if incident_type in ALLOWED_INCIDENT_TYPES else "insufficient_information"),
            "summary": summary,
            "hazards": hazards,
            "missing_information": missing,
            "confidence": None,
        }
        # Keep the fresh contextual result separate from the thin triage
        # columns. The admin route persists it into the versioned evidence
        # keys so a successful Gemini fallback becomes the current assessment
        # instead of carrying forward an older Mimo failure.
        fresh_assessment = getattr(result, "incident_assessment", None)
        if fresh_assessment is not None:
            from agent_k_core.incident_types import contextual_assessment_is_usable
            if contextual_assessment_is_usable(fresh_assessment):
                analysis.update(incident_type=fresh_assessment.likely_incident_type, emergency_state="possible_emergency")
            from agent_k_core.response_requirements import compatibility_priority
            response = fresh_assessment.response_requirements
            if response is not None:
                severity, urgency, priority = compatibility_priority(response)
                analysis.update(severity=severity, urgency=urgency, dispatch_priority=priority,
                    summary=fresh_assessment.overview, missing_information=fresh_assessment.missing_information)
                if response.priority in {"immediate_review", "urgent_review"}:
                    analysis["emergency_state"] = "possible_emergency"
            analysis["_assessment"] = fresh_assessment
            analysis["_photo_observations"] = tuple(
                getattr(result, "photo_observations", ()) or ()
            )
        return analysis

    def summarize_call(self, request: CallSummarizeRequest) -> CallSummaryDraft:
        transcript = request.transcript if isinstance(request.transcript, str) else "\n".join(
            f"{line.get('speaker') or 'Caller'}: {line.get('text') or ''}" for line in request.transcript
        )
        context = "\n".join(filter(None, [transcript, request.incident_location, request.dispatcher_notes]))
        result = self._analyze(context)
        description = (result.summary or transcript).strip()[:4000]
        hazards = tuple(f.value for f in result.candidate_facts if f.key.casefold() in {"hazard", "hazards"})
        return CallSummaryDraft(description=description, hazards=hazards, missing_info=tuple(result.missing_facts), rationale="AI-generated draft; review against the transcript.")


def make_triage(incident_id: str, candidate: dict, *, now: datetime | None = None) -> AdvisoryTriage:
    return AdvisoryTriage(incident_id=incident_id, assessment_version=1, created_at=now or datetime.now(timezone.utc), **candidate)
