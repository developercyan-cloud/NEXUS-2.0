import json
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AccountStep, Application, AuditLog, Document, User
from app.security import get_current_user, get_db

router = APIRouter(prefix="/api/admin", tags=["administration"])

STAGE_TITLES = {
    1: "Creación de cuenta", 2: "Información personal",
    3: "Licencia de conducción", 4: "Información del vehículo",
    5: "Documentación vehicular", 6: "Consentimientos y autorizaciones",
    7: "Verificaciones externas", 8: "Revisión documental",
    9: "Revisión final", 10: "Finalización del expediente",
}
ALLOWED_DECISIONS = {"approved", "rejected", "needs_correction", "pending"}


def require_staff(user: User = Depends(get_current_user)) -> User:
    if user.role not in {"moderator", "superadmin"}:
        raise HTTPException(status_code=403, detail="Acceso exclusivo al equipo administrativo.")
    return user


def require_superadmin(user: User = Depends(require_staff)) -> User:
    if user.role != "superadmin":
        raise HTTPException(status_code=403, detail="Esta acción requiere permisos de superadministrador.")
    return user


def parse_step_data(raw: str | None) -> dict:
    if not raw:
        return {}
    try:
        value = json.loads(raw)
        return value if isinstance(value, dict) else {}
    except (TypeError, json.JSONDecodeError):
        return {}


class StepDecision(BaseModel):
    status: str
    reason: str | None = Field(default=None, max_length=2000)


def application_summary(db: Session, application: Application) -> dict:
    user = db.get(User, application.user_id)
    steps = db.scalars(
        select(AccountStep).where(AccountStep.application_id == application.id)
        .order_by(AccountStep.step_number)
    ).all()
    return {
        "application_id": application.id,
        "status": application.status,
        "created_at": application.created_at.isoformat() if application.created_at else None,
        "updated_at": application.updated_at.isoformat() if application.updated_at else None,
        "driver": {
            "id": user.id, "first_name": user.first_name, "last_name": user.last_name,
            "email": user.email, "phone": user.phone, "is_active": user.is_active,
        } if user else None,
        "steps": [{
            "id": step.id, "number": step.step_number, "title": STAGE_TITLES.get(step.step_number, step.step_key),
            "key": step.step_key, "status": step.status, "data": parse_step_data(step.notes),
            "updated_at": step.updated_at.isoformat() if step.updated_at else None,
        } for step in steps],
    }


@router.get("/applications")
def list_applications(
    status: str | None = Query(default=None, max_length=32),
    search: str | None = Query(default=None, max_length=160),
    _staff: User = Depends(require_staff),
    db: Session = Depends(get_db),
):
    stmt = select(Application).order_by(Application.updated_at.desc(), Application.id.desc())
    if status:
        stmt = stmt.where(Application.status == status)
    applications = db.scalars(stmt).all()
    results = []
    needle = (search or "").strip().lower()
    for application in applications:
        item = application_summary(db, application)
        driver = item["driver"] or {}
        if needle and needle not in " ".join(str(driver.get(k) or "") for k in ("first_name", "last_name", "email")).lower() and needle not in str(application.id):
            continue
        results.append({
            "application_id": item["application_id"], "status": item["status"],
            "updated_at": item["updated_at"], "driver": item["driver"],
            "steps_total": len(item["steps"]),
            "steps_pending": sum(1 for s in item["steps"] if s["status"] in {"pending", "needs_correction", "rejected"}),
        })
    return {"items": results, "total": len(results), "role": _staff.role}


@router.get("/applications/{application_id}")
def get_application(
    application_id: int,
    _staff: User = Depends(require_staff),
    db: Session = Depends(get_db),
):
    application = db.get(Application, application_id)
    if application is None:
        raise HTTPException(status_code=404, detail="Expediente no encontrado.")
    item = application_summary(db, application)
    documents = db.scalars(
        select(Document).where(Document.application_id == application.id)
        .order_by(Document.uploaded_at.desc())
    ).all()
    item["documents"] = [{
        "id": d.id, "step_number": d.step_number, "document_type": d.document_type,
        "original_filename": d.original_filename, "review_status": d.review_status,
        "uploaded_at": d.uploaded_at.isoformat() if d.uploaded_at else None,
    } for d in documents]
    logs = db.scalars(
        select(AuditLog).where(AuditLog.application_id == application.id)
        .order_by(AuditLog.created_at.desc()).limit(100)
    ).all()
    item["audit"] = [{
        "id": log.id, "actor_user_id": log.actor_user_id, "action": log.action,
        "reason": log.reason, "created_at": log.created_at.isoformat() if log.created_at else None,
    } for log in logs]
    return item


@router.patch("/applications/{application_id}/steps/{step_number}")
def decide_step(
    application_id: int,
    step_number: int,
    payload: StepDecision,
    actor: User = Depends(require_superadmin),
    db: Session = Depends(get_db),
):
    if payload.status not in ALLOWED_DECISIONS:
        raise HTTPException(status_code=422, detail="Estado de revisión no permitido.")
    if step_number < 2 or step_number > 10:
        raise HTTPException(status_code=422, detail="Número de etapa no válido.")
    reason = (payload.reason or "").strip()
    if payload.status in {"rejected", "needs_correction"} and not reason:
        raise HTTPException(status_code=422, detail="Debes indicar el motivo de rechazo o corrección.")
    application = db.get(Application, application_id)
    if application is None:
        raise HTTPException(status_code=404, detail="Expediente no encontrado.")
    step = db.scalar(select(AccountStep).where(
        AccountStep.application_id == application_id,
        AccountStep.step_number == step_number,
    ))
    if step is None:
        raise HTTPException(status_code=404, detail="Etapa no encontrada.")
    previous = step.status
    step.status = payload.status
    if payload.status == "needs_correction":
        application.status = "needs_correction"
    elif payload.status == "rejected":
        application.status = "rejected"
    elif payload.status == "approved":
        all_steps = db.scalars(select(AccountStep).where(AccountStep.application_id == application_id)).all()
        if all(s.step_number == 1 or s.status in {"approved", "completed", "externally_verified"} for s in all_steps):
            application.status = "approved"
        else:
            application.status = "in_review"
    elif payload.status == "pending":
        application.status = "in_review"
    db.add(AuditLog(
        actor_user_id=actor.id,
        application_id=application_id,
        action=f"step_status_changed:{step_number}:{payload.status}",
        reason=f"Estado anterior: {previous}. {reason}".strip(),
    ))
    db.commit()
    db.refresh(step)
    return {
        "application_id": application_id, "step_number": step_number,
        "previous_status": previous, "status": step.status,
        "reason": reason, "updated_at": step.updated_at.isoformat() if step.updated_at else None,
        "message": "Decisión administrativa registrada en la auditoría NEXUS.",
    }
