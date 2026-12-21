# NEXUS 2.0

NEXUS is a driver onboarding and case-management platform. It provides a shared web experience and Telegram Bot/Mini App backed by one API and one PostgreSQL database.

## Product boundaries

- NEXUS tracks its own workflow and document-review states.
- It does not represent itself as Uber and does not claim an Uber account is approved or activated.
- External identity, background-check, and motor-vehicle checks must use authorized providers and record provider outcomes.
- Do not collect or store Uber passwords, one-time passcodes, or full Social Security numbers.
- Collect consent before any regulated verification and retain the consent record.

## Architecture

- FastAPI serves the API and the compiled web frontend from one Railway application service.
- PostgreSQL stores users, cases, workflow steps, documents metadata, and audit events.
- Private object storage is used for uploaded documents; never expose private uploads as public static files.
- Telegram webhook and Mini App call the same API and authorization layer.
- The PostgreSQL database may be a managed Railway resource; the application remains a single deployable service.

## Local development

Requirements: Python 3.12+, PostgreSQL 15+.

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
copy .env.example .env
uvicorn app.main:app --reload
```

On macOS/Linux, copy the environment file with `cp .env.example .env`.

API health: `GET /api/health`.

## Railway

1. Create a PostgreSQL resource in the Railway project.
2. Create one application service from this repository.
3. Set `DATABASE_URL` to the Railway PostgreSQL connection string.
4. Set a long random `SECRET_KEY`, `APP_ENV=production`, and Telegram settings only when configuring the bot.
5. Set a private document-storage provider and credentials before enabling document uploads.
6. Deploy using the included `Procfile`.

Do not commit secrets or production personal information.

## Initial scope

The workflow is configured for ten stages and includes role-aware access for drivers, moderators (read-only), and super administrators. City-specific requirements and actual third-party verification integrations must be configured and validated before production use.

See [docs/SECURITY.md](docs/SECURITY.md) and [docs/WORKFLOW.md](docs/WORKFLOW.md).
