from datetime import datetime, timedelta, timezone

from agent_k_tools.related import (
    RelatedReportCandidate,
    RelatedReportQuery,
    rank_related_reports,
)


NOW = datetime(2026, 8, 7, 2, 0, tzinfo=timezone.utc)


def _candidate(
    *,
    incident_id: str,
    description: str,
    minutes_ago: int,
    latitude: float,
    address: str,
    incident_type: str = "fire",
):
    return RelatedReportCandidate(
        incident_id=incident_id,
        reference=f"INC-2026-{incident_id}",
        description=description,
        latitude=latitude,
        longitude=123.10515,
        location_address=address,
        reported_at=NOW - timedelta(minutes=minutes_ago),
        incident_type=incident_type,
        status="pending",
    )


def test_related_reports_are_distinguished_and_remain_advisory():
    query = RelatedReportQuery(
        description="Thick smoke behind the public market",
        latitude=14.03989,
        longitude=123.10515,
        location_address="Daet Public Market, Barangay 7",
        report_time=NOW,
        incident_type="fire",
    )
    results = rank_related_reports(query, [
        _candidate(
            incident_id="00001",
            description="Thick smoke behind Daet public market",
            minutes_ago=10,
            latitude=14.0402,
            address="Daet Public Market, Barangay 7",
        ),
        _candidate(
            incident_id="00002",
            description="Smoke rising from a stall beside the market",
            minutes_ago=35,
            latitude=14.0430,
            address="Daet Public Market",
        ),
        _candidate(
            incident_id="00003",
            description="A stalled truck is blocking one lane",
            minutes_ago=90,
            latitude=14.0440,
            address="Vinzons Avenue",
            incident_type="obstruction_or_utility_hazard",
        ),
    ])

    categories = {item.reference: item.relationship_category for item in results}
    assert categories["INC-2026-00001"] == "possible_duplicate"
    assert categories["INC-2026-00002"] == "corroborating_report"
    assert categories["INC-2026-00003"] == "potentially_unrelated_nearby_report"
    assert all("Human review is required" in item.explanation for item in results)
    assert all(item.visual_similarity is None for item in results)
    assert all("visual similarity unavailable" in item.matching_signals for item in results)


def test_far_reports_and_the_current_incident_are_not_returned():
    query = RelatedReportQuery(
        description="Smoke near the market",
        latitude=14.03989,
        longitude=123.10515,
        location_address="Daet Public Market",
        report_time=NOW,
        incident_type="fire",
        exclude_incident_id="self",
    )
    results = rank_related_reports(query, [
        _candidate(
            incident_id="self", description="Smoke near the market", minutes_ago=2,
            latitude=14.0399, address="Daet Public Market",
        ),
        _candidate(
            incident_id="far", description="Smoke near another market", minutes_ago=5,
            latitude=14.2, address="Labo Market",
        ),
    ])
    assert results == ()


def test_visual_similarity_is_only_claimed_when_both_signatures_exist():
    query = RelatedReportQuery(
        description="Smoke", latitude=14.0, longitude=123.0,
        report_time=NOW, visual_signature={"fire": 0.9, "flood": 0.1},
    )
    candidate = RelatedReportCandidate(
        incident_id="1", reference="INC-1", description="Smoke",
        latitude=14.0001, longitude=123.0, reported_at=NOW,
        visual_signature={"fire": 0.8, "flood": 0.2},
    )
    result = rank_related_reports(query, [candidate])[0]
    assert result.visual_similarity is not None
    assert "visual signature compared" in result.matching_signals


def test_text_and_classification_can_retrieve_when_location_is_missing():
    query = RelatedReportQuery(
        description="Electrical smoke coming from a utility pole",
        report_time=NOW,
        incident_type="obstruction_or_utility_hazard",
    )
    candidate = RelatedReportCandidate(
        incident_id="1", reference="INC-1",
        description="Electrical smoke from the utility pole",
        reported_at=NOW - timedelta(minutes=15),
        incident_type="obstruction_or_utility_hazard",
    )
    result = rank_related_reports(query, [candidate])[0]
    assert result.relationship_category == "corroborating_report"
    assert result.distance_meters is None
