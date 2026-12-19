"""Phase 4 resident identity: validate a Supabase resident access token.

The resident mobile app never holds Agent K's internal API key and never holds a
Supabase service-role key. It sends the resident's own Supabase access token as
``Authorization: Bearer <token>``. This module turns that token into a
server-derived resident UUID by asking the existing Supabase project's auth
endpoint, and nothing else.

Hard rules enforced here:

- The resident UUID is taken only from the validated Supabase response body.
  No ``reporter_id``/``owner_id``/``author_id`` field from a caller is ever read.
- Every failure mode (missing, malformed, expired, rejected, network error,
  timeout, unexpected body) resolves to ``None`` so the caller fails closed.
- Nothing about the token or the upstream error is logged, returned, or raised.
  Tokens are never used as cache keys in cleartext; only a digest is retained.
- Every upstream call is bounded by an explicit timeout.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

_BEARER_PREFIX = "bearer "
DEFAULT_TIMEOUT_SECONDS = 5.0
DEFAULT_CACHE_TTL_SECONDS = 30.0
MAX_CACHE_ENTRIES = 256
MAX_TOKEN_LENGTH = 4096


def bearer_token(authorization_header: str | None) -> str | None:
    """Extract a bearer token from an ``Authorization`` header value.

    Returns ``None`` for a missing header, a non-bearer scheme, an empty token,
    or an implausibly long value (which is rejected before any network call).
    """
    if not authorization_header:
        return None
    header = authorization_header.strip()
    if len(header) > MAX_TOKEN_LENGTH:
        return None
    if not header[: len(_BEARER_PREFIX)].lower() == _BEARER_PREFIX:
        return None
    token = header[len(_BEARER_PREFIX) :].strip()
    return token or None


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class SupabaseResidentAuth:
    """Resolve a resident UUID from a Supabase resident access token.

    ``anon_key`` is the project's public anon key (safe to hold server-side and
    already public in the mobile app); a service-role key is never required and
    must never be passed here.
    """

    def __init__(
        self,
        *,
        url: str,
        anon_key: str,
        timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
        cache_ttl_seconds: float = DEFAULT_CACHE_TTL_SECONDS,
        httpx_client=None,
        now_fn=None,
    ) -> None:
        self._url = url.rstrip("/")
        self._anon_key = anon_key
        self._timeout = timeout_seconds
        self._cache_ttl = cache_ttl_seconds
        self._httpx = httpx_client or self._import_httpx()
        self._now = now_fn or (lambda: datetime.now(timezone.utc))
        self._cache: dict[str, tuple[str, datetime]] = {}

    @staticmethod
    def _import_httpx():
        import httpx

        return httpx

    # -- cache ---------------------------------------------------------------

    def _cached(self, key: str) -> str | None:
        entry = self._cache.get(key)
        if entry is None:
            return None
        resident_id, expires_at = entry
        if self._now() >= expires_at:
            self._cache.pop(key, None)
            return None
        return resident_id


    def _remember(self, key: str, resident_id: str) -> None:
        if self._cache_ttl <= 0:
            return
        if len(self._cache) >= MAX_CACHE_ENTRIES:
            self._cache.clear()
        expires_at = self._now() + timedelta(seconds=self._cache_ttl)
        self._cache[key] = (resident_id, expires_at)

    # -- public interface ----------------------------------------------------

    def resident_id_for_token(self, token: str | None) -> str | None:
        """Return the validated resident UUID, or ``None`` on any failure."""
        if not token or len(token) > MAX_TOKEN_LENGTH:
            return None
        if not self._url or not self._anon_key:
            return None
        key = _digest(token)
        cached = self._cached(key)
        if cached is not None:
            return cached
        resident_id = self._fetch_resident_id(token)
        if resident_id is None:
            return None
        self._remember(key, resident_id)
        return resident_id

    def _fetch_resident_id(self, token: str) -> str | None:
        try:
            response = self._httpx.get(
                f"{self._url}/auth/v1/user",
                headers={
                    "apikey": self._anon_key,
                    "Authorization": f"Bearer {token}",
                    "Accept": "application/json",
                },
                timeout=self._timeout,
            )
        except Exception:  # noqa: BLE001 - never surface transport detail
            return None
        if getattr(response, "status_code", None) != 200:
            return None
        try:
            body = response.json()
        except Exception:  # noqa: BLE001 - malformed body fails closed
            return None
        if not isinstance(body, dict):
            return None
        resident_id = body.get("id")
        if not isinstance(resident_id, str):
            return None
        resident_id = resident_id.strip()
        if not resident_id:
            return None
        # A soft-deleted or banned user must not be treated as a valid resident.
        if body.get("deleted_at") or body.get("banned_until"):
            return None
        return resident_id


@dataclass(frozen=True)
class AdminIdentity:
    """Server-derived Admin actor; never populated from request fields."""

    user_id: str
    role: str
    agency_id: int | None = None
    station_id: int | None = None


class SupabaseAdminAuth(SupabaseResidentAuth):
    """Validate a Supabase session and resolve its own authorized profile."""

    ALLOWED_ROLES = frozenset({"Admin", "Chief", "Desk Officer"})

    def identity_for_token(self, token: str | None) -> AdminIdentity | None:
        user_id = self.resident_id_for_token(token)
        if user_id is None or token is None:
            return None
        try:
            response = self._httpx.get(
                f"{self._url}/rest/v1/profiles",
                params={"select": "id,role,agency_id,station_id,email,account_disabled", "id": f"eq.{user_id}", "limit": "1"},
                headers={"apikey": self._anon_key, "Authorization": f"Bearer {token}", "Accept": "application/json"},
                timeout=self._timeout,
            )
            if getattr(response, "status_code", None) != 200:
                return None
            rows = response.json()
        except Exception:  # noqa: BLE001 - authorization fails closed
            return None
        if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
            return None
        row = rows[0]
        if row.get("id") != user_id or row.get("role") not in self.ALLOWED_ROLES or row.get("account_disabled"):
            return None
        agency_id = row.get("agency_id") if isinstance(row.get("agency_id"), int) else None
        station_id = row.get("station_id") if isinstance(row.get("station_id"), int) else None
        # Legacy schema stores the dedicated PIN Admin audit profile as Chief.
        # Elevate only that unscoped identity with an Auth-admin-controlled
        # marker fetched from Supabase, never renderer fields/user_metadata.
        if (row.get("email") == "pin-admin@system.ireport.local"
                and agency_id is None and station_id is None and row["role"] == "Chief"):
            try:
                user_response = self._httpx.get(
                    f"{self._url}/auth/v1/user",
                    headers={"apikey": self._anon_key, "Authorization": f"Bearer {token}"},
                    timeout=self._timeout,
                )
                user = user_response.json() if user_response.status_code == 200 else {}
                if (user.get("id") == user_id and user.get("email") == row["email"]
                        and user.get("app_metadata", {}).get("ireport_pin_admin") is True):
                    return AdminIdentity(user_id=user_id, role="Admin")
            except Exception:  # noqa: BLE001 - never infer Admin from a failed verification
                return None
        return AdminIdentity(user_id=user_id, role=row["role"], agency_id=agency_id, station_id=station_id)


__all__ = ["AdminIdentity", "SupabaseAdminAuth", "SupabaseResidentAuth", "bearer_token"]
