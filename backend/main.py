"""
ClearTitle — Property OCR Pipeline FastAPI Application
Entry point: uvicorn backend.main:app --reload --port 8000
"""

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend.config import (
    CORS_ORIGINS,
    MAX_UPLOAD_SIZE_MB,
)
from backend.logger import get_logger
from backend.routers import auth as auth_router
from backend.routers import cases as cases_router
from backend.routers import observability as observability_router
from backend.routers import results as results_router
from backend.routers import verification as verification_router
from backend.services.agent_model_settings import agent_model_status
from backend.services.provider_keys import provider_key_status

logger = get_logger(__name__)

# -- Ensure required directories exist -----------------------------------------
Path("uploads").mkdir(parents=True, exist_ok=True)

# -- Lifespan (replaces deprecated @app.on_event) -----------------------------
@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: init DB tables once
    from backend.database.migrations import ensure_tables
    try:
        ensure_tables()
    except Exception as e:
        logger.warning("Failed to initialize database tables: %s", e)
    yield


# -- App ------------------------------------------------------------------------
app = FastAPI(
    title="ClearTitle Property Verification Engine",
    description="Sarvam OCR + LLM structuring + title-chain verification for property documents",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=True,
)

# -- API routes -----------------------------------------------------------------
app.include_router(auth_router.router, prefix="/api")
app.include_router(cases_router.router, prefix="/api")
app.include_router(results_router.router, prefix="/api")
app.include_router(verification_router.router, prefix="/api")
app.include_router(observability_router.router, prefix="/api")
# Google OAuth lives at the site root so its callback matches the redirect URI
# registered with Google (http://localhost:8000/auth/google/callback).
app.include_router(auth_router.google_router)


@app.get("/health")
def health():
    selection = agent_model_status()
    agent_provider = selection["provider"]
    classifier = agent_provider if selection["source"] == "dashboard" else "openai"
    keys = provider_key_status()["providers"]

    def configured(provider: str) -> bool:
        return keys.get(provider, "missing") != "missing"

    return {
        "status": "ok",
        "sarvam_key": configured("sarvam"),
        "openai_key": configured("openai"),
        "gemini_key": configured("gemini"),
        "anthropic_key": configured("anthropic"),
        "agent_provider": agent_provider,
        "agent_provider_key": configured(agent_provider),
        "classification_provider": classifier,
        "classification_provider_key": configured(classifier),
        "max_upload_size_mb": MAX_UPLOAD_SIZE_MB,
    }


# -- Serve frontend -------------------------------------------------------------
FRONTEND = Path(__file__).resolve().parent.parent / "frontend"
SPA_DIST = FRONTEND / "dist"

app.mount("/static", StaticFiles(directory=str(FRONTEND / "public")), name="static")

if SPA_DIST.exists():
    assets_dir = SPA_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}", response_class=FileResponse)
    async def spa(full_path: str):
        # SPA fallback: serve the built file if it exists, otherwise index.html
        # so client-side routes like /app survive a refresh / direct visit.
        candidate = (SPA_DIST / full_path).resolve()
        if candidate.is_relative_to(SPA_DIST.resolve()) and candidate.is_file():
            return candidate
        # index.html must revalidate on every load, or browsers keep serving a
        # stale bundle after each deploy.
        return FileResponse(SPA_DIST / "index.html", headers={"Cache-Control": "no-cache"})
