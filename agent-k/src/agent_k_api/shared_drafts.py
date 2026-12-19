"""Service-only Supabase storage for drafts that can move between hosts."""

from uuid import uuid4

import httpx


class DraftStoreUnavailable(RuntimeError):
    pass


class SharedDraftStore:
    def __init__(self, *, url: str, service_role_key: str) -> None:
        self.client = httpx.Client(
            base_url=f"{url.rstrip('/')}/rest/v1/",
            headers={"apikey": service_role_key, "Authorization": f"Bearer {service_role_key}"},
            timeout=6,
        )

    def _request(self, method: str, path: str, **kwargs) -> httpx.Response:
        try:
            result = self.client.request(method, path, **kwargs)
            result.raise_for_status()
            return result
        except httpx.HTTPError as exc:
            raise DraftStoreUnavailable("shared draft storage is unavailable") from exc

    @staticmethod
    def _identity(conversation_id: str, owner_id: str) -> dict[str, str]:
        return {"conversation_id": f"eq.{conversation_id}", "owner_id": f"eq.{owner_id}"}

    def read(self, conversation_id: str, owner_id: str) -> dict | None:
        records = self._request(
            "GET", "agent_k_draft_sessions",
            params={**self._identity(conversation_id, owner_id), "select": "snapshot"},
        ).json()
        return records[0]["snapshot"] if records else None

    def insert(self, snapshots: list[dict]) -> None:
        if not snapshots:
            return
        self._request(
            "POST", "agent_k_draft_sessions",
            params={"on_conflict": "conversation_id"},
            json=[{
                "conversation_id": snapshot["conversation_id"],
                "owner_id": snapshot["owner_id"],
                "snapshot": snapshot,
            } for snapshot in snapshots],
            headers={"Prefer": "resolution=ignore-duplicates,return=minimal"},
        )

    def claim(self, conversation_id: str, owner_id: str) -> tuple[str, dict | None]:
        lease_id = str(uuid4())
        snapshot = self._request(
            "POST", "rpc/agent_k_claim_draft",
            json={"draft_id": conversation_id, "draft_owner": owner_id, "request_id": lease_id},
        ).json()
        return lease_id, snapshot

    def save(self, snapshot: dict, lease_id: str) -> None:
        rows = self._request(
            "PATCH", "agent_k_draft_sessions",
            params={
                **self._identity(snapshot["conversation_id"], snapshot["owner_id"]),
                "lease_id": f"eq.{lease_id}",
                "select": "conversation_id",
            },
            json={"snapshot": snapshot, "lease_id": None, "lease_expires_at": None},
            headers={"Prefer": "return=representation"},
        ).json()
        if not rows:
            raise DraftStoreUnavailable("draft was claimed by another request")

    def release(self, conversation_id: str, owner_id: str, lease_id: str) -> None:
        self._request(
            "PATCH", "agent_k_draft_sessions",
            params={**self._identity(conversation_id, owner_id), "lease_id": f"eq.{lease_id}"},
            json={"lease_id": None, "lease_expires_at": None},
            headers={"Prefer": "return=minimal"},
        )
