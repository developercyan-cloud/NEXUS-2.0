import json
import re
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AccountStep, Application, AuditLog, User
from app.security import create_access_token, get_current_user, get_db, hash_password, verify_password

router = APIRouter(prefix="/api/auth", tags=["authentication"])


def _step_data(raw: str | None) -> dict:
    if not raw:
        return {}
    try:
        value = json.loads(raw)
        return value if isinstance(value, dict) else {}
    except (TypeError, json.JSONDecodeError):
        return {}

STAGES = [
    (1, "account"), (2, "personal"), (3, "license"), (4, "vehicle"),
    (5, "vehicle_documents"), (6, "consent"), (7, "external_checks"),
    (8, "document_review"), (9, "final_review"), (10, "completion"),
]

class RegisterInput(BaseModel):
    first_name: str = Field(min_length=1, max_length=100)
    last_name: str = Field(min_length=1, max_length=100)
    email: str = Field(min_length=5, max_length=320)
    phone: str | None = Field(default=None, max_length=40)
    password: str = Field(min_length=12, max_length=128)
    platform: Literal["doordash", "lyft"] | None = None

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        value = value.strip().lower()
        if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value):
            raise ValueError("Enter a valid email address.")
        return value

    @field_validator("first_name", "last_name")
    @classmethod
    def clean_names(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("This field is required.")
        return value

class LoginInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str
    password: str

class UserOutput(BaseModel):
    id: int
    email: str
    first_name: str
    last_name: str
    phone: str | None
    role: str
    is_active: bool

def user_output(user: User) -> UserOutput:
    return UserOutput(
        id=user.id, email=user.email, first_name=user.first_name,
        last_name=user.last_name, phone=user.phone, role=user.role,
        is_active=user.is_active,
    )

@router.post("/register", status_code=status.HTTP_201_CREATED)
def register(payload: RegisterInput, db: Session = Depends(get_db)):
    # Fail before writing any records if token signing is not configured.
    create_access_token(0)
    existing = db.scalar(select(User).where(User.email == payload.email))
    if existing:
        raise HTTPException(status_code=409, detail="An account with this email already exists.")

    user = User(
        email=payload.email,
        password_hash=hash_password(payload.password),
        first_name=payload.first_name.strip(),
        last_name=payload.last_name.strip(),
        phone=payload.phone.strip() if payload.phone else None,
        role="driver",
        is_active=True,
    )
    db.add(user)
    db.flush()

    application = Application(user_id=user.id, status="in_progress")
    db.add(application)
    db.flush()

    for number, key in STAGES:
        db.add(AccountStep(
            application_id=application.id,
            step_number=number,
            step_key=key,
            status="completed" if number == 1 else "not_started",
            notes=json.dumps({"platform": payload.platform}) if number == 1 and payload.platform else None,
        ))

    db.commit()
    db.refresh(user)
    return {
        "access_token": create_access_token(user.id, user.token_version),
        "token_type": "bearer",
        "user": user_output(user).model_dump(),
        "application_id": application.id,
        "message": "Account created. Complete the NEXUS onboarding steps.",
    }

@router.post("/login")
def login(payload: LoginInput, db: Session = Depends(get_db)):
    email = payload.email.strip().lower()
    user = db.scalar(select(User).where(User.email == email))
    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Incorrect email or password.")
    if not user.is_active:
        raise HTTPException(status_code=403, detail="Account is disabled.")
    return {
        "access_token": create_access_token(user.id, user.token_version),
        "token_type": "bearer",
        "user": user_output(user).model_dump(),
    }

@router.get("/me", response_model=UserOutput)
def me(current_user: User = Depends(get_current_user)):
    return user_output(current_user)



@router.get("/application")
def my_application(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return only the authenticated driver's own application and workflow steps."""
    application = db.scalar(
        select(Application)
        .where(Application.user_id == current_user.id)
        .order_by(Application.id.desc())
    )
    if application is None:
        raise HTTPException(status_code=404, detail="No application found for this account.")

    steps = db.scalars(
        select(AccountStep)
        .where(AccountStep.application_id == application.id)
        .order_by(AccountStep.step_number)
    ).all()
    audit_entries = db.scalars(
        select(AuditLog).where(AuditLog.application_id == application.id)
        .order_by(AuditLog.created_at.desc()).limit(200)
    ).all()
    review_reasons = {}
    for entry in audit_entries:
        for number in range(2, 11):
            if entry.action in {
                f"step_status_changed:{number}:needs_correction",
                f"step_status_changed:{number}:rejected",
            } and number not in review_reasons:
                review_reasons[number] = entry.reason

    return {
        "application_id": application.id,
        "status": application.status,
        "steps": [
            {
                "id": step.id,
                "number": step.step_number,
                "key": step.step_key,
                "status": ("completed" if step.step_number == 1 and step.status == "pending" else step.status),
                "data": _step_data(step.notes),
                "review_reason": review_reasons.get(step.step_number) if step.status in {"needs_correction", "rejected", "in_progress"} else None,
                "updated_at": step.updated_at.isoformat() if step.updated_at else None,
            }
            for step in steps
        ],
    }
