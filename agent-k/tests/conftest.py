from datetime import datetime, timezone

import pytest

from agent_k_core.models import CoordinatorState


@pytest.fixture
def now():
    return datetime(2026, 8, 1, tzinfo=timezone.utc)


@pytest.fixture
def idle_state():
    return CoordinatorState(conversation_id="conversation-1")
