# Telegram Bot and Mini App

NEXUS uses one FastAPI application, one PostgreSQL database, and the same role/authorization rules for the web portal and Telegram Mini App.

## Railway variables

Set these variables on the existing NEXUS application service:

- `TELEGRAM_BOT_TOKEN`: token from BotFather; keep it secret.
- `TELEGRAM_BOT_USERNAME`: bot username without the @.
- `TELEGRAM_WEBHOOK_SECRET`: random secret used to authenticate Telegram webhook requests (1–256 characters; use letters, digits, underscore, and hyphen).
- `TELEGRAM_MINI_APP_URL`: HTTPS URL of the deployed NEXUS Mini App (normally the Railway public domain).

Do not create a second Railway application service or a second database.

## Link an existing NEXUS account

1. Sign in to NEXUS in the web portal.
2. Use **Vincular Telegram** to generate a one-time link.
3. Open the link and press Start in the bot.
4. The bot binds that Telegram user to the signed-in NEXUS account. The link expires after ten minutes and can be used once.

The Mini App verifies Telegram's signed `initData` on the server. A Telegram identity is not allowed to create or access a NEXUS account until it has been linked to an existing account.

## Configure the webhook

After deployment, set the webhook once using Telegram's Bot API:

```text
https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook?url=https://<YOUR_DOMAIN>/api/telegram/webhook&secret_token=<TELEGRAM_WEBHOOK_SECRET>
```

Use URL encoding for the secret if needed. Keep the token and secret out of source control and chat logs. Confirm with `getWebhookInfo` and check `GET /api/health`.

## Security

- The webhook validates Telegram's secret-token header.
- Mini App `initData` is HMAC-validated and time-limited.
- Linking tokens are random, hashed in PostgreSQL, one-use, and expire after ten minutes.
- The linked Telegram account receives the same NEXUS role as its existing user; it cannot elevate privileges.
- Moderators remain read-only; only superadmins can perform administrative actions.
- Do not send passwords, OTPs, full SSNs, or private documents through bot messages.
