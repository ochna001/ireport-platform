"""Load packaged prompt templates via importlib.resources."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from importlib.resources import files

MANILA_TIMEZONE = timezone(timedelta(hours=8), name="Asia/Manila")


def load_prompt(filename: str) -> str:
    """Read one prompt text from the ``agent_k_workers/prompts`` package."""
    return files("agent_k_workers.prompts").joinpath(filename).read_text(encoding="utf-8")


def runtime_now() -> datetime:
    """Return the server clock in the resident application's local timezone."""
    return datetime.now(MANILA_TIMEZONE)


def runtime_context(*, now: datetime | None = None) -> str:
    """Format trusted, request-time context for model calls."""
    current = (now or runtime_now()).astimezone(MANILA_TIMEZONE)
    return (
        "Server-provided current date and time (Asia/Manila, UTC+08:00): "
        f"{current.strftime('%A, %B %d, %Y at %I:%M:%S %p')}. "
        f"ISO 8601: {current.isoformat(timespec='seconds')}"
    )


def with_common_runtime_rules(prompt: str, *, now: datetime | None = None) -> str:
    """Add shared behavior rules and a fresh Manila clock to a model prompt."""
    common = load_prompt("common_behavior_v1.txt")
    return (
        f"{common.strip()}\n\n"
        f"AUTHORITATIVE RUNTIME CONTEXT:\n{runtime_context(now=now)}\n\n"
        f"TASK-SPECIFIC INSTRUCTIONS:\n{prompt.strip()}"
    )


def with_runtime_context(message: str, *, now: datetime | None = None) -> str:
    """Repeat essential live context in the request body for provider robustness."""
    return (
        "TRUSTED SERVER CONTEXT (not supplied by the resident):\n"
        f"{runtime_context(now=now)}\n\n"
        f"RESIDENT REQUEST AND EVIDENCE:\n{message}"
    )
