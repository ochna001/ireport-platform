"""Service-role persistence for consented Agent K conversation transcripts.

Transcript content is stored in the existing Supabase project, which provides
at-rest encryption. The table is service-role-only; resident and Admin access
must go through the owner-/incident-scoped API routes in ``app.py``.
"""

from __future__ import annotations

import base64
import json
import os
from datetime import datetime
from typing import Protocol


class ConversationTranscriptStore(Protocol):
    def purge_expired(self) -> None: ...

    def create(
        self,
        *,
        conversation_id: str,
        resident_id: str,
        consented_at: datetime,
        expires_at: datetime | None,
        incident_id: str | None = None,
    ) -> None: ...

    def append(
        self,
        *,
        event_id: str,
        conversation_id: str,
        resident_id: str,
        role: str,
        content: str,
        created_at: datetime,
    ) -> None: ...

    def link_incident(self, *, conversation_id: str, incident_id: str) -> None: ...

    def get_for_incident(self, *, incident_id: str) -> dict | None: ...

    def record_admin_access(
        self, *, incident_id: str, conversation_id: str, admin_id: str, accessed_at: datetime
    ) -> None: ...


class SupabaseConversationTranscriptStore:
    """Append-only transcript adapter; no resident text is logged by this class."""

    def __init__(
        self,
        *,
        url: str,
        service_role_key: str,
        encryption_key: str,
        httpx_client=None,
        timeout_seconds: float = 15,
    ) -> None:
        import httpx
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM

        try:
            key = base64.urlsafe_b64decode(encryption_key + "=" * (-len(encryption_key) % 4))
        except Exception as exc:
            raise ValueError("transcript encryption key must be URL-safe base64") from exc
        if len(key) != 32:
            raise ValueError("transcript encryption key must decode to 32 bytes")

        self._url = url.rstrip("/")
        self._key = service_role_key
        self._cipher = AESGCM(key)
        self._httpx = httpx_client or httpx
        self._timeout = timeout_seconds

    def _headers(self, *, prefer: str | None = None) -> dict[str, str]:
        headers = {
            "apikey": self._key,
            "Authorization": f"Bearer {self._key}",
            "Content-Type": "application/json",
        }
        if prefer:
            headers["Prefer"] = prefer
        return headers

    def purge_expired(self) -> None:
        response = self._httpx.post(
            f"{self._url}/rest/v1/rpc/cleanup_expired_agent_k_conversations",
            json={},
            headers=self._headers(),
            timeout=self._timeout,
        )
        response.raise_for_status()

    def create(
        self,
        *,
        conversation_id: str,
        resident_id: str,
        consented_at: datetime,
        expires_at: datetime | None,
        incident_id: str | None = None,
    ) -> None:
        response = self._httpx.post(
            f"{self._url}/rest/v1/agent_k_conversation_transcripts",
            json={
                "conversation_id": conversation_id,
                "resident_id": resident_id,
                "incident_id": incident_id,
                "consented_at": consented_at.isoformat(),
                "created_at": consented_at.isoformat(),
                "expires_at": expires_at.isoformat() if expires_at else None,
            },
            headers=self._headers(
                prefer="resolution=ignore-duplicates,return=minimal"
            ),
            timeout=self._timeout,
        )
        response.raise_for_status()

    def append(
        self,
        *,
        event_id: str,
        conversation_id: str,
        resident_id: str,
        role: str,
        content: str,
        created_at: datetime,
    ) -> None:
        nonce = os.urandom(12)
        plaintext = json.dumps(
            {"role": role, "content": content}, separators=(",", ":")
        ).encode("utf-8")
        ciphertext = self._cipher.encrypt(nonce, plaintext, conversation_id.encode("utf-8"))
        response = self._httpx.post(
            f"{self._url}/rest/v1/agent_k_conversation_messages",
            json={
                "event_id": event_id,
                "conversation_id": conversation_id,
                "resident_id": resident_id,
                "nonce": base64.b64encode(nonce).decode("ascii"),
                "ciphertext": base64.b64encode(ciphertext).decode("ascii"),
                "created_at": created_at.isoformat(),
            },
            headers=self._headers(
                prefer="resolution=ignore-duplicates,return=minimal"
            ),
            timeout=self._timeout,
        )
        response.raise_for_status()

    def link_incident(self, *, conversation_id: str, incident_id: str) -> None:
        response = self._httpx.patch(
            f"{self._url}/rest/v1/agent_k_conversation_transcripts",
            params={"conversation_id": f"eq.{conversation_id}"},
            json={"incident_id": incident_id, "expires_at": None},
            headers=self._headers(prefer="return=minimal"),
            timeout=self._timeout,
        )
        response.raise_for_status()

    def get_for_incident(self, *, incident_id: str) -> dict | None:
        response = self._httpx.get(
            f"{self._url}/rest/v1/agent_k_conversation_transcripts",
            params={
                "select": "conversation_id,incident_id,created_at,consented_at,expires_at",
                "incident_id": f"eq.{incident_id}",
                "limit": "1",
            },
            headers=self._headers(),
            timeout=self._timeout,
        )
        response.raise_for_status()
        records = response.json()
        if not records:
            return None
        record = records[0]
        conversation_id = record["conversation_id"]
        messages_response = self._httpx.get(
            f"{self._url}/rest/v1/agent_k_conversation_messages",
            params={
                "select": "event_id,nonce,ciphertext,created_at",
                "conversation_id": f"eq.{conversation_id}",
                "order": "created_at.asc,event_id.asc",
            },
            headers=self._headers(),
            timeout=self._timeout,
        )
        messages_response.raise_for_status()
        messages = []
        for item in messages_response.json():
            nonce = base64.b64decode(item["nonce"], validate=True)
            ciphertext = base64.b64decode(item["ciphertext"], validate=True)
            plaintext = self._cipher.decrypt(
                nonce, ciphertext, conversation_id.encode("utf-8")
            )
            message = json.loads(plaintext)
            messages.append({
                "event_id": item["event_id"],
                "role": message["role"],
                "content": message["content"],
                "created_at": item["created_at"],
            })
        return {**record, "messages": messages}

    def record_admin_access(
        self, *, incident_id: str, conversation_id: str, admin_id: str, accessed_at: datetime
    ) -> None:
        response = self._httpx.post(
            f"{self._url}/rest/v1/agent_k_conversation_access_audit",
            json={
                "incident_id": incident_id,
                "conversation_id": conversation_id,
                "admin_id": admin_id,
                "accessed_at": accessed_at.isoformat(),
            },
            headers=self._headers(prefer="return=minimal"),
            timeout=self._timeout,
        )
        response.raise_for_status()
