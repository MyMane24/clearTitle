"""Provider adapters for one-shot JSON tasks."""

import json
import re
import time

from backend import config
from backend.observability import capture_payload, observe
from backend.services.agent_model_settings import AgentModelSelection, model_override
from backend.services.provider_keys import get_provider_key


class AgentLLMError(RuntimeError):
    """A provider could not return a usable response."""


def _openai_client(key):
    from openai import OpenAI

    return OpenAI(
        api_key=key,
        base_url=config.OPENAI_API_BASE or None,
        default_query={"api-version": config.OPENAI_API_VERSION} if config.OPENAI_API_BASE else None,
    )


def _openai(key, model, system, prompt, schema, max_tokens):
    messages = [{"role": "system", "content": system}, {"role": "user", "content": prompt}]
    capture_payload("input", lambda: {"messages": messages, "response_format": "json_object"})
    settings = {"extra_body": {"reasoning_effort": "none"}} if model.lower().replace(" ", "-").startswith("gpt-6") else {}
    with _openai_client(key) as client:
        response = client.chat.completions.create(
            model=model, messages=messages, response_format={"type": "json_object"},
            max_completion_tokens=max_tokens, **settings,
        )
        usage = response.usage
        details = getattr(usage, "prompt_tokens_details", None)
        return response.choices[0].message.content, {
            "input_tokens": getattr(usage, "prompt_tokens", 0) or 0,
            "output_tokens": getattr(usage, "completion_tokens", 0) or 0,
            "cache_read_tokens": getattr(details, "cached_tokens", 0) or 0,
        }


def _gemini(key, model, system, prompt, schema, max_tokens):
    from google import genai

    from backend.integrations.llm.rate_limiter import gemini_limiter

    gemini_limiter.wait_and_acquire(tokens=1)
    capture_payload("input", lambda: {
        "instructions": [system], "messages": [{"role": "user", "content": prompt}],
        "response_format": "application/json",
    })
    with genai.Client(api_key=key, vertexai=False) as client:
        response = client.models.generate_content(
            model=model, contents=prompt,
            config={"system_instruction": system, "response_mime_type": "application/json",
                    "max_output_tokens": max_tokens, "temperature": 0.0},
        )
        usage = response.usage_metadata
        return response.text, {
            "input_tokens": getattr(usage, "prompt_token_count", 0) or 0,
            "output_tokens": (getattr(usage, "candidates_token_count", 0) or 0)
            + (getattr(usage, "thoughts_token_count", 0) or 0),
            "cache_read_tokens": getattr(usage, "cached_content_token_count", 0) or 0,
        }


def _anthropic(key, model, system, prompt, schema, max_tokens):
    from anthropic import Anthropic

    messages = [{"role": "user", "content": prompt}]
    tools = [{"name": "result", "description": "Return the requested structured result.",
              "input_schema": schema or {"type": "object"}}]
    capture_payload("input", lambda: {"instructions": [system], "messages": messages, "tools": tools})
    with Anthropic(api_key=key) as client:
        response = client.messages.create(
            model=model, system=system, messages=messages, tools=tools,
            tool_choice={"type": "tool", "name": "result"}, max_tokens=max_tokens,
        )
        usage = response.usage
        cached = usage.cache_read_input_tokens or 0
        for block in response.content:
            if block.type == "tool_use" and block.name == "result":
                return block.input, {
                    "input_tokens": usage.input_tokens + cached + (usage.cache_creation_input_tokens or 0),
                    "output_tokens": usage.output_tokens,
                    "cache_read_tokens": cached,
                }
    raise AgentLLMError("Anthropic returned no structured result")


_CALLS = {"openai": _openai, "gemini": _gemini, "anthropic": _anthropic}
_NAMES = {"openai": "OpenAI", "gemini": "Gemini", "anthropic": "Anthropic"}


def _extract_json(raw):
    if isinstance(raw, dict):
        return raw
    try:
        value = json.loads(raw or "", strict=False)
    except json.JSONDecodeError:
        fenced = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", raw or "")
        if not fenced:
            raise
        value = json.loads(fenced.group(1), strict=False)
    if isinstance(value, dict):
        return value
    raise ValueError("Expected a JSON object")


def request_json(
    selection: AgentModelSelection, prompt: str, *, system: str, task: str,
    schema: dict | None = None, max_tokens: int = 32000, attempts: int = 1,
) -> tuple[dict, dict]:
    provider = "openai" if selection.provider == "luna" else selection.provider
    call = _CALLS.get(provider)
    if call is None:
        raise AgentLLMError("Unknown LLM provider")
    label = _NAMES[provider]
    key = get_provider_key(provider)
    if not key:
        raise AgentLLMError(f"{label}: API key is not configured")
    if schema and provider != "anthropic":
        system += "\n\nEXPECTED JSON SHAPE:\n" + json.dumps(schema)
    started = time.monotonic()
    for attempt in range(1, attempts + 1):
        try:
            with observe("model.request", provider=provider, model=selection.model,
                         purpose=task, attempt=attempt) as event:
                raw, usage = call(key, selection.model, system, prompt, schema, max_tokens)
                capture_payload("output", lambda: {"content": raw})
                event.update(usage)
                return _extract_json(raw), {
                    **usage, "model": selection.model, "provider": provider,
                    "latency_ms": int((time.monotonic() - started) * 1000),
                }
        except Exception as exc:
            status = getattr(exc, "status_code", None) or getattr(exc, "code", None)
            if status in (429, 500, 502, 503, 504, 529) and attempt < attempts:
                time.sleep(min(2 ** attempt, 30))
                continue
            reason = f"Error code: {status}" if isinstance(status, int) else type(exc).__name__
            raise AgentLLMError(f"{label}: {reason}") from None
    raise AgentLLMError(f"{label}: no attempts configured")


def complete_json(
    prompt: str, *, schema: dict | None = None, system: str | None = None, task: str = "agent",
) -> dict:
    selection = model_override() or AgentModelSelection(
        (config.CLEARTITLE_AGENT_PROVIDER or "gemini").lower(), config.CLEARTITLE_AGENT_MODEL,
    )
    result, _ = request_json(
        selection, prompt, schema=schema or {"type": "object", "properties": {"summary": {"type": "string"}}, "required": ["summary"]},
        system=system or "Reply with a JSON object containing the requested result.", task=task,
        attempts=max(1, config.CLEARTITLE_AGENT_MAX_ATTEMPTS),
    )
    return result
