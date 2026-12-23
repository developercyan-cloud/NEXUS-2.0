import json
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.models import AccountStep, Application, AuditLog, Consent, Document, User
from app.security import get_current_user, get_db
from app.storage import quarantine_application_files, restore_quarantined_files, purge_quarantined_files
from app.workflow_access import require_previous_stage_approved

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
        "content_type": d.content_type, "file_size": d.file_size, "review_reason": d.review_reason,
        "is_current": d.is_current,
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
    require_previous_stage_approved(db, application_id, step_number)
    if payload.status == "approved" and 2 <= step_number <= 6 and step.status != "pending":
        raise HTTPException(status_code=409, detail="Solo puedes aprobar una etapa que el conductor haya enviado para revisión.")
    if payload.status == "approved" and step_number in {3, 5}:
        required_documents = {3: {"driver_license"}, 5: {"vehicle_registration", "auto_insurance"}}[step_number]
        reviewed_documents = set(db.scalars(select(Document.document_type).where(
            Document.application_id == application_id,
            Document.step_number == step_number,
            Document.is_current.is_(True),
            Document.review_status == "approved",
        )).all())
        missing_reviews = sorted(required_documents - reviewed_documents)
        if missing_reviews:
            raise HTTPException(
                status_code=409,
                detail={"message": "No se puede aprobar la etapa hasta aprobar sus documentos requeridos.", "documents_pending_review": missing_reviews},
            )
    previous = step.status
    step.status = payload.status
    if payload.status == "needs_correction":
        application.status = "needs_correction"
    elif payload.status == "rejected":
        application.status = "rejected"
    elif payload.status == "approved":
        all_steps = db.scalars(select(AccountStep).where(AccountStep.application_id == application_id)).all()
        if all((s.step_number == 1 and s.status in {"pending", "approved", "completed"}) or s.status in {"approved", "completed", "externally_verified"} for s in all_steps):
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


class UserStatusChange(BaseModel):
    is_active: bool
    reason: str = Field(min_length=5, max_length=2000)


class UserDeletion(BaseModel):
    reason: str = Field(min_length=5, max_length=2000)


@router.get("/dashboard")
def admin_dashboard(
    _staff: User = Depends(require_staff),
    db: Session = Depends(get_db),
):
    """Aggregated operational metrics visible to moderators and superadmins."""
    now = datetime.now(timezone.utc)
    today = now.date()
    drivers = db.scalars(select(User).where(User.role == "driver")).all()
    applications = db.scalars(select(Application).order_by(Application.updated_at.desc())).all()
    documents_pending = db.scalar(
        select(func.count(Document.id)).where(
            Document.is_current.is_(True),
            Document.review_status.in_({"pending", "in_review"}),
        )
    ) or 0
    counts = {
        "total_users": len(drivers),
        "active_users": sum(1 for user in drivers if user.is_active),
        "inactive_users": sum(1 for user in drivers if not user.is_active),
        "new_users_today": sum(1 for user in drivers if user.created_at and user.created_at.date() == today),
        "total_applications": len(applications),
        "in_progress": sum(1 for app in applications if app.status == "in_progress"),
        "in_review": sum(1 for app in applications if app.status == "in_review"),
        "approved": sum(1 for app in applications if app.status == "approved"),
        "rejected": sum(1 for app in applications if app.status == "rejected"),
        "needs_correction": sum(1 for app in applications if app.status == "needs_correction"),
        "pending_documents": int(documents_pending),
    }
    logs = db.scalars(select(AuditLog).order_by(AuditLog.created_at.desc()).limit(8)).all()
    recent_activity = []
    for log in logs:
        actor = db.get(User, log.actor_user_id) if log.actor_user_id else None
        recent_activity.append({
            "id": log.id,
            "action": log.action,
            "reason": log.reason,
            "actor": f"{actor.first_name} {actor.last_name}" if actor else "Sistema",
            "application_id": log.application_id,
            "created_at": log.created_at.isoformat() if log.created_at else None,
        })
    alerts = []
    for app in applications:
        if app.status in {"needs_correction", "rejected", "in_review"}:
            driver = db.get(User, app.user_id)
            alerts.append({
                "application_id": app.id,
                "status": app.status,
                "driver": f"{driver.first_name} {driver.last_name}" if driver else "Usuario",
                "updated_at": app.updated_at.isoformat() if app.updated_at else None,
            })
        if len(alerts) >= 8:
            break
    return {"metrics": counts, "recent_activity": recent_activity, "alerts": alerts, "role": _staff.role}


@router.get("/users")
def list_driver_users(
    search: str | None = Query(default=None, max_length=160),
    actor: User = Depends(require_staff),
    db: Session = Depends(get_db),
):
    """Read-only driver directory for moderators and superadmins."""
    stmt = select(User).where(User.role == "driver").order_by(User.created_at.desc(), User.id.desc())
    users = db.scalars(stmt).all()
    needle = (search or "").strip().lower()
    items = []
    for target in users:
        if needle and needle not in f"{target.first_name} {target.last_name} {target.email}".lower() and needle not in str(target.id):
            continue
        application = db.scalar(
            select(Application).where(Application.user_id == target.id).order_by(Application.id.desc())
        )
        account_step = db.scalar(
            select(AccountStep).where(
                AccountStep.application_id == application.id,
                AccountStep.step_number == 1,
            )
        ) if application else None
        account_data = parse_step_data(account_step.notes if account_step else None)
        steps = db.scalars(
            select(AccountStep).where(AccountStep.application_id == application.id)
        ).all() if application else []
        completed_steps = sum(1 for step in steps if step.status in {"approved", "completed", "externally_verified"})
        next_step = next((step.step_number for step in sorted(steps, key=lambda item: item.step_number)
                          if step.status not in {"approved", "completed", "externally_verified"}), None)
        if next_step is None and len(steps) < 10:
            next_step = max((step.step_number for step in steps), default=0) + 1
        latest_step_activity = max((step.updated_at for step in steps if step.updated_at), default=None)
        latest_audit_activity = db.scalar(
            select(func.max(AuditLog.created_at)).where(AuditLog.application_id == application.id)
        ) if application else None
        activity_dates = [value for value in (
            application.updated_at if application else None,
            latest_step_activity,
            latest_audit_activity,
        ) if value]
        last_activity = max(activity_dates) if activity_dates else target.created_at
        items.append({
            "id": target.id, "first_name": target.first_name, "last_name": target.last_name,
            "email": target.email, "phone": target.phone, "role": target.role,
            "is_active": target.is_active, "platform": account_data.get("platform"),
            "application_status": application.status if application else None,
            "created_at": target.created_at.isoformat() if target.created_at else None,
            "current_step": next_step, "steps_completed": completed_steps,
            "steps_total": 10, "progress_percent": round(completed_steps / 10 * 100),
            "last_activity": last_activity.isoformat() if last_activity else None,
        })
    return {"items": items, "total": len(items), "role": actor.role}


@router.patch("/users/{user_id}/status")
def change_driver_status(
    user_id: int,
    payload: UserStatusChange,
    actor: User = Depends(require_superadmin),
    db: Session = Depends(get_db),
):
    target = db.get(User, user_id)
    if target is None or target.role != "driver":
        raise HTTPException(status_code=404, detail="Usuario conductor no encontrado.")
    if target.id == actor.id:
        raise HTTPException(status_code=400, detail="No puedes modificar tu propia cuenta.")
    if len(payload.reason.strip()) < 5:
        raise HTTPException(status_code=422, detail="El motivo debe contener al menos 5 caracteres útiles.")
    if target.is_active == payload.is_active:
        return {"user_id": target.id, "is_active": target.is_active, "message": "La cuenta ya tenía ese estado."}
    target.is_active = payload.is_active
    target.token_version += 1
    action = "user_unblocked" if payload.is_active else "user_blocked"
    db.add(AuditLog(
        actor_user_id=actor.id,
        application_id=None,
        action=action,
        reason=f"Usuario #{target.id} ({target.email}). {payload.reason.strip()}",
    ))
    db.commit()
    return {
        "user_id": target.id, "is_active": target.is_active,
        "message": "Cuenta desbloqueada." if target.is_active else "Cuenta bloqueada. Los tokens existentes dejan de autorizar solicitudes.",
    }


@router.delete("/users/{user_id}")
def delete_driver_user(
    user_id: int,
    payload: UserDeletion,
    actor: User = Depends(require_superadmin),
    db: Session = Depends(get_db),
):
    target = db.get(User, user_id)
    if target is None or target.role != "driver":
        raise HTTPException(status_code=404, detail="Usuario conductor no encontrado.")
    if len(payload.reason.strip()) < 5:
        raise HTTPException(status_code=422, detail="El motivo debe contener al menos 5 caracteres útiles.")
    applications = db.scalars(select(Application).where(Application.user_id == target.id)).all()
    application_ids = [application.id for application in applications]
    quarantined = []
    if application_ids:
        stored_documents = db.scalars(
            select(Document).where(Document.application_id.in_(application_ids))
        ).all()
        if stored_documents:
            try:
                for application in applications:
                    quarantined.append((application.id, quarantine_application_files(application.id)))
            except RuntimeError as exc:
                for app_id, folder in reversed(quarantined):
                    restore_quarantined_files(app_id, folder)
                raise HTTPException(status_code=503, detail=f"No se pudo acceder al almacenamiento privado: {exc}")
        db.execute(update(AuditLog).where(AuditLog.application_id.in_(application_ids)).values(application_id=None))
        for application in applications:
            db.query(Document).filter(Document.application_id == application.id).delete(synchronize_session=False)
            db.query(AccountStep).filter(AccountStep.application_id == application.id).delete(synchronize_session=False)
            db.query(Consent).filter(Consent.application_id == application.id).delete(synchronize_session=False)
            db.delete(application)
    db.execute(update(AuditLog).where(AuditLog.actor_user_id == target.id).values(actor_user_id=None))
    db.add(AuditLog(
        actor_user_id=actor.id,
        application_id=None,
        action="user_deleted",
        reason=f"Usuario #{target.id} eliminado. {payload.reason.strip()}",
    ))
    db.delete(target)
    try:
        db.commit()
    except Exception:
        db.rollback()
        for app_id, folder in reversed(quarantined):
            restore_quarantined_files(app_id, folder)
        raise
    for _app_id, folder in quarantined:
        try:
            purge_quarantined_files(folder)
        except OSError:
            # The database deletion is final; an inaccessible quarantine remains private under /data.
            pass
    return {"user_id": user_id, "message": "Usuario, expediente y archivos privados eliminados. La acción quedó registrada en auditoría."}
