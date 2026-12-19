"""Direct Gemini conversation and assessment worker.

Reuse Agent K's existing structured prompts and validators. The legacy worker
is only shared parsing code here; neither of its Mimo entry points is called.
"""

from __future__ import annotations

import time

from ._transport import call_with_model_fallback, default_http_post
from .contracts import IncidentAssessment, IncidentAssessmentRequest, ProviderMetadata, ReasoningWorkerRequest, ReasoningWorkerResult
from .errors import ProviderError, WorkerValidationError, is_retryable
from .reasoning_mimo import MimoReasoningWorker


class GeminiReasoningWorker(MimoReasoningWorker):
    """Use Gemini directly for resident turns and contextual synthesis."""

    def _provider(self, started: float, *, retry_count: int = 0, backup: bool = False, model: str | None = None, notes: tuple[str, ...] = ()) -> ProviderMetadata:
        return ProviderMetadata(
            provider="gemini",
            model=model or self.settings.gemini_reasoning_model,
            latency_ms=max(0, int((time.monotonic() - started) * 1000)),
            retry_count=retry_count,
            notes=notes + (("used_backup_key",) if backup else ()),
        )

    def _generate(self, request: ReasoningWorkerRequest | IncidentAssessmentRequest, *, assessment: bool = False):
        return call_with_model_fallback(
            lambda model, key: self._call_gemini_once(
                request,
                api_key=key,
                model=model,
                system_prompt=self._assessment_prompt if assessment else None,
                user_message=self._build_assessment_user_message(request) if assessment else None,
            ),
            (self.settings.gemini_reasoning_model, *self.settings.gemini_fallback_models),
            self.settings.gemini_api_key or self.settings.gemini_api_key_backup,
            self.settings.gemini_api_key_backup if self.settings.gemini_api_key else "",
            max_retries=self.settings.gemini_max_retries,
            delay_seconds=self.settings.gemini_retry_delay_seconds,
            sleep=self.sleep,
            retryable=is_retryable,
        )

    def analyze(self, request: ReasoningWorkerRequest) -> ReasoningWorkerResult:
        started = time.monotonic()
        if len(request.text) > self.settings.reasoning_max_text_chars:
            return self._uncertain(started, code="oversized_text", reason="input text exceeds the configured bound")
        if not (self.settings.gemini_api_key or self.settings.gemini_api_key_backup) and self.http_post is default_http_post:
            return self._uncertain(started, code="credential_missing", reason="Gemini API key is not configured")
        try:
            payload, retries, backup, model, notes = self._generate(request)
            provider = self._provider(started, retry_count=retries, backup=backup, model=model, notes=notes)
            try:
                return self._normalize(payload, request, provider)
            except WorkerValidationError as exc:
                result = self._uncertain_from_exception(started, exc)
                return result.model_copy(update={'provider': provider})
        except (WorkerValidationError, ProviderError) as exc:
            return self._uncertain_from_exception(started, exc)

    def assess(self, request: IncidentAssessmentRequest) -> IncidentAssessment:
        started = time.monotonic()
        if len(request.text) > self.settings.reasoning_max_text_chars:
            return self._uncertain_assessment(started, code="oversized_text", reason="input text exceeds the configured bound")
        if not (self.settings.gemini_api_key or self.settings.gemini_api_key_backup) and self.http_post is default_http_post:
            return self._uncertain_assessment(started, code="credential_missing", reason="Gemini API key is not configured")
        provider = None
        try:
            payload, retries, backup, model, notes = self._generate(request, assessment=True)
            provider = self._provider(started, retry_count=retries, backup=backup, model=model, notes=notes)
            return self._normalize_assessment(payload, provider, request)
        except (WorkerValidationError, ProviderError) as exc:
            provider = provider or self._exception_provider(started, exc)
            return self._uncertain_assessment_from_exception(started, exc, provider_metadata=provider)

    def _exception_provider(self, started, exc):
        return self._provider(started, retry_count=getattr(exc, 'retry_count', 0),
                              model=getattr(exc, 'provider_model', None), notes=getattr(exc, 'provider_notes', ()))

    def _uncertain_from_exception(self, started, exc):
        result = super()._uncertain_from_exception(started, exc)
        return result.model_copy(update={'provider': self._exception_provider(started, exc)})

    def _uncertain(self, started, *, code, reason, retry_count=0):
        result = super()._uncertain(started, code=code, reason=reason, retry_count=retry_count)
        return result.model_copy(update={"provider": self._provider(started, retry_count=retry_count)})

    def _uncertain_assessment(self, started, *, code, reason, retry_count=0, provider_metadata=None):
        return super()._uncertain_assessment(
            started, code=code, reason=reason, retry_count=retry_count,
            provider_metadata=provider_metadata or self._provider(started, retry_count=retry_count),
        )
