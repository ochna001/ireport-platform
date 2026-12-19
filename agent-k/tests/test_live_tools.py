"""Opt-in live verification against the shared Supabase backend.

These tests are gated behind ``@pytest.mark.live`` and never run in the default
suite. They require the capstone-shared credentials (``.env.capstone-shared``)
and confirm ownership isolation before writing a single synthetic, non-emergency
incident with a fresh UUID idempotency key and a ``local-v2`` marker. The test
incident is left in place (never deleted) so audits can trace it.

Run with: ``AGENT_K_RUN_LIVE_TESTS=1 pytest -m live``
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from pathlib import Path

import pytest

from agent_k_tools.contracts import StatusLookupInput, SubmitReportInput
from agent_k_tools.repo import SupabaseIncidentRepo
from agent_k_tools.tools import (
    append_correction,
    append_evidence,
    lookup_status,
    submit_report,
)

ENV_FILE = Path(r"C:\Projects\ireportAI-v1\.env.capstone-shared")
ENV_FALLBACK = Path(r"C:\Projects\ireportAI-v1\.env.worker")

pytestmark = pytest.mark.live


@pytest.fixture(autouse=True)
def _require_explicit_live_opt_in(monkeypatch):
    """A marker alone must never authorize a production-writing test."""
    if __import__("os").environ.get("AGENT_K_RUN_LIVE_TESTS") != "1":
        pytest.skip("set AGENT_K_RUN_LIVE_TESTS=1 to enable production-writing live tests")


def _load_env() -> dict[str, str]:
    values: dict[str, str] = {}
    for path in (ENV_FILE, ENV_FALLBACK):
        if path.exists():
            for line in path.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    key, _, value = line.partition("=")
                    values[key.strip()] = value.strip()
    return values


def _geofence_point() -> tuple[float, float]:
    """Return a (latitude, longitude) known to be inside Camarines Norte.

    Computed from the shared client boundary
    (``ireport_v1/lib/camarinesNorteBoundary.ts``) by ray-casting a polygon
    centroid (14.039893481454596, 123.10515171372732). Verified live against the
    deployed ``enforce_incident_geofence`` trigger, which rejects coordinates
    outside the province and requires non-null lat/lon.
    """
    return (14.039893481454596, 123.10515171372732)


def _ownership_isolation_ok(env: dict[str, str]) -> tuple[bool, str]:
    expected_owner = env.get("AGENT_K_QUEUE_OWNER", "").strip()
    worker_id = env.get("AI_WORKER_ID", "").strip()
    if expected_owner != "local_capstone_v2":
        return False, "AGENT_K_QUEUE_OWNER is not local_capstone_v2"
    if not worker_id.startswith("agent-k-v2-capstone-local-"):
        return False, "AI_WORKER_ID is not a local capstone worker"
    if env.get("AGENT_K_QUEUE_WRITES_ENABLED", "0").strip() not in {"0", "false"}:
        return False, "AGENT_K_QUEUE_WRITES_ENABLED is not disabled"
    return True, "ownership isolation confirmed"


@pytest.mark.skipif(
    not ENV_FILE.exists() and not ENV_FALLBACK.exists(),
    reason="capstone-shared credentials unavailable",
)
def test_live_shared_supabase_submit_lookup_and_append():
    env = _load_env()
    url = env.get("SUPABASE_URL", "")
    service_key = env.get("SUPABASE_SERVICE_ROLE_KEY", "")
    api_key = env.get("AGENT_K_API_KEY", "")
    if not url or not service_key:
        pytest.skip("SUPABASE_URL or service role key unavailable")

    ok, reason = _ownership_isolation_ok(env)
    assert ok, f"blocked: {reason}"

    repo = SupabaseIncidentRepo(url=url, service_role_key=service_key)
    now = datetime.now(timezone.utc)
    marker = f"local-v2-{uuid.uuid4().hex[:12]}"
    key = f"live-{marker}"
    evidence_operation = f"{marker}:evidence"
    correction_operation = f"{marker}:correction"
    latitude, longitude = _geofence_point()

    # Use one existing profile solely as the owner/FK target for this synthetic
    # row. No profile data is changed or displayed.
    profiles = repo._httpx.get(
        f"{repo._url}/rest/v1/profiles",
        params={"select": "id", "limit": "1"},
        headers=repo._headers(),
        timeout=repo._timeout,
    )
    profiles.raise_for_status()
    profile_rows = profiles.json()
    if not profile_rows:
        pytest.skip("no existing profile is available for owner-bound live verification")
    owner_id = profile_rows[0]["id"]
    wrong_owner_id = str(uuid.uuid4())

    try:
        result = submit_report(
            repo,
            SubmitReportInput(
                idempotency_key=key,
                conversation_id="live-verification",
                report_scope_id=f"live-{marker}",
                reporter_id=owner_id,
                reporter_name="Agent K Phase 3 Live Verification",
                reporter_age=30,
                description=(
                    "Synthetic non-emergency verification row created by the "
                    f"clean Agent K rebuild. Marker: {marker}. Not a real incident."
                ),
                latitude=latitude,
                longitude=longitude,
                location_address="Verification only",
                classification="normal_or_non_emergency",
                created_at=now,
            ),
        )
        assert result.incident_id
        assert result.incident_reference
        assert result.incident_reference.startswith("INC-")

        status = lookup_status(
            repo,
            incident_reference=result.incident_reference,
            owner_id=owner_id,
        )
        assert status is not None
        assert status.incident_id == result.incident_id
        assert status.status in {"ai_routing", "pending"}
        assert lookup_status(
            repo,
            incident_reference=result.incident_reference,
            owner_id=wrong_owner_id,
        ) is None
        assert lookup_status(
            repo,
            incident_reference="INC-2099-99999",
            owner_id=wrong_owner_id,
        ) is None

        replay = submit_report(
            repo,
            SubmitReportInput(
                idempotency_key=key,
                conversation_id="live-verification",
                report_scope_id=f"live-{marker}",
                reporter_id=owner_id,
                reporter_name="Agent K Phase 3 Live Verification",
                reporter_age=30,
                description=(
                    "Synthetic non-emergency verification row created by the "
                    f"clean Agent K rebuild. Marker: {marker}. Not a real incident."
                ),
                latitude=latitude,
                longitude=longitude,
                location_address="Verification only",
                classification="normal_or_non_emergency",
                created_at=now,
            ),
        )
        assert replay.created is False
        assert replay.incident_id == result.incident_id
        assert replay.incident_reference == result.incident_reference
        assert replay.accepted_at == result.accepted_at

        # Lost pre-read race against the real deployed unique index. Forcing the
        # pre-read to miss proves the insert itself is non-destructive: the row
        # must keep its owner and its resident-authored content, and no second
        # row may appear. Under the previous merge-duplicates preference this
        # silently reassigned reporter_id and rewrote the description.
        raced_repo = SupabaseIncidentRepo(url=url, service_role_key=service_key)
        real_find = raced_repo._find_by_idempotency_key
        missed_once = {"done": False}

        def _miss_pre_read_once(lookup_key: str):
            # Model a genuine lost race: the pre-read misses, then the winning row
            # is visible again by the time the conflict is read back.
            if not missed_once["done"]:
                missed_once["done"] = True
                return None
            return real_find(lookup_key)

        raced_repo._find_by_idempotency_key = _miss_pre_read_once  # type: ignore[method-assign]
        with pytest.raises(RuntimeError, match="conflicts with an existing report"):
            submit_report(
                raced_repo,
                SubmitReportInput(
                    idempotency_key=key,
                    conversation_id="live-verification",
                    report_scope_id=f"live-{marker}",
                    reporter_id=wrong_owner_id,
                    reporter_name="Race Probe Should Not Persist",
                    reporter_age=44,
                    description=f"Race probe tampering attempt. Marker: {marker}.",
                    latitude=latitude,
                    longitude=longitude,
                    location_address="Verification only",
                    classification="normal_or_non_emergency",
                    created_at=datetime.now(timezone.utc),
                ),
            )
        raced_rows = repo._httpx.get(
            f"{repo._url}/rest/v1/incidents",
            params={
                "select": "id,reporter_id,reporter_name,description",
                "idempotency_key": f"eq.{key}",
            },
            headers=repo._headers(),
            timeout=repo._timeout,
        )
        raced_rows.raise_for_status()
        raced = raced_rows.json()
        assert len(raced) == 1
        assert raced[0]["id"] == result.incident_id
        assert raced[0]["reporter_id"] == owner_id
        assert raced[0]["reporter_name"] == "Agent K Phase 3 Live Verification"
        assert "Race probe tampering attempt" not in raced[0]["description"]

        evidence = append_evidence(
            repo,
            incident_id=result.incident_id,
            update_text=f"Synthetic evidence verification. Marker: {marker}.",
            operation_key=evidence_operation,
            owner_id=owner_id,
            created_at=now,
        )
        correction = append_correction(
            repo,
            incident_id=result.incident_id,
            update_text=f"Synthetic correction verification. Marker: {marker}.",
            operation_key=correction_operation,
            owner_id=owner_id,
            created_at=now,
        )
        # A fresh repository instance models a process restart. Replays must read
        # the same durable rows instead of appending duplicates.
        restarted_repo = SupabaseIncidentRepo(url=url, service_role_key=service_key)
        evidence_replay = append_evidence(
            restarted_repo,
            incident_id=result.incident_id,
            update_text=f"Synthetic evidence verification. Marker: {marker}.",
            operation_key=evidence_operation,
            owner_id=owner_id,
            created_at=datetime.now(timezone.utc),
        )
        correction_replay = append_correction(
            restarted_repo,
            incident_id=result.incident_id,
            update_text=f"Synthetic correction verification. Marker: {marker}.",
            operation_key=correction_operation,
            owner_id=owner_id,
            created_at=datetime.now(timezone.utc),
        )
        assert evidence.incident_id == result.incident_id
        assert correction.incident_id == result.incident_id
        assert evidence.created is True
        assert correction.created is True
        assert evidence_replay.created is False
        assert correction_replay.created is False
        assert evidence_replay.update_id == evidence.update_id
        assert correction_replay.update_id == correction.update_id
        assert evidence_replay.appended_at == evidence.appended_at
        assert correction_replay.appended_at == correction.appended_at

        rows = repo._httpx.get(
            f"{repo._url}/rest/v1/incident_updates",
            params={
                "select": "id,incident_id,author_id,update_type,update_text,source,visible_to_reporter,created_at",
                "incident_id": f"eq.{result.incident_id}",
                "update_text": f"like.*{marker}*",
                "order": "created_at.asc",
            },
            headers=repo._headers(),
            timeout=repo._timeout,
        )
        rows.raise_for_status()
        updates = rows.json()
        assert len(updates) == 2
        assert {row["update_type"] for row in updates} == {"attachment", "correction"}
        assert all(row["incident_id"] == result.incident_id for row in updates)
        assert all(row["author_id"] == owner_id for row in updates)
        assert all(row["source"] == "citizen" for row in updates)
        assert all(row["visible_to_reporter"] is True for row in updates)

        persisted = repo._httpx.get(
            f"{repo._url}/rest/v1/incidents",
            params={
                "select": "id,incident_reference,reporter_id,description,idempotency_key,status",
                "id": f"eq.{result.incident_id}",
                "limit": "1",
            },
            headers=repo._headers(),
            timeout=repo._timeout,
        )
        persisted.raise_for_status()
        incident_rows = persisted.json()
        assert len(incident_rows) == 1
        assert incident_rows[0]["reporter_id"] == owner_id
        assert incident_rows[0]["description"].endswith("Not a real incident.")
        assert incident_rows[0]["status"] in {"ai_routing", "pending"}
    finally:
        # The synthetic verification incident is intentionally left in place for
        # audit traceability. It is never deleted and never escalated.
        pass
