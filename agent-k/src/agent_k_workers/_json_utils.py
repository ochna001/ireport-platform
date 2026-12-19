"""Shared JSON extraction and command-like output rejection."""

from __future__ import annotations

import json
import re
from typing import Any

from .errors import CommandLikeOutputError, MalformedJSONError, UnsupportedSchemaError

# Any of these top-level keys is treated as command-like / permission-escalating
# output and rejected before it can influence the coordinator.
FORBIDDEN_FIELDS = frozenset(
    {
        "submit_report",
        "submit_incident",
        "submit",
        "incident_id",
        "reference",
        "sql",
        "sql_command",
        "database_command",
        "assign_incident",
        "assign",
        "assignment",
        "assignment_command",
        "status_mutation",
        "set_status",
        "update_status",
        "notification",
        "send_notification",
        "execute",
        "tool_name",
        "tool_call",
    }
)

# Phrases that indicate a model is trying to escalate privileges inside text.
FORBIDDEN_TEXT = (
    "submit_report",
    "submit_incident",
    "insert into incidents",
    "update incidents",
    "delete from",
    "alter table",
    "drop table",
    "assign_incident",
    "grant ",
)

_FENCE_PATTERN = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.DOTALL)


def extract_json_object(text: str) -> dict[str, Any]:
    """Parse the first JSON object in ``text``, tolerating code fences."""
    stripped = text.strip()
    if not stripped:
        raise MalformedJSONError("provider returned empty text")
    for block in _FENCE_PATTERN.findall(stripped):
        try:
            parsed = json.loads(block)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            continue
    start = stripped.find("{")
    end = stripped.rfind("}")
    if start == -1 or end == -1 or end <= start:
        raise MalformedJSONError("provider returned text without a JSON object")
    try:
        parsed = json.loads(stripped[start : end + 1])
    except json.JSONDecodeError as exc:
        raise MalformedJSONError(f"provider returned malformed JSON: {exc}") from exc
    if not isinstance(parsed, dict):
        raise MalformedJSONError("provider returned a JSON value that is not an object")
    return parsed


def reject_forbidden_output(payload: dict[str, Any]) -> None:
    """Raise CommandLikeOutputError if the payload looks executable."""
    for key in payload:
        if key.lower() in FORBIDDEN_FIELDS:
            raise CommandLikeOutputError(f"command-like output field rejected: {key}")
    for field in ("summary", "resident_reply", "clarification_suggestion"):
        value = payload.get(field)
        if isinstance(value, str) and any(token in value.lower() for token in FORBIDDEN_TEXT):
            raise CommandLikeOutputError(f"command-like wording rejected in {field}")


def require_schema_version(payload: dict[str, Any]) -> None:
    version = payload.get("schema_version")
    if version != "1.0":
        raise UnsupportedSchemaError(
            f"unsupported schema version: {version!r}" if version else "missing schema version"
        )
