"""Developer-only access to operational history."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response
from pydantic import BaseModel, Field
from redis.exceptions import RedisError
from starlette.concurrency import run_in_threadpool

from backend import config
from backend.database.repositories.case_repo import list_case_ids
from backend.integrations.llm.model_catalog import ModelCatalogError, list_provider_models
from backend.integrations.redis import observations
from backend.prompts.loader import load_prompt, prompt_names
from backend.services.agent_model_settings import (
    AgentProvider,
    agent_model_status,
    clear_agent_model,
    save_agent_model,
)
from backend.services.auth import require_developer
from backend.services.provider_keys import (
    MAX_KEY_LENGTH,
    CredentialError,
    Provider,
    get_provider_key,
    provider_key_status,
    replace_provider_key,
)
from backend.services.regression import RegressionError, run_regression
from backend.services.verification.case_file_reference import case_file_reference
from backend.services.verification.skills import SKILLS_DIR
from backend.tests.synthetic_title_cases import SCENARIOS

router = APIRouter(prefix="/admin/observability", include_in_schema=False)


class RegressionRequest(BaseModel):
    scenario: str = Field(max_length=100)
    live: bool = False


@router.get("/regressions", dependencies=[Depends(require_developer)])
def list_regressions(response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return {"scenarios": sorted(SCENARIOS)}


@router.post("/regressions", dependencies=[Depends(require_developer)])
def run_regression_case(request: RegressionRequest, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    try:
        return run_regression(request.scenario, live=request.live)
    except ValueError:
        raise HTTPException(status_code=400, detail="Unknown synthetic case") from None
    except RegressionError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None


class AgentModelUpdate(BaseModel):
    provider: AgentProvider
    model: Annotated[str, Field(min_length=1, max_length=200, pattern=r"^[A-Za-z0-9][A-Za-z0-9._:/ -]*$")]


@router.get("/agent-model", dependencies=[Depends(require_developer)])
def read_agent_model(response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return agent_model_status()


@router.get("/agent-model/catalog/{provider}", dependencies=[Depends(require_developer)])
def read_model_catalog(provider: AgentProvider, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    try:
        return {"models": list_provider_models(provider)}
    except (CredentialError, ModelCatalogError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None


@router.put("/agent-model", dependencies=[Depends(require_developer)], status_code=204)
def update_agent_model(selection: AgentModelUpdate) -> Response:
    if not config.PROVIDER_KEYS_ENCRYPTION_KEY:
        raise HTTPException(status_code=503, detail="Dashboard provider settings are disabled")
    try:
        if not get_provider_key(selection.provider):
            raise HTTPException(status_code=409, detail="Set the selected provider's API key first")
    except CredentialError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    save_agent_model(selection.provider, selection.model.strip())
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.delete("/agent-model", dependencies=[Depends(require_developer)], status_code=204)
def reset_agent_model() -> Response:
    if not config.PROVIDER_KEYS_ENCRYPTION_KEY:
        raise HTTPException(status_code=503, detail="Dashboard provider settings are disabled")
    clear_agent_model()
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.get("/provider-keys", dependencies=[Depends(require_developer)])
def list_provider_keys(response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    try:
        return provider_key_status()
    except CredentialError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None


@router.put("/provider-keys/{provider}", dependencies=[Depends(require_developer)], status_code=204)
async def update_provider_key(provider: Provider, request: Request) -> Response:
    # Parse this write-only value explicitly so validation errors never echo the request body.
    try:
        body = await request.json()
    except ValueError:
        body = None
    key = body.get("key") if isinstance(body, dict) else None
    if not isinstance(key, str):
        raise HTTPException(status_code=400, detail="Enter a valid API key")
    key = key.strip()
    if not 1 <= len(key) <= MAX_KEY_LENGTH or not all("!" <= char <= "~" for char in key):
        raise HTTPException(status_code=400, detail="Enter a valid API key")
    try:
        await run_in_threadpool(replace_provider_key, provider, key)
    except CredentialError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.get("/access", dependencies=[Depends(require_developer)], status_code=204)
def developer_access() -> Response:
    """Check developer access for pages that need no case data."""
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.get("/instructions", dependencies=[Depends(require_developer)])
def read_instructions(response: Response) -> dict:
    """Read packaged prompts and playbooks without accepting filesystem paths."""
    response.headers["Cache-Control"] = "no-store"
    skills_root = SKILLS_DIR.parent
    return {
        "reference": [{"name": "case_file", "text": case_file_reference()}],
        "prompts": [{"name": name, "text": load_prompt(name)} for name in prompt_names()],
        "skills": [
            {
                "name": path.parent.relative_to(skills_root).as_posix(),
                "text": path.read_text(encoding="utf-8"),
            }
            for path in sorted(skills_root.rglob("skill.md"))
        ],
    }


@router.get("", dependencies=[Depends(require_developer)])
def list_observations(
    response: Response,
    case_id: Annotated[str | None, Query(min_length=1, max_length=128)] = None,
    trace_id: Annotated[str | None, Query(pattern=r"^[a-f0-9]{32}$")] = None,
) -> dict:
    try:
        result = observations.recent(case_id, trace_id)
    except (RedisError, OSError, ValueError) as exc:
        raise HTTPException(status_code=503, detail="Trace history is unavailable") from exc
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get("/cases", dependencies=[Depends(require_developer)])
def list_trace_cases(response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return {"case_ids": list_case_ids()}


@router.get("/payloads/{span_id}", dependencies=[Depends(require_developer)])
def read_payload(
    response: Response, span_id: Annotated[str, Path(pattern=r"^[a-f0-9]{32}$")]
) -> dict:
    try:
        payload = observations.get_payload(span_id) if config.OBSERVABILITY_PAYLOAD_CASE_IDS else {}
    except (RedisError, OSError, ValueError) as exc:
        raise HTTPException(status_code=503, detail="Payload history is unavailable") from exc
    response.headers["Cache-Control"] = "no-store"
    return payload
