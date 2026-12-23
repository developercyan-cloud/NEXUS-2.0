import hashlib
import hmac
import json
import os
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import TelegramLinkToken, User
from app.security import create_access_token, get_current_user, get_db

router = APIRouter(prefix="/api/telegram", tags=["telegram"])


class MiniAppAuthInput(BaseModel):
    init_data: str = Field(min_length=1, max_length=8192)


def _bot_token() -> str:
    token = os.getenv("TELEGRAM_BOT_TOKEN", "")
    if not token:
        raise HTTPException(status_code=503, detail="Telegram integration is not configured.")
    return token


def _verify_init_data(init_data: str) -> dict:
    token = _bot_token()
    try:
        parsed = urllib.parse.parse_qs(init_data, strict_parsing=True)
        received_hash = parsed.pop("hash")[0]
        fields = {key: values[0] for key, values in parsed.items()}
        auth_date = int(fields["auth_date"])
        if abs(int(time.time()) - auth_date) > 86400:
            raise ValueError("Expired Telegram init data")
        data_check_string = "\n".join(f"{key}={value}" for key, value in sorted(fields.items()))
        secret_key = hmac.new(b"WebAppData", token.encode(), hashlib.sha256).digest()
        expected_hash = hmac.new(secret_key, data_check_string.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(received_hash, expected_hash):
            raise ValueError("Invalid Telegram signature")
        user_data = json.loads(fields["user"])
        if not user_data.get("id"):
            raise ValueError("Missing Telegram user")
        return user_data
    except (KeyError, ValueError, IndexError, json.JSONDecodeError):
        raise HTTPException(status_code=401, detail="Invalid or expired Telegram session.")


def _telegram_call(method: str, payload: dict) -> dict:
    token = _bot_token()
    request = urllib.request.Request(
        f"https://api.telegram.org/bot{token}/{method}",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            result = json.loads(response.read().decode())
        if not result.get("ok"):
            raise RuntimeError("Telegram API rejected the request")
        return result.get("result", {})
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        raise RuntimeError("Telegram API is temporarily unavailable") from exc


@router.post("/auth")
def mini_app_auth(payload: MiniAppAuthInput, db: Session = Depends(get_db)):
    telegram_user = _verify_init_data(payload.init_data)
    user = db.scalar(select(User).where(User.telegram_user_id == int(telegram_user["id"])))
    if user is None or not user.is_active:
        raise HTTPException(status_code=403, detail="Vincula primero tu cuenta NEXUS desde el portal web.")
    return {
        "access_token": create_access_token(user.id, user.token_version),
        "token_type": "bearer",
        "user": {
            "id": user.id, "email": user.email, "first_name": user.first_name,
            "last_name": user.last_name, "phone": user.phone, "role": user.role,
            "is_active": user.is_active,
        },
    }



@router.get("/link/status")
def link_status(current_user: User = Depends(get_current_user)):
    return {"linked": current_user.telegram_user_id is not None}


@router.post("/link")
def create_link(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if current_user.telegram_user_id:
        raise HTTPException(status_code=409, detail="Esta cuenta ya está vinculada a Telegram.")
    bot_username = os.getenv("TELEGRAM_BOT_USERNAME", "").strip().lstrip("@")
    if not bot_username:
        raise HTTPException(status_code=503, detail="Configure TELEGRAM_BOT_USERNAME en Railway.")
    now = datetime.now(timezone.utc)
    db.query(TelegramLinkToken).filter(
        TelegramLinkToken.user_id == current_user.id,
        TelegramLinkToken.used_at.is_(None),
    ).delete(synchronize_session=False)
    raw_token = secrets.token_urlsafe(32)
    db.add(TelegramLinkToken(
        user_id=current_user.id,
        token_hash=hashlib.sha256(raw_token.encode()).hexdigest(),
        expires_at=now + timedelta(minutes=10),
    ))
    db.commit()
    return {"url": f"https://t.me/{bot_username}?start={raw_token}", "expires_in_seconds": 600}


@router.post("/webhook")
async def webhook(
    request: Request,
    x_telegram_bot_api_secret_token: str | None = Header(default=None),
    db: Session = Depends(get_db),
):
    expected_secret = os.getenv("TELEGRAM_WEBHOOK_SECRET", "")
    if not expected_secret or not hmac.compare_digest(x_telegram_bot_api_secret_token or "", expected_secret):
        raise HTTPException(status_code=401, detail="Invalid webhook secret.")
    update = await request.json()
    message = update.get("message") or update.get("edited_message")
    if not message or not message.get("text"):
        return {"ok": True}
    chat_id = message.get("chat", {}).get("id")
    telegram_user_id = message.get("from", {}).get("id")
    text = message["text"].strip()
    if not chat_id or not telegram_user_id:
        return {"ok": True}

    if text.startswith("/start"):
        parts = text.split(maxsplit=1)
        link_value = parts[1].strip() if len(parts) == 2 else ""
        if link_value:
            token_hash = hashlib.sha256(link_value.encode()).hexdigest()
            link = db.scalar(select(TelegramLinkToken).where(
                TelegramLinkToken.token_hash == token_hash,
                TelegramLinkToken.used_at.is_(None),
                TelegramLinkToken.expires_at > datetime.now(timezone.utc),
            ))
            if link is None:
                reply = "El enlace venció o ya fue utilizado. Genera uno nuevo desde tu cuenta NEXUS."
            else:
                owner = db.get(User, link.user_id)
                other = db.scalar(select(User).where(User.telegram_user_id == int(telegram_user_id)))
                if owner is None or not owner.is_active:
                    reply = "No fue posible vincular la cuenta. Contacta al administrador de NEXUS."
                elif other is not None and other.id != owner.id:
                    reply = "Esta cuenta de Telegram ya está vinculada a otro usuario NEXUS."
                elif owner.telegram_user_id not in (None, int(telegram_user_id)):
                    reply = "La cuenta NEXUS ya está vinculada a otro usuario de Telegram."
                else:
                    owner.telegram_user_id = int(telegram_user_id)
                    owner.telegram_chat_id = int(chat_id)
                    link.used_at = datetime.now(timezone.utc)
                    db.add(owner)
                    db.add(link)
                    db.commit()
                    reply = f"Cuenta NEXUS vinculada correctamente, {owner.first_name}. Abre la Mini App para continuar."
        else:
            reply = "Bienvenido a NEXUS. Para vincular tu cuenta, inicia sesión en el portal web y selecciona «Vincular Telegram»."
        keyboard = None
        mini_url = os.getenv("TELEGRAM_MINI_APP_URL", "").strip()
        if mini_url:
            keyboard = {"inline_keyboard": [[{"text": "Abrir NEXUS", "web_app": {"url": mini_url}}]]}
        payload = {"chat_id": chat_id, "text": reply}
        if keyboard:
            payload["reply_markup"] = keyboard
        try:
            _telegram_call("sendMessage", payload)
        except RuntimeError:
            # Acknowledge the webhook; Telegram retries are not used for user-facing delivery.
            pass
    elif text.startswith("/help"):
        try:
            _telegram_call("sendMessage", {"chat_id": chat_id, "text": "Usa el botón Abrir NEXUS para entrar a tu expediente. La vinculación se realiza desde el portal web."})
        except RuntimeError:
            pass
    return {"ok": True}
