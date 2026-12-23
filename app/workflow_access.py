from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AccountStep

APPROVED_STEP_STATUSES = {"approved", "completed", "externally_verified"}


def require_previous_stage_approved(db: Session, application_id: int, step_number: int) -> None:
    """Enforce sequential onboarding. Step 1 is successful account creation.

    Older records stored step 1 as pending; that legacy state is accepted only
    as the prerequisite for step 2.
    """
    if step_number <= 1:
        return
    previous = db.scalar(
        select(AccountStep).where(
            AccountStep.application_id == application_id,
            AccountStep.step_number == step_number - 1,
        )
    )
    if previous is None:
        raise HTTPException(status_code=409, detail="La etapa anterior no está disponible.")
    if step_number == 2 and previous.status in {"pending", "completed", "approved"}:
        return
    if previous.status not in APPROVED_STEP_STATUSES:
        raise HTTPException(
            status_code=409,
            detail="Esta etapa permanece bloqueada hasta que la etapa anterior sea aprobada por el administrador.",
        )
