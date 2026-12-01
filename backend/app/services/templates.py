"""Template gallery loader and in-memory enrollment capture sessions."""
from __future__ import annotations

import logging
import threading
import time
import uuid
from dataclasses import dataclass, field

import numpy as np
from sqlalchemy import select

from ai_engine.config import MODEL_VERSION
from ai_engine.runtime import CachedTemplate
from app.core.db import SessionLocal
from app.core.security import decrypt_template
from app.models import Consent, FaceTemplate, Student, StudentStatus, utcnow

log = logging.getLogger("smartattend.templates")


def load_gallery() -> dict[uuid.UUID, CachedTemplate]:
    """Decrypt active templates of students with active, unexpired consent."""
    out: dict[uuid.UUID, CachedTemplate] = {}
    now = utcnow()
    with SessionLocal() as db:
        rows = db.execute(
            select(FaceTemplate)
            .join(Student, Student.id == FaceTemplate.student_id)
            .join(Consent, (Consent.student_id == Student.id) & Consent.withdrawn_at.is_(None))
            .where(FaceTemplate.active, FaceTemplate.expires_at > now, Consent.retention_until > now,
                   Student.status == StudentStatus.ENROLLED.value)
        ).scalars().all()
        for t in rows:
            if t.model_version != MODEL_VERSION:
                log.warning("Skipping template with incompatible model version %s", t.model_version)
                continue
            try:
                vec = decrypt_template(t.ciphertext, t.nonce, t.student_id, t.model_version)
            except Exception:  # noqa: BLE001 - tampered / wrong key
                log.error("Template for a student failed authentication; skipping")
                continue
            out[t.student_id] = CachedTemplate(vector=vec, expires_at=t.expires_at)
    return out


# ------------------------------------------------------------------ enrollment capture sessions
REQUIRED_IMAGES = 10
MAX_IMAGES = 20
DUPLICATE_SIMILARITY = 0.97      # near-identical capture -> ask for more variation
ENROLLMENT_TTL_S = 15 * 60


@dataclass
class EnrollmentCapture:
    id: str
    student_id: uuid.UUID
    actor_id: uuid.UUID
    created: float = field(default_factory=time.monotonic)
    embeddings: list[np.ndarray] = field(default_factory=list)   # in memory only; frames are never kept

    @property
    def expired(self) -> bool:
        return time.monotonic() - self.created > ENROLLMENT_TTL_S


class EnrollmentStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._items: dict[str, EnrollmentCapture] = {}

    def create(self, student_id: uuid.UUID, actor_id: uuid.UUID) -> EnrollmentCapture:
        with self._lock:
            self._purge()
            # one capture per student at a time
            for k, v in list(self._items.items()):
                if v.student_id == student_id:
                    del self._items[k]
            cap = EnrollmentCapture(id=uuid.uuid4().hex, student_id=student_id, actor_id=actor_id)
            self._items[cap.id] = cap
            return cap

    def get(self, cap_id: str) -> EnrollmentCapture | None:
        with self._lock:
            self._purge()
            return self._items.get(cap_id)

    def discard(self, cap_id: str) -> None:
        with self._lock:
            cap = self._items.pop(cap_id, None)
            if cap:
                cap.embeddings.clear()

    def discard_student(self, student_id: uuid.UUID) -> None:
        with self._lock:
            for k, v in list(self._items.items()):
                if v.student_id == student_id:
                    v.embeddings.clear()
                    del self._items[k]

    def _purge(self) -> None:
        for k, v in list(self._items.items()):
            if v.expired:
                v.embeddings.clear()
                del self._items[k]


enrollment_store = EnrollmentStore()
