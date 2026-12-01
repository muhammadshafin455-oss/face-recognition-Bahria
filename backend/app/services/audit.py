"""Audit logging. Never pass secrets, raw frames, embeddings or similarity vectors here."""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.orm import Session

from app.models import AuditLog

_FORBIDDEN_KEYS = {"password", "token", "embedding", "template", "ciphertext", "frame", "image", "key"}


def _scrub(meta: dict[str, Any]) -> dict[str, Any]:
    clean: dict[str, Any] = {}
    for k, v in meta.items():
        if any(bad in k.lower() for bad in _FORBIDDEN_KEYS):
            continue
        if isinstance(v, (str, int, float, bool)) or v is None:
            clean[k] = v
        elif isinstance(v, uuid.UUID):
            clean[k] = str(v)
        elif isinstance(v, (list, tuple)):
            clean[k] = [str(x) for x in v][:50]
        else:
            clean[k] = str(v)
    return clean


def audit(
    db: Session,
    actor_id: uuid.UUID | None,
    action: str,
    resource_type: str,
    resource_ref: str | uuid.UUID | None = None,
    **meta: Any,
) -> None:
    """Add an audit row to the current transaction (caller commits)."""
    db.add(
        AuditLog(
            actor_id=actor_id,
            action=action,
            resource_type=resource_type,
            resource_ref=str(resource_ref) if resource_ref else None,
            safe_metadata=_scrub(meta),
        )
    )
