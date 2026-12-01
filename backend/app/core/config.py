"""Application settings loaded from environment / backend/.env."""
from __future__ import annotations

import base64
from functools import lru_cache
from pathlib import Path

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]


def _psycopg_url(url: str) -> str:
    """Neon hands out postgresql:// URLs; SQLAlchemy needs the psycopg 3 driver name."""
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://"):]
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    return url


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", extra="ignore")

    database_url: str
    direct_database_url: str | None = None
    test_database_url: str | None = None

    template_encryption_key: str
    template_key_id: str = "k1"

    app_env: str = "development"
    frontend_origin: str = "http://localhost:5173"
    timezone: str = "Asia/Karachi"
    cookie_secure: bool = False
    session_ttl_hours: int = 12

    demo_admin_email: str = "admin@smartattend.local"
    demo_admin_password: str | None = None
    demo_teacher_email: str = "teacher@smartattend.local"
    demo_teacher_password: str | None = None

    models_dir: Path = BACKEND_DIR / "models"

    # Frame endpoint limits
    max_frame_bytes: int = 1_500_000
    max_frames_per_second: float = 8.0

    @field_validator("database_url", "direct_database_url", "test_database_url")
    @classmethod
    def _normalize(cls, v: str | None) -> str | None:
        return _psycopg_url(v) if v else v

    @field_validator("models_dir")
    @classmethod
    def _abs_models(cls, v: Path) -> Path:
        return v if v.is_absolute() else (BACKEND_DIR / v).resolve()

    @property
    def encryption_key_bytes(self) -> bytes:
        key = base64.b64decode(self.template_encryption_key)
        if len(key) != 32:
            raise ValueError("TEMPLATE_ENCRYPTION_KEY must decode to exactly 32 bytes")
        return key

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
