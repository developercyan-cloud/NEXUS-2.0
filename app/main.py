from contextlib import asynccontextmanager
from pathlib import Path
import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from sqlalchemy import text
from fastapi.staticfiles import StaticFiles

from app.database import Base, check_database, engine
from app import models  # noqa: F401 - registers SQLAlchemy models with Base.metadata
from app.routes.auth import router as auth_router
from app.routes.workflow import router as workflow_router
from app.routes.admin import router as admin_router
from app.routes.documents import router as documents_router, admin_router as admin_documents_router
from app.routes.telegram import router as telegram_router


@asynccontextmanager
async def lifespan(application: FastAPI):
    # Create the initial schema when Railway provides DATABASE_URL.
    # Use Alembic migrations before evolving production schemas.
    if engine is not None:
        Base.metadata.create_all(bind=engine)
        # Additive compatibility migration for existing Railway PostgreSQL databases.
        with engine.begin() as connection:
            connection.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0"))
            connection.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_user_id BIGINT"))
            connection.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_chat_id BIGINT"))
            connection.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_users_telegram_user_id ON users (telegram_user_id)"))
            connection.execute(text("ALTER TABLE documents ADD COLUMN IF NOT EXISTS content_type VARCHAR(120)"))
            connection.execute(text("ALTER TABLE documents ADD COLUMN IF NOT EXISTS file_size INTEGER"))
            connection.execute(text("ALTER TABLE documents ADD COLUMN IF NOT EXISTS sha256 VARCHAR(64)"))
            connection.execute(text("ALTER TABLE documents ADD COLUMN IF NOT EXISTS review_reason TEXT"))
            connection.execute(text("ALTER TABLE documents ADD COLUMN IF NOT EXISTS reviewed_by INTEGER REFERENCES users(id)"))
            connection.execute(text("ALTER TABLE documents ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ"))
            connection.execute(text("ALTER TABLE documents ADD COLUMN IF NOT EXISTS is_current BOOLEAN NOT NULL DEFAULT TRUE"))
    yield


app = FastAPI(
    title="NEXUS 2.0 API",
    version="0.3.0",
    description="Driver onboarding and case-management API.",
    lifespan=lifespan,
)

app.include_router(auth_router)
app.include_router(workflow_router)
app.include_router(admin_router)
app.include_router(documents_router)
app.include_router(admin_documents_router)
app.include_router(telegram_router)


origins = [
    origin.strip()
    for origin in os.getenv("CORS_ORIGINS", "http://localhost:5173").split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Authorization", "Content-Type", "X-Telegram-Bot-Api-Secret-Token"],
)


@app.get("/api/health", tags=["system"])
def health() -> dict[str, str]:
    if engine is None:
        return {
            "status": "degraded",
            "service": "nexus-api",
            "database": "not_configured",
            "version": "0.3.0",
        }
    try:
        check_database()
        return {
            "status": "ok",
            "service": "nexus-api",
            "database": "connected",
            "version": "0.3.0",
        }
    except Exception:
        return {
            "status": "degraded",
            "service": "nexus-api",
            "database": "connection_error",
            "version": "0.3.0",
        }


@app.get("/api/workflow/stages", tags=["workflow"])
def workflow_stages() -> list[dict[str, object]]:
    """Return the NEXUS workflow definition; this is not an external Uber status."""
    return [
        {"number": 1, "key": "account", "title": "Creación de cuenta"},
        {"number": 2, "key": "personal", "title": "Información personal"},
        {"number": 3, "key": "license", "title": "Licencia de conducción"},
        {"number": 4, "key": "vehicle", "title": "Información del vehículo"},
        {"number": 5, "key": "vehicle_documents", "title": "Documentación vehicular"},
        {"number": 6, "key": "consent", "title": "Consentimientos y autorizaciones"},
        {"number": 7, "key": "external_checks", "title": "Verificaciones externas"},
        {"number": 8, "key": "document_review", "title": "Revisión documental"},
        {"number": 9, "key": "final_review", "title": "Revisión final"},
        {"number": 10, "key": "completion", "title": "Finalización del expediente"},
    ]


@app.get("/", include_in_schema=False)
def root():
    index = Path(__file__).parent.parent / "frontend" / "dist" / "index.html"
    if index.exists():
        return FileResponse(index)
    return {
        "service": "NEXUS 2.0",
        "message": "API is running. Build the frontend to enable the web portal.",
        "docs": "/docs",
    }



frontend_dist = Path(__file__).parent.parent / "frontend" / "dist"
assets_dir = frontend_dist / "assets"
if assets_dir.exists():
    app.mount("/assets", StaticFiles(directory=assets_dir), name="frontend-assets")


@app.get("/{full_path:path}", include_in_schema=False)
def frontend_fallback(full_path: str):
    # API routes are declared above. Unknown browser paths return the SPA shell.
    index = frontend_dist / "index.html"
    if index.exists():
        return FileResponse(index)
    from fastapi import HTTPException
    raise HTTPException(status_code=404, detail="Frontend build not found.")
