from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pathlib import Path
import os

app = FastAPI(
    title="NEXUS 2.0 API",
    version="0.1.0",
    description="Driver onboarding and case-management API.",
)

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
    return {"status": "ok", "service": "nexus-api", "version": "0.1.0"}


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
