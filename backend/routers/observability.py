"""Developer-only access to operational history."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response
from redis.exceptions import RedisError

from backend import config
from backend.database.repositories.case_repo import list_case_ids
from backend.integrations.redis import observations
from backend.services.auth import get_current_user

router = APIRouter(prefix="/admin/observability", include_in_schema=False)


def require_developer(user: Annotated[dict, Depends(get_current_user)]) -> None:
    if (
        not config.OBSERVABILITY_DASHBOARD_ENABLED
        or user["id"] not in config.OBSERVABILITY_ADMIN_USER_IDS
    ):
        raise HTTPException(status_code=403, detail="Developer access required")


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
