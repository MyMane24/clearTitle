"""Build Pydantic AI models for the selected provider."""

from __future__ import annotations

import os

from pydantic_ai.models import Model

from backend.config import (
    CLEARTITLE_AGENT_MODEL,
    CLEARTITLE_AGENT_PROVIDER,
    GEMINI_API_KEY,
    OPENAI_API_BASE,
    OPENAI_API_KEY,
    OPENAI_API_VERSION,
)
from backend.integrations.llm.agent_llm import AgentLLMError
from backend.services.agent_model_settings import model_override
from backend.services.provider_keys import get_provider_key

_MAX_OUTPUT_TOKENS = 32000

# Pydantic AI prints a promotional banner on a process's first agent run; keep
# it out of the worker log.
os.environ.setdefault("PYDANTIC_AI_NO_BANNER", "1")


def build_agent_model(model_name: str | None = None, *, provider: str | None = None) -> Model:
    """Return the agent model for ``CLEARTITLE_AGENT_PROVIDER``.

    Args:
        model_name: A model for this role, e.g. ``VERIFY_LEAD_MODEL``. Defaults
            to ``CLEARTITLE_AGENT_MODEL``.
        provider: Optional provider override for this call.

    Raises:
        AgentLLMError: The provider is unknown or its API key is not set.
    """
    selection = model_override() if provider is None else None
    name = selection.model if selection else model_name or CLEARTITLE_AGENT_MODEL
    provider = selection.provider if selection else (provider or CLEARTITLE_AGENT_PROVIDER or "openai").lower()
    if provider in {"openai", "luna"}:
        return _openai_model(name)
    if provider == "gemini":
        return _gemini_model(name)
    if provider == "anthropic":
        return _anthropic_model(name)
    raise AgentLLMError(f"unknown agent provider {provider!r}")


def _openai_model(name: str) -> Model:
    from openai import AsyncOpenAI
    from pydantic_ai._json_schema import InlineDefsJsonSchemaTransformer
    from pydantic_ai.models.openai import OpenAIChatModel, OpenAIChatModelSettings
    from pydantic_ai.profiles.openai import OpenAIModelProfile
    from pydantic_ai.providers.openai import OpenAIProvider

    key = get_provider_key("openai", OPENAI_API_KEY)
    if not key:
        raise AgentLLMError("OPENAI_API_KEY not set")
    client = AsyncOpenAI(
        api_key=key,
        base_url=OPENAI_API_BASE or None,
        default_query={"api-version": OPENAI_API_VERSION} if OPENAI_API_BASE else None,
    )
    settings = OpenAIChatModelSettings(max_tokens=_MAX_OUTPUT_TOKENS)
    # The GPT-6 Chat Completions backend accepts tool calls with reasoning disabled.
    if name.lower().replace(" ", "-").startswith("gpt-6"):
        settings["openai_reasoning_effort"] = "none"
    profile = (
        OpenAIModelProfile(
            json_schema_transformer=InlineDefsJsonSchemaTransformer,
            openai_chat_supports_multiple_system_messages=False,
            openai_chat_supports_document_input=False,
            supports_tool_return_schema=False,
            supports_json_schema_output=True,
        )
        if OPENAI_API_BASE
        else None
    )
    return OpenAIChatModel(
        name,
        provider=OpenAIProvider(openai_client=client),
        profile=profile,
        settings=settings,
    )


def _gemini_model(name: str) -> Model:
    from pydantic_ai.models.google import GoogleModel, GoogleModelSettings
    from pydantic_ai.providers.google import GoogleProvider

    key = get_provider_key("gemini", GEMINI_API_KEY)
    if not key:
        raise AgentLLMError("GEMINI_API_KEY not set")
    return GoogleModel(
        name,
        provider=GoogleProvider(api_key=key),
        settings=GoogleModelSettings(temperature=0.0, max_tokens=_MAX_OUTPUT_TOKENS),
    )


def _anthropic_model(name: str) -> Model:
    from pydantic_ai.models.anthropic import AnthropicModel
    from pydantic_ai.providers.anthropic import AnthropicProvider

    key = get_provider_key("anthropic")
    if not key:
        raise AgentLLMError("ANTHROPIC_API_KEY not set")
    return AnthropicModel(name, provider=AnthropicProvider(api_key=key))
