"""Test configuration.

Unit tests need no database. Integration tests (tests/test_api.py) run only when
TEST_DATABASE_URL points at an *isolated* PostgreSQL database (e.g. a separate Neon
branch or database) — never the application database. They migrate it with Alembic
and truncate all tables between tests.
"""
from __future__ import annotations

import base64
import os
from pathlib import Path

_ENV = Path(__file__).resolve().parents[1] / ".env"
if not _ENV.exists():
    # CI without a .env: provide harmless placeholders for unit tests.
    os.environ.setdefault("DATABASE_URL", "postgresql://user:pass@localhost:5432/unused")
    os.environ.setdefault("TEMPLATE_ENCRYPTION_KEY", base64.b64encode(b"0" * 32).decode())
