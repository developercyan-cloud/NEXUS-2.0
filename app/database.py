import os
from sqlalchemy import create_engine, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker

class Base(DeclarativeBase):
    pass

def normalize_database_url(value: str) -> str:
    value = value.strip()
    if value.startswith("postgres://"):
        value = "postgresql://" + value[len("postgres://"):]
    if value.startswith("postgresql://"):
        value = "postgresql+psycopg://" + value[len("postgresql://"):]
    return value

raw_database_url = os.getenv("DATABASE_URL", "")
engine = None
SessionLocal = None

if raw_database_url:
    database_url = normalize_database_url(raw_database_url)
    engine = create_engine(database_url, pool_pre_ping=True, pool_recycle=300)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)

def check_database() -> bool:
    if engine is None:
        return False
    with engine.connect() as connection:
        connection.execute(text("SELECT 1"))
    return True
