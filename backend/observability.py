"""Structured operational spans written to the application's stdout logger."""

from __future__ import annotations

import json
from contextlib import contextmanager
from contextvars import ContextVar
from time import perf_counter
from uuid import uuid4

from pydantic_core import to_json

from backend import config
from backend.integrations.redis.observations import retain, retain_payload
from backend.logger import get_logger

logger = get_logger(__name__)
_context: ContextVar[dict] = ContextVar("observation_context", default={})


def capture_payload(section: str, build) -> None:
    """Best-effort capture of a selected case's payload without emitting it to logs."""
    context = _context.get()
    case_id = context.get("case_id")
    if (
        not config.OBSERVABILITY_DASHBOARD_ENABLED
        or case_id not in config.OBSERVABILITY_PAYLOAD_CASE_IDS
    ):
        return
    try:
        payload = to_json(build(), indent=2, fallback=lambda _: "[Unsupported value]").decode()
        retain_payload(context["span_id"], case_id, section, payload)
    except Exception as exc:  # noqa: BLE001 - diagnostics must not affect the observed call
        logger.warning("Observation payload capture unavailable (%s)", type(exc).__name__)


def _emit(event: dict) -> None:
    payload = json.dumps(event)
    logger.info("%s", payload)
    retain(payload)


@contextmanager
def observe(operation: str, **fields):
    """Time an operation using only explicitly supplied operational metadata."""
    parent = _context.get()
    span_id = uuid4().hex
    context = {
        **parent,
        **fields,
        "trace_id": parent.get("trace_id", span_id),
        "span_id": span_id,
        "parent_span_id": parent.get("span_id"),
    }
    token = _context.set(context)
    started = perf_counter()
    result = {"outcome": "ok"}
    try:
        _emit({**context, "operation": operation, "event": "start"})
        yield result
    except BaseException as exc:
        result.update(outcome="error", error_type=type(exc).__name__)
        raise
    finally:
        _context.reset(token)
        _emit(
            {
                **context,
                **result,
                "operation": operation,
                "event": "end",
                "elapsed_ms": round((perf_counter() - started) * 1000, 1),
            }
        )
