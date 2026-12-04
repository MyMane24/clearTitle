"""Resolve the dashboard agent model or keep the environment defaults."""

from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Literal

from backend import config
from backend.database.repositories import agent_model_settings as repository

AgentProvider = Literal["openai", "gemini", "anthropic"]


@dataclass(frozen=True)
class AgentModelSelection:
    provider: str
    model: str


_job_selection: ContextVar[tuple[AgentModelSelection | None] | None] = ContextVar(
    "job_model_selection", default=None
)


def model_override() -> AgentModelSelection | None:
    pinned = _job_selection.get()
    if pinned is not None:
        return pinned[0]
    if not config.PROVIDER_KEYS_ENCRYPTION_KEY:
        return None
    row = repository.load()
    return AgentModelSelection(*row) if row else None


@contextmanager
def pin_model_override():
    """Use one settings snapshot for the duration of a job, including no override."""
    token = _job_selection.set((model_override(),))
    try:
        yield
    finally:
        _job_selection.reset(token)


def agent_model_status() -> dict:
    selection = model_override()
    provider = config.CLEARTITLE_AGENT_PROVIDER.lower() or "openai"
    if provider == "luna":
        provider = "openai"
    return {
        "provider": selection.provider if selection else provider,
        "model": selection.model if selection else config.CLEARTITLE_AGENT_MODEL,
        "source": "dashboard" if selection else "environment",
        "updates_enabled": bool(config.PROVIDER_KEYS_ENCRYPTION_KEY),
    }


def save_agent_model(provider: AgentProvider, model: str) -> None:
    repository.save(provider, model)


def clear_agent_model() -> None:
    repository.clear()
