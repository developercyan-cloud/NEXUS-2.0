import hashlib
import re
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AccountStep, Application, AuditLog, Document, User
from app.security import get_current_user, get_db
from app.storage import document_path, save_document
from app.workflow_access import require_previous_stage_approved

router = APIRouter(prefix="/api/applications/me", tags=["private-documents"])
admin_router = APIRouter(prefix="/api/admin", tags=["administration-documents"])

MAX_FILE_SIZE = 8 * 1024 * 1024
DOCUMENT_TYPES = {
    "identity_document": 2,
    "driver_license": 3,
    "vehicle_registration": 5,
    "auto_insurance": 5,
    "vehicle_inspection": 5,
}
EXTENSION_MIME = {"pdf": "application/pdf", "jpg": "image/jpeg", "png": "image/png", "webp": "image/webp"}


def _application(db: Session, user_id: int) -> Application:
    app = db.scalar(select(Application).where(Application.user_id == user_id).order_by(Application.id.desc()))
    if app is None:
        raise HTTPException(status_code=404, detail="No se encontró un expediente para esta cuenta.")
    return app


def _file_type(data: bytes, filename: str) -> tuple[str, str]:
    ext = Path(filename or "").suffix.lower().lstrip(".")
    if ext == "jpeg":
        ext = "jpg"
    detected = None
    if data.startswith(b"%PDF-"):
        detected = "pdf"
    elif data.startswith(b"\xff\xd8\xff"):
        detected = "jpg"
    elif data.startswith(b"\x89PNG\r\n\x1a\n"):
        detected = "png"
    elif len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        detected = "webp"
    if not detected or ext not in EXTENSION_MIME or ext != detected:
        raise HTTPException(status_code=415, detail="Formato no permitido o extensión que no coincide. Usa PDF, JPG, PNG o WEBP.")
    return detected, EXTENSION_MIME[detected]


def _document_json(doc: Document) -> dict:
    return {
        "id": doc.id, "step_number": doc.step_number, "document_type": doc.document_type,
        "original_filename": doc.original_filename, "content_type": doc.content_type,
        "file_size": doc.file_size, "review_status": doc.review_status,
        "review_reason": doc.review_reason, "is_current": doc.is_current,
        "uploaded_at": doc.uploaded_at.isoformat() if doc.uploaded_at else None,
        "reviewed_at": doc.reviewed_at.isoformat() if doc.reviewed_at else None,
    }


def _private_file_response(doc: Document):
    try:
        path = document_path(doc.storage_key)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="El archivo no está disponible.")
    safe_name = re.sub(r"[^A-Za-z0-9._ -]", "_", doc.original_filename or f"document-{doc.id}")
    return FileResponse(
        path, media_type=doc.content_type or "application/octet-stream",
        filename=safe_name, headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.get("/documents")
def list_my_documents(
    step_number: int | None = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    application = _application(db, current_user.id)
    stmt = select(Document).where(Document.application_id == application.id).order_by(Document.uploaded_at.desc())
    if step_number is not None:
        stmt = stmt.where(Document.step_number == step_number)
    return {"items": [_document_json(doc) for doc in db.scalars(stmt).all()]}


@router.post("/documents", status_code=201)
async def upload_my_document(
    step_number: int = Form(...),
    document_type: str = Form(...),
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if document_type not in DOCUMENT_TYPES or DOCUMENT_TYPES[document_type] != step_number:
        raise HTTPException(status_code=422, detail="El tipo de documento no corresponde a la etapa seleccionada.")
    application = _application(db, current_user.id)
    require_previous_stage_approved(db, application.id, step_number)
    content = await file.read(MAX_FILE_SIZE + 1)
    if not content:
        raise HTTPException(status_code=422, detail="El archivo está vacío.")
    if len(content) > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="El tamaño máximo permitido es 8 MB.")
    filename = Path(file.filename or "documento").name
    filename = re.sub(r"[^A-Za-z0-9._ -]", "_", filename).strip()[:255] or "documento"
    extension, mime = _file_type(content, filename)
    try:
        storage_key = save_document(application.id, extension, content)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    try:
        previous = db.scalars(select(Document).where(
            Document.application_id == application.id,
            Document.document_type == document_type,
            Document.is_current.is_(True),
        )).all()
        for old in previous:
            old.is_current = False
            old.review_status = "superseded"
        doc = Document(
            application_id=application.id, step_number=step_number, document_type=document_type,
            storage_key=storage_key, original_filename=filename, content_type=mime,
            file_size=len(content), sha256=hashlib.sha256(content).hexdigest(),
            review_status="pending", is_current=True,
        )
        db.add(doc)
        db.flush()
        db.add(AuditLog(
            actor_user_id=current_user.id, application_id=application.id,
            action="document_uploaded", reason=f"Documento {document_type} cargado. Registro #{doc.id}.",
        ))
        db.commit()
        db.refresh(doc)
        return _document_json(doc)
    except Exception:
        db.rollback()
        try:
            document_path(storage_key).unlink(missing_ok=True)
        except Exception:
            pass
        raise


@router.get("/documents/{document_id}/file")
def download_my_document(
    document_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    application = _application(db, current_user.id)
    doc = db.scalar(select(Document).where(
        Document.id == document_id, Document.application_id == application.id,
    ))
    if doc is None:
        raise HTTPException(status_code=404, detail="Documento no encontrado.")
    return _private_file_response(doc)


@admin_router.get("/documents/{document_id}/file")
def download_document_for_staff(
    document_id: int,
    staff: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if staff.role not in {"moderator", "superadmin"}:
        raise HTTPException(status_code=403, detail="Acceso exclusivo al equipo administrativo.")
    doc = db.get(Document, document_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="Documento no encontrado.")
    return _private_file_response(doc)


class DocumentReview(BaseModel):
    status: str
    reason: str | None = Field(default=None, max_length=2000)


@admin_router.patch("/documents/{document_id}/review")
def review_document(
    document_id: int,
    payload: DocumentReview,
    actor: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if actor.role != "superadmin":
        raise HTTPException(status_code=403, detail="Esta acción requiere permisos de superadministrador.")
    if payload.status not in {"approved", "rejected", "needs_correction"}:
        raise HTTPException(status_code=422, detail="Estado documental no permitido.")
    reason = (payload.reason or "").strip()
    if payload.status in {"rejected", "needs_correction"} and len(reason) < 5:
        raise HTTPException(status_code=422, detail="Indica un motivo de al menos 5 caracteres.")
    doc = db.get(Document, document_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="Documento no encontrado.")
    if not doc.is_current:
        raise HTTPException(status_code=409, detail="Esta es una versión sustituida y no admite revisión.")
    doc.review_status = payload.status
    doc.review_reason = reason or None
    doc.reviewed_by = actor.id
    doc.reviewed_at = datetime.now(timezone.utc)
    if payload.status in {"rejected", "needs_correction"}:
        step = db.scalar(select(AccountStep).where(
            AccountStep.application_id == doc.application_id,
            AccountStep.step_number == doc.step_number,
        ))
        application = db.get(Application, doc.application_id)
        if step is not None:
            step.status = "needs_correction"
        if application is not None:
            application.status = "needs_correction"
        db.add(AuditLog(
            actor_user_id=actor.id, application_id=doc.application_id,
            action=f"step_status_changed:{doc.step_number}:needs_correction",
            reason=f"Se requiere corregir el documento {doc.document_type}. {reason}",
        ))
    db.add(AuditLog(
        actor_user_id=actor.id, application_id=doc.application_id,
        action=f"document_reviewed:{doc.id}:{payload.status}",
        reason=reason or f"Documento {doc.document_type} aprobado.",
    ))
    db.commit()
    db.refresh(doc)
    return _document_json(doc)
