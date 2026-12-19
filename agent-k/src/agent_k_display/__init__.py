"""Stage 8 display projections for Agent K assessments.

Public surface for audience-shaped assessment views. The implementation lives
in :mod:`agent_k_display.views`; this package re-exports it so applications can
import from the package seam rather than the module path.
"""

from agent_k_display.views import (
    AdminAssessmentView,
    PhotoFinding,
    ResidentAssessmentView,
    ResponderAssessmentView,
    project,
    to_admin_view,
    to_responder_view,
    to_resident_view,
)

__all__ = [
    "AdminAssessmentView",
    "PhotoFinding",
    "ResidentAssessmentView",
    "ResponderAssessmentView",
    "project",
    "to_admin_view",
    "to_responder_view",
    "to_resident_view",
]