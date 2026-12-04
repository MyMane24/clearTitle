"""List models visible to the configured provider account."""

import re

from backend import config
from backend.services.agent_model_settings import AgentProvider
from backend.services.provider_keys import get_provider_key


class ModelCatalogError(RuntimeError):
    """A provider catalog could not be loaded."""


_SPECIALIZED = re.compile(
    r"(?:^|[-_.:])(?:tts|embeddings?|audio|speech|realtime|live|transcrib(?:e|er)|"
    r"transcription|translate|image|video|moderation|search)(?:$|[-_.:])"
)
_OPENAI_TEXT = re.compile(r"^(?:ft:)?(?:gpt-[0-9]|chatgpt[-:]|o[0-9])")


def _is_text_model(provider: AgentProvider, model_id: str) -> bool:
    name = model_id.lower()
    if _SPECIALIZED.search(name):
        return False
    if provider == "openai":
        return bool(_OPENAI_TEXT.match(name))
    if provider == "anthropic":
        return name.startswith("claude-")
    return not name.startswith(("imagen-", "veo-", "lyria-", "genie-", "gemini-nano-banana"))


def _openai_models(key: str) -> dict[str, str]:
    from openai import OpenAI

    with OpenAI(
        api_key=key,
        base_url=config.OPENAI_API_BASE or None,
        default_query={"api-version": config.OPENAI_API_VERSION} if config.OPENAI_API_BASE else None,
        timeout=8.0,
        max_retries=0,
    ) as client:
        return {model.id: model.id for model in client.models.list()}


def _gemini_models(key: str) -> dict[str, str]:
    from google import genai
    from google.genai.types import HttpOptions

    with genai.Client(
        api_key=key, vertexai=False, http_options=HttpOptions(timeout=8000)
    ) as client:
        result = {}
        for model in client.models.list():
            if model.name and "generateContent" in (model.supported_actions or ()):
                model_id = model.name.removeprefix("models/")
                result[model_id] = model.display_name or model_id
        return result


def _anthropic_models(key: str) -> dict[str, str]:
    from anthropic import Anthropic

    with Anthropic(api_key=key, timeout=8.0, max_retries=0) as client:
        return {model.id: model.display_name for model in client.models.list()}


def list_provider_models(provider: AgentProvider) -> list[dict[str, str]]:
    key = get_provider_key(provider, None)
    if not key:
        raise ModelCatalogError("Set this provider's API key to load its model list")
    try:
        loaders = {"openai": _openai_models, "gemini": _gemini_models, "anthropic": _anthropic_models}
        models = loaders[provider](key)
    except Exception:
        raise ModelCatalogError("Provider model list is unavailable") from None
    return [
        {"id": model_id, "label": models[model_id]}
        for model_id in sorted(models)
        if _is_text_model(provider, model_id)
    ]
