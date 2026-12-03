"""Bounded operational history shared by API and Celery processes."""

import json
from functools import lru_cache
from time import monotonic

from redis import Redis
from redis.exceptions import RedisError

from backend import config
from backend.logger import get_logger

_STREAM = "cleartitle:observability:v1"
_CAPACITY = 3000
_PAGE_SIZE = 400
_PAYLOAD_KEY = "cleartitle:observation-payload:v1"
_PAYLOAD_TTL = 24 * 60 * 60
_PAYLOAD_LIMIT = 256 * 1024
_write_after = 0.0
logger = get_logger(__name__)


@lru_cache(maxsize=1)
def _client() -> Redis:
    return Redis.from_url(
        config.REDIS_URL, decode_responses=True, socket_timeout=0.2, socket_connect_timeout=0.2
    )


def retain(payload: str) -> None:
    """Keep recent events without interrupting processing if Redis is unavailable."""
    global _write_after
    if not config.OBSERVABILITY_DASHBOARD_ENABLED or monotonic() < _write_after:
        return
    try:
        _client().xadd(_STREAM, {"event": payload}, maxlen=_CAPACITY, approximate=False)
    except (RedisError, OSError, ValueError) as exc:
        _write_after = monotonic() + 15
        logger.warning("Observation history write unavailable (%s)", type(exc).__name__)


def recent(case_id: str | None, trace_id: str | None) -> dict:
    """Return the latest bounded window, optionally filtered by exact case ID."""
    count = _CAPACITY if case_id or trace_id else _PAGE_SIZE + 1
    records = _client().xrevrange(_STREAM, count=count)
    events = []
    for stream_id, record in records:
        event = json.loads(record["event"])
        if case_id is not None and event.get("case_id") != case_id:
            continue
        if trace_id is not None and event.get("trace_id") != trace_id:
            continue
        events.append({**event, "timestamp_ms": int(stream_id.split("-", 1)[0])})
        if len(events) > _PAGE_SIZE:
            break
    return {"events": events[:_PAGE_SIZE], "truncated": len(events) > _PAGE_SIZE}


def retain_payload(span_id: str, case_id: str, section: str, payload: str) -> None:
    """Store one size-limited section outside the worker logs and event stream."""
    encoded = payload.encode("utf-8")
    record = json.dumps(
        {
            "case_id": case_id,
            "text": encoded[:_PAYLOAD_LIMIT].decode("utf-8", errors="ignore"),
            "truncated": len(encoded) > _PAYLOAD_LIMIT,
        },
        ensure_ascii=False,
    )
    _client().set(f"{_PAYLOAD_KEY}:{span_id}:{section}", record, ex=_PAYLOAD_TTL)


def get_payload(span_id: str) -> dict:
    """Load only the requested call and honor the current case allowlist."""
    sections = ("input", "output")
    records = _client().mget([f"{_PAYLOAD_KEY}:{span_id}:{kind}" for kind in sections])
    result = {}
    for section, raw in zip(sections, records, strict=True):
        if raw is None:
            continue
        record = json.loads(raw)
        if record["case_id"] in config.OBSERVABILITY_PAYLOAD_CASE_IDS:
            result[section] = {"text": record["text"], "truncated": record["truncated"]}
    return result
