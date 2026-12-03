"""List models visible to the configured provider account."""

from backend import config
from backend.services.agent_model_settings import AgentProvider
from backend.services.provider_keys import get_provider_key


class ModelCatalogError(RuntimeError):
    """A provider catalog could not be loaded."""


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
            if model.name:
                model_id = model.name.removeprefix("models/")
                result[model_id] = model.display_name or model_id
        return result


def list_provider_models(provider: AgentProvider) -> list[dict[str, str]]:
    fallback = config.OPENAI_API_KEY if provider == "openai" else config.GEMINI_API_KEY
    key = get_provider_key(provider, fallback)
    if not key:
        raise ModelCatalogError("Set this provider's API key to load its model list")
    try:
        models = _openai_models(key) if provider == "openai" else _gemini_models(key)
    except Exception:
        raise ModelCatalogError("Provider model list is unavailable") from None
    return [{"id": model_id, "label": models[model_id]} for model_id in sorted(models)]
