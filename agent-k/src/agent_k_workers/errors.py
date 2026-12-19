"""Typed worker errors. Retryability is explicit and bounded."""

from __future__ import annotations


class WorkerError(Exception):
    """Base class for all Phase 2 worker errors."""


class ProviderError(WorkerError):
    """A provider returned an unusable response."""


class ProviderTransportError(ProviderError):
    """Connection-level failure that may be transient."""


class ProviderTimeoutError(ProviderTransportError):
    """Request timed out; retryable within the configured bound."""


class ProviderRateLimitError(ProviderTransportError):
    """HTTP 429; retryable within the configured bound."""


class ProviderServerError(ProviderTransportError):
    """HTTP 5xx; retryable within the configured bound."""


class ProviderClientError(ProviderError):
    """HTTP 4xx other than 408/429; not retried."""

    def __init__(self, message: str = "", *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class WorkerValidationError(WorkerError):
    """Schema/validation failure in worker output; never retried."""


class MalformedJSONError(WorkerValidationError):
    """The provider returned text that is not valid JSON."""


class MissingFieldsError(WorkerValidationError):
    """The provider returned JSON missing required fields."""


class UnsupportedSchemaError(WorkerValidationError):
    """The provider returned an unsupported schema version."""


class CommandLikeOutputError(WorkerValidationError):
    """The provider emitted command-like or permission-escalating output."""


class OversizedTextError(WorkerValidationError):
    """Input text exceeded the configured bound."""


class UnsupportedMediaError(WorkerValidationError):
    """Media references exceeded the bound or could not be resolved."""


def is_retryable(exc: BaseException) -> bool:
    """Only transient transport failures retry: timeouts, connection
    failures, 408/429, and 5xx. Client and validation errors never retry.

    ``ProviderTransportError`` is the base of the three transient classes and
    is also raised directly for connection-level failures (DNS/refused), which
    are explicitly transient. ``ProviderClientError`` and
    ``WorkerValidationError`` are not transport errors and are not retried.
    """
    return isinstance(exc, ProviderTransportError)
