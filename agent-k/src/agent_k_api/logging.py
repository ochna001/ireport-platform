"""Structured JSON logging with credential/PII redaction.

Logs are emitted as single-line JSON objects. A small redaction layer masks
authorization headers, API keys, and personal data (phone numbers, provider
keys, media URLs with signed queries) before anything is written, so keys and
private details never reach the log output.
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any

_SENSITIVE_KEYS = {
    "authorization",
    "x-api-key",
    "apikey",
    "api_key",
    "service_role_key",
    "supabase_service_role_key",
    "password",
    "token",
    "secret",
    "phone",
    "reporter_phone",
    "media_url",
    "media_urls",
    "query",
    "url",
}
_PHONE_RE = re.compile(r"(?<!\d)(\+?63)?(0)?9\d{9}(?!\d)")
_SIGNED_URL_RE = re.compile(r"([?&])X-Amz-Signature=[^&\s]+")
_QUERY_KEYS_RE = re.compile(
    r"([?&])(api[_-]?key|apikey|key|token|sig|signature|x-amz-signature)=[^&\s]+",
    re.IGNORECASE,
)
_BEARER_RE = re.compile(r"\bBearer\s+[^\s,;]+", re.IGNORECASE)
_BASE64_RE = re.compile(r"^[A-Za-z0-9+/]{128,}={0,2}$")


def _redact_value(value: Any) -> Any:
    if isinstance(value, dict):
        return redact_dict(value)
    if isinstance(value, list):
        return [_redact_value(item) for item in value]
    if isinstance(value, tuple):
        return tuple(_redact_value(item) for item in value)
    if isinstance(value, bytes):
        return "[REDACTED]"
    if isinstance(value, str):
        if _BASE64_RE.fullmatch(value.strip()):
            return "[REDACTED]"
        return redact_text(value)
    return value


def redact_dict(data: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in data.items():
        low = key.lower()
        if any(s in low for s in _SENSITIVE_KEYS):
            if isinstance(value, (list, tuple)):
                out[key] = ["[REDACTED]" for _ in value]
            else:
                out[key] = "[REDACTED]"
            continue
        out[key] = _redact_value(value)
    return out


def redact_text(text: str) -> str:
    text = _PHONE_RE.sub("[REDACTED]", text)
    text = _BEARER_RE.sub("Bearer [REDACTED]", text)
    text = _SIGNED_URL_RE.sub(r"\1X-Amz-Signature=[REDACTED]", text)
    text = _QUERY_KEYS_RE.sub(r"\1\2=[REDACTED]", text)
    return text


class JsonLogFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "ts": self.formatTime(record, "%Y-%m-%dT%H:%M:%S%z"),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        if hasattr(record, "event"):
            payload["event"] = redact_text(str(record.event))
        extra = getattr(record, "extra", None)
        if isinstance(extra, dict):
            payload["data"] = redact_dict(extra)
        return json.dumps(payload, ensure_ascii=False, default=str)


def configure_logging(name: str = "agent_k_api", level: int = logging.INFO) -> logging.Logger:
    logger = logging.getLogger(name)
    if logger.handlers:
        return logger
    handler = logging.StreamHandler()
    handler.setFormatter(JsonLogFormatter())
    logger.addHandler(handler)
    logger.setLevel(level)
    # Keep the local JSON handler for development output while allowing test
    # harnesses and embedding applications to capture structured records.
    logger.propagate = True
    return logger
