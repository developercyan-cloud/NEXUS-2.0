import json
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AccountStep, Application, Document, User
from app.security import get_current_user, get_db

router = APIRouter(prefix="/api/applications", tags=["application-workflow"])

EDITABLE_STAGES = {2, 3, 4, 5, 6}
STAGE_KEYS = {
    2: "personal",
    3: "license",
    4: "vehicle",
    5: "vehicle_documents",
    6: "consent",
}

class StepUpdate(BaseModel):
    action: Literal["draft", "submit"] = "draft"
    data: dict[str, Any] = Field(default_factory=dict)

def _get_application(db: Session, user_id: int) -> Application:
    application = db.scalar(
        select(Application)
        .where(Application.user_id == user_id)
        .order_by(Application.id.desc())
    )
    if application is None:
        raise HTTPException(status_code=404, detail="No se encontró un expediente para esta cuenta.")
    return application

def _validate_stage(step_number: int, data: dict[str, Any], action: str) -> None:
    required = {
        2: ["date_of_birth", "street", "city", "state", "postal_code", "country"],
        3: ["license_number", "issuing_state", "issue_date", "expiration_date"],
        4: ["make", "model", "year", "color", "plate_state", "plate_number"],
        5: ["registration_status", "insurance_status"],
        6: ["information_accuracy", "privacy_acknowledgement", "background_check_authorization"],
    }
    if action == "draft":
        return
    missing = [key for key in required[step_number] if data.get(key) in (None, "", False)]
    if missing:
        raise HTTPException(
            status_code=422,
            detail={"message": "Completa los campos obligatorios antes de enviar.", "missing_fields": missing},
        )
    if step_number == 3 and data.get("expiration_date", "") <= data.get("issue_date", ""):
        raise HTTPException(status_code=422, detail="La fecha de vencimiento debe ser posterior a la fecha de expedición.")
    if step_number == 4:
        try:
            year = int(data.get("year"))
        except (TypeError, ValueError):
            raise HTTPException(status_code=422, detail="El año del vehículo no es válido.")
        if year < 1980 or year > 2100:
            raise HTTPException(status_code=422, detail="El año del vehículo no es válido.")

@router.put("/me/steps/{step_number}")
def update_my_step(
    step_number: int,
    payload: StepUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if step_number not in EDITABLE_STAGES:
        raise HTTPException(status_code=403, detail="Esta etapa no se puede editar desde el portal del conductor.")
    application = _get_application(db, current_user.id)
    step = db.scalar(
        select(AccountStep).where(
            AccountStep.application_id == application.id,
            AccountStep.step_number == step_number,
            AccountStep.step_key == STAGE_KEYS[step_number],
        )
    )
    if step is None:
        raise HTTPException(status_code=404, detail="No se encontró esta etapa.")
    if step.status in {"pending", "external_pending", "approved", "completed", "externally_verified"}:
        raise HTTPException(status_code=409, detail="Esta etapa ya fue enviada o finalizada y está bloqueada. Solo podrá editarse si el equipo revisor solicita correcciones.")
    _validate_stage(step_number, payload.data, payload.action)
    if payload.action == "submit" and step_number in {3, 5}:
        required_documents = {3: {"driver_license"}, 5: {"vehicle_registration", "auto_insurance"}}[step_number]
        uploaded_documents = set(db.scalars(select(Document.document_type).where(
            Document.application_id == application.id,
            Document.step_number == step_number,
            Document.is_current.is_(True),
            Document.review_status != "superseded",
        )).all())
        missing_documents = sorted(required_documents - uploaded_documents)
        if missing_documents:
            raise HTTPException(
                status_code=422,
                detail={"message": "Carga los documentos requeridos antes de enviar esta etapa.", "missing_documents": missing_documents},
            )

    # Persist only fields belonging to this stage; never accept credential or SSN fields.
    forbidden = {"password", "uber_password", "otp", "ssn", "social_security_number"}
    if forbidden.intersection({str(key).lower() for key in payload.data}):
        raise HTTPException(status_code=422, detail="No se permite almacenar contraseñas, códigos OTP ni SSN.")
    step.notes = json.dumps(payload.data, ensure_ascii=False)
    step.status = "pending" if payload.action == "submit" else "in_progress"
    if payload.action == "submit":
        unresolved = db.scalars(select(AccountStep).where(
            AccountStep.application_id == application.id,
            AccountStep.status.in_({"needs_correction", "rejected"}),
        )).all()
        application.status = "needs_correction" if unresolved else "in_review"
    db.commit()
    db.refresh(step)
    return {
        "step_number": step.step_number,
        "status": step.status,
        "updated_at": step.updated_at.isoformat() if step.updated_at else None,
        "message": "Etapa enviada para revisión interna." if payload.action == "submit" else "Borrador guardado correctamente.",
    }
