"""Phase 3 authoritative tools: the only path that writes authoritative data.

These tools sit outside the pure Phase 1 core and the untrusted Phase 2 workers.
They wrap an injected repository boundary (a deterministic in-memory fake for the
default test suite, and a real Supabase-backed repository for the gated live
path). They enforce the Phase 3 invariants: one confirmed submission produces
exactly one incident and one canonical receipt; evidence and corrections are
append-only and never create or overwrite an incident.
"""

from .contracts import (
    AppendResult,
    AppendUpdate,
    IncidentNotFoundError,
    StatusLookupInput,
    StatusLookupResult,
    SubmitReportInput,
    SubmitReportResult,
)
from .repo import FakeIncidentRepo, IncidentRepository
from .tools import append_correction, append_evidence, lookup_status, submit_report

__all__ = [
    "AppendResult",
    "AppendUpdate",
    "FakeIncidentRepo",
    "IncidentNotFoundError",
    "IncidentRepository",
    "StatusLookupInput",
    "StatusLookupResult",
    "SubmitReportInput",
    "SubmitReportResult",
    "append_correction",
    "append_evidence",
    "lookup_status",
    "submit_report",
]
