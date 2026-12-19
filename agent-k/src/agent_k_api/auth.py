"""Authentication for the Agent K FastAPI transport.

Two independent credentials are accepted, and they are never mixed:

- ``X-API-Key``  — the Phase 3 *trusted service* credential. Constant-time
  comparison (``hmac.compare_digest``), generic 401 that never reveals which key
  is expected. It grants transport access only; it never establishes a resident
  identity, so resident-owned routes still fail closed behind it.
- ``Authorization: Bearer <resident access token>`` — the Phase 4 *resident*
  credential used by the mobile app, which must never hold the internal API key
  or a Supabase service-role key. The token is validated against the existing
  Supabase project and the resident UUID is derived from that validated response
  only.

The resolved resident id is stashed on the request scope so the route layer can
read it without ever consulting a caller-selected body/query/header field. A
small allowlist of unauthenticated paths (only ``/health``) is exempt. No key or
token is ever printed, logged, or echoed in a response.
"""

from __future__ import annotations

import hmac
from typing import Iterable

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse

from .supabase_auth import bearer_token

RESIDENT_ID_SCOPE_KEY = "agent_k_resident_id"
SERVICE_AUTH_SCOPE_KEY = "agent_k_service_authenticated"


def key_matches(expected: str, supplied: str) -> bool:
    if not expected:
        return False
    return hmac.compare_digest(expected.encode("utf-8"), supplied.encode("utf-8"))


class ApiKeyMiddleware(BaseHTTPMiddleware):
    def __init__(
        self,
        app,
        *,
        api_key: str,
        exempt_paths: Iterable[str] = ("/health",),
        resident_auth=None,
    ) -> None:
        super().__init__(app)
        self._api_key = api_key
        self._exempt = set(exempt_paths)
        self._resident_auth = resident_auth

    async def dispatch(self, request: Request, call_next):
        if request.url.path in self._exempt:
            return await call_next(request)

        service_ok = key_matches(
            self._api_key, request.headers.get("X-API-Key", "")
        )
        if service_ok:
            request.scope.setdefault("state", {})
            request.scope["state"][SERVICE_AUTH_SCOPE_KEY] = True

        resident_id: str | None = None
        if self._resident_auth is not None:
            token = bearer_token(request.headers.get("Authorization"))
            if token is not None:
                resident_id = self._resident_auth.resident_id_for_token(token)

        if resident_id is not None:
            request.scope.setdefault("state", {})
            request.scope["state"][RESIDENT_ID_SCOPE_KEY] = resident_id
        elif not service_ok:
            # Neither a trusted service key nor a valid resident token. One
            # generic response for a missing, malformed, expired, or rejected
            # credential so nothing about the token or Supabase is disclosed.
            return JSONResponse(
                status_code=401,
                content={"detail": "Invalid or missing API key"},
                headers={"WWW-Authenticate": "ApiKey"},
            )

        return await call_next(request)


def resolved_resident_id(request: Request) -> str | None:
    """Read the middleware-resolved resident id off the request scope."""
    state = request.scope.get("state") or {}
    value = state.get(RESIDENT_ID_SCOPE_KEY)
    return value if isinstance(value, str) else None


def service_authenticated(request: Request) -> bool:
    """Whether the trusted server credential passed constant-time validation."""
    state = request.scope.get("state") or {}
    return state.get(SERVICE_AUTH_SCOPE_KEY) is True
