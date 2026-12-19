"""Lightweight HTTP transport and bounded retry helper.

Uses only the standard library so the adapters add no dependency. The HTTP
callables and the clock are injectable so tests never touch the network.
"""

from __future__ import annotations

import json
import ipaddress
import random
import socket
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable, TypeVar

from .errors import ProviderClientError, ProviderError, ProviderRateLimitError, ProviderTimeoutError, ProviderTransportError

T = TypeVar("T")


@dataclass(frozen=True)
class HttpResponse:
    status: int
    text: str
    headers: dict[str, str] | None = None


def default_http_post(
    url: str,
    payload: dict[str, Any],
    headers: dict[str, str],
    timeout: int,
) -> HttpResponse:
    """POST JSON and return a normalized response. Connection failures raise."""
    data = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = response.read().decode("utf-8", errors="replace")
            return HttpResponse(status=response.status, text=body)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        return HttpResponse(status=exc.code, text=body)
    except TimeoutError as exc:
        raise ProviderTimeoutError(f"request timed out after {timeout}s") from exc
    except urllib.error.URLError as exc:
        raise ProviderTransportError(f"connection failed: {exc.reason}") from exc


def validate_media_url(url: str, *, allowed_hosts: tuple[str, ...] = ("*.supabase.co",)) -> urllib.parse.SplitResult:
    """Validate an iReport Supabase Storage URL before any network connection.

    The resident app uploads to the public ``incident-media`` bucket and sends
    the canonical ``/object/public/`` URL.  Private buckets use
    ``/object/sign/`` URLs instead.  Both forms remain restricted to approved
    Supabase hosts and object-storage paths; arbitrary Supabase REST endpoints
    are still rejected.
    """
    parsed = urllib.parse.urlsplit(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not host or parsed.username or parsed.password:
        raise ProviderTransportError("media URL must use HTTPS with a host")
    if not any(host == rule or (rule.startswith("*.") and host.endswith(rule[1:])) for rule in allowed_hosts):
        raise ProviderTransportError("media URL host is not approved")
    signed = parsed.path.startswith("/storage/v1/object/sign/") and bool(parsed.query)
    public = parsed.path.startswith("/storage/v1/object/public/incident-media/")
    if not (signed or public):
        raise ProviderTransportError("media URL must be an approved object-storage URL")
    return parsed


def _require_public_host(host: str, resolver=socket.getaddrinfo) -> None:
    try:
        addresses = resolver(host, 443, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ProviderTransportError("media host could not be resolved") from exc
    for entry in addresses:
        if not ipaddress.ip_address(entry[4][0]).is_global:
            raise ProviderTransportError("media host resolves to a non-public address")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ProviderTransportError("media redirects are not allowed")


def default_http_get(
    url: str,
    headers: dict[str, str] | None,
    timeout: int,
    *,
    allowed_hosts: tuple[str, ...] = ("*.supabase.co",),
    max_bytes: int = 10 * 1024 * 1024,
    allowed_content_types: tuple[str, ...] = ("image/",),
    resolver=socket.getaddrinfo,
    opener=None,
) -> bytes:
    """Fetch bounded media with an explicit content-type allowlist."""
    parsed = validate_media_url(url, allowed_hosts=allowed_hosts)
    _require_public_host(parsed.hostname or "", resolver=resolver)
    request = urllib.request.Request(url, headers=headers or {})
    try:
        client = opener or urllib.request.build_opener(_NoRedirect())
        with client.open(request, timeout=timeout) as response:
            content_type = (response.headers.get("Content-Type") or "").lower()
            length = response.headers.get("Content-Length")
            if not any(content_type.split(";", 1)[0].strip().startswith(kind) for kind in allowed_content_types):
                raise ProviderTransportError("media response has an unsupported content type")
            if length and int(length) > max_bytes:
                raise ProviderTransportError("media response exceeds download limit")
            body = response.read(max_bytes + 1)
            if len(body) > max_bytes:
                raise ProviderTransportError("media response exceeds download limit")
            return body
    except ProviderTransportError:
        raise
    except TimeoutError as exc:
        raise ProviderTimeoutError(f"media fetch timed out after {timeout}s") from exc
    except urllib.error.URLError as exc:
        raise ProviderTransportError(f"media fetch failed: {exc.reason}") from exc


def bounded_retry(
    call: Callable[[], T],
    *,
    max_retries: int,
    delay_seconds: float,
    sleep: Callable[[float], None],
    retryable: Callable[[BaseException], bool],
    backoff_factor: float = 1.0,
    jitter_ratio: float = 0.0,
) -> tuple[T, int]:
    """Run ``call`` with at most ``max_retries`` bounded retries.

    Only transient errors retry. Returns ``(result, retry_count)``.
    """
    retries = 0
    while True:
        try:
            return call(), retries
        except Exception as exc:  # noqa: BLE001 - retry decision is explicit
            if not retryable(exc) or retries >= max_retries:
                if retries > 0:
                    exc.retry_count = retries
                raise
            retries += 1
            if delay_seconds > 0:
                delay = delay_seconds * backoff_factor ** min(retries - 1, 10)
                if jitter_ratio > 0:
                    delay *= random.uniform(1 - jitter_ratio, 1 + jitter_ratio)
                sleep(min(max(delay_seconds, 8.0), delay))


def no_sleep(_: float) -> None:
    """Inject this to keep tests fast and deterministic."""


def call_with_key_fallback(
    call: Callable[[str], T],
    primary_key: str,
    backup_key: str,
    *,
    max_retries: int,
    delay_seconds: float,
    sleep: Callable[[float], None],
    retryable: Callable[[BaseException], bool],
    backoff_factor: float = 1.0,
    jitter_ratio: float = 0.0,
) -> tuple[T, int, str | None]:
    """Run ``call`` with the primary key; on a key-relevant failure use the
    backup key.

    ``call`` receives the key to use for that attempt. The primary key is tried
    with ``bounded_retry``. If it fails with a key-relevant error (HTTP 429 rate
    limit or HTTP 401/403 authorization) and a backup key is configured, one
    bounded attempt is made with the backup key. Returns
    ``(result, total_retries, backup_key_or_None)`` so callers can record that a
    fallback happened. Non-key failures re-raise unchanged.
    """
    if not primary_key and not backup_key:
        raise ProviderClientError("no provider key is configured", status_code=401)

    def attempt(key: str) -> tuple[T, int]:
        return bounded_retry(
            lambda: call(key),
            max_retries=max_retries,
            delay_seconds=delay_seconds,
            sleep=sleep,
            retryable=retryable,
            backoff_factor=backoff_factor,
            jitter_ratio=jitter_ratio,
        )

    try:
        result, retries = attempt(primary_key)
        return result, retries, None
    except ProviderError as exc:
        if not backup_key:
            raise
        is_key_failure = isinstance(exc, ProviderRateLimitError) or getattr(
            exc, "status_code", None
        ) in (401, 403)
        if not is_key_failure:
            raise
        primary_retries = getattr(exc, "retry_count", 0)
        result, backup_retries = attempt(backup_key)
        return result, primary_retries + backup_retries + 1, backup_key


def call_with_model_fallback(
    call: Callable[[str, str], T],
    models: tuple[str, ...],
    primary_key: str,
    backup_key: str,
    *,
    max_retries: int,
    delay_seconds: float,
    sleep: Callable[[float], None],
    retryable: Callable[[BaseException], bool],
) -> tuple[T, int, str | None, str, tuple[str, ...]]:
    """Try each distinct model in order; retain key failover within a model.

    Move to another model promptly on service failures. Repeated attempts are
    reserved for the final model so an outage cannot multiply retry delays.
    Invalid credentials, bad input and validation errors do not trigger this.
    """
    ordered = tuple(dict.fromkeys(model.strip() for model in models if model.strip()))
    if not ordered:
        raise ProviderClientError('No Gemini model is configured', status_code=400)
    notes: tuple[str, ...] = ()
    attempts = 0
    for index, model in enumerate(ordered):
        try:
            result, retries, backup = call_with_key_fallback(
                lambda key: call(model, key), primary_key, backup_key,
                max_retries=max_retries if index == len(ordered) - 1 else 0,
                delay_seconds=delay_seconds, sleep=sleep, retryable=retryable,
                backoff_factor=2.0, jitter_ratio=0.2,
            )
            return result, attempts + retries, backup, model, notes
        except Exception as exc:
            attempts += getattr(exc, 'retry_count', 0) + 1
            exc.provider_model = model
            exc.provider_notes = notes
            exc.retry_count = attempts - 1
            unavailable = retryable(exc) or (isinstance(exc, ProviderError) and getattr(exc, 'status_code', None) == 404)
            if not unavailable or index == len(ordered) - 1:
                raise
            notes += (f'model_fallback_from:{model}:{type(exc).__name__}',)
