"""SQLAlchemy ORM models — PRD §7.

All timestamps are TIMESTAMPTZ stored in UTC. UUID primary keys throughout.
Encrypted embeddings are BYTEA; no raw photos, frames or plaintext embeddings
are ever stored in the database.
"""
from __future__ import annotations

import enum
import uuid
from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.db import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _uuid_pk() -> Mapped[uuid.UUID]:
    return mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)


def _ts(nullable: bool = False, default: bool = False) -> Mapped[datetime]:
    kwargs = {"default": utcnow, "server_default": text("now()")} if default else {}
    return mapped_column(DateTime(timezone=True), nullable=nullable, **kwargs)  # type: ignore[arg-type]


# ---------------------------------------------------------------- enums (stored as text)
class Role(str, enum.Enum):
    ADMIN = "ADMIN"
    TEACHER = "TEACHER"
    EVALUATOR = "EVALUATOR"


class StudentStatus(str, enum.Enum):
    NOT_ENROLLED = "NOT_ENROLLED"
    ENROLLED = "ENROLLED"
    WITHDRAWN = "WITHDRAWN"
    DELETED = "DELETED"


class SessionStatus(str, enum.Enum):
    ACTIVE = "ACTIVE"
    CLOSED = "CLOSED"


class AttendanceStatus(str, enum.Enum):
    UNMARKED = "UNMARKED"
    PRESENT = "PRESENT"
    ABSENT = "ABSENT"


class AttendanceSource(str, enum.Enum):
    AI = "AI"
    MANUAL = "MANUAL"
    REVIEW = "REVIEW"
    SYSTEM = "SYSTEM"  # finalisation on close


class ReviewStatus(str, enum.Enum):
    PENDING = "PENDING"
    RESOLVED = "RESOLVED"
    DISMISSED = "DISMISSED"


class DecisionOutcome(str, enum.Enum):
    VERIFIED = "VERIFIED"
    ALREADY_MARKED = "ALREADY_MARKED"
    UNKNOWN = "UNKNOWN"
    LOW_QUALITY = "LOW_QUALITY"
    AMBIGUOUS = "AMBIGUOUS"
    CHALLENGE_REQUIRED = "CHALLENGE_REQUIRED"
    LIVENESS_FAILED = "LIVENESS_FAILED"
    NOT_ELIGIBLE = "NOT_ELIGIBLE"
    ENGINE_ERROR = "ENGINE_ERROR"


class DeletionStatus(str, enum.Enum):
    REQUESTED = "REQUESTED"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"


# ---------------------------------------------------------------- auth
class User(Base):
    __tablename__ = "users"
    id: Mapped[uuid.UUID] = _uuid_pk()
    email: Mapped[str] = mapped_column(String(320), unique=True, nullable=False)
    full_name: Mapped[str] = mapped_column(String(200), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[str] = mapped_column(String(20), nullable=False)
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=text("true"))
    must_change_password: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    created_at: Mapped[datetime] = _ts(default=True)

    __table_args__ = (CheckConstraint("role IN ('ADMIN','TEACHER','EVALUATOR')", name="ck_users_role"),)


class AuthSession(Base):
    __tablename__ = "auth_sessions"
    id: Mapped[uuid.UUID] = _uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    csrf_token: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = _ts(default=True)
    expires_at: Mapped[datetime] = _ts()
    revoked_at: Mapped[datetime | None] = _ts(nullable=True)

    user: Mapped[User] = relationship()


# ---------------------------------------------------------------- people & consent
class Student(Base):
    __tablename__ = "students"
    id: Mapped[uuid.UUID] = _uuid_pk()
    roll_number: Mapped[str] = mapped_column(String(50), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    email: Mapped[str | None] = mapped_column(String(320))
    status: Mapped[str] = mapped_column(String(20), nullable=False, default=StudentStatus.NOT_ENROLLED.value)
    created_at: Mapped[datetime] = _ts(default=True)
    updated_at: Mapped[datetime] = _ts(default=True)

    __table_args__ = (
        CheckConstraint("status IN ('NOT_ENROLLED','ENROLLED','WITHDRAWN','DELETED')", name="ck_students_status"),
        Index("ix_students_name", "name"),
    )


class Consent(Base):
    __tablename__ = "consents"
    id: Mapped[uuid.UUID] = _uuid_pk()
    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id", ondelete="CASCADE"), nullable=False, index=True)
    policy_version: Mapped[str] = mapped_column(String(40), nullable=False)
    consent_reference: Mapped[str] = mapped_column(String(120), nullable=False)
    granted_at: Mapped[datetime] = _ts()
    withdrawn_at: Mapped[datetime | None] = _ts(nullable=True)
    retention_until: Mapped[datetime] = _ts()
    recorded_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = _ts(default=True)

    __table_args__ = (
        # at most one active (non-withdrawn) consent per student
        Index("uq_consents_active", "student_id", unique=True, postgresql_where=text("withdrawn_at IS NULL")),
    )


class FaceTemplate(Base):
    __tablename__ = "face_templates"
    id: Mapped[uuid.UUID] = _uuid_pk()
    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id", ondelete="CASCADE"), nullable=False, index=True)
    ciphertext: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    nonce: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    key_id: Mapped[str] = mapped_column(String(40), nullable=False)
    model_version: Mapped[str] = mapped_column(String(80), nullable=False)
    embedding_dim: Mapped[int] = mapped_column(Integer, nullable=False)
    image_count: Mapped[int] = mapped_column(Integer, nullable=False)
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = _ts(default=True)
    expires_at: Mapped[datetime] = _ts()

    __table_args__ = (
        Index("uq_face_templates_active", "student_id", unique=True, postgresql_where=text("active")),
    )


# ---------------------------------------------------------------- courses
class Course(Base):
    __tablename__ = "courses"
    id: Mapped[uuid.UUID] = _uuid_pk()
    code: Mapped[str] = mapped_column(String(30), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    archived_at: Mapped[datetime | None] = _ts(nullable=True)
    created_at: Mapped[datetime] = _ts(default=True)


class CourseTeacher(Base):
    __tablename__ = "course_teachers"
    course_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("courses.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    assigned_at: Mapped[datetime] = _ts(default=True)


class CourseEnrollment(Base):
    __tablename__ = "course_enrollments"
    id: Mapped[uuid.UUID] = _uuid_pk()
    course_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("courses.id", ondelete="CASCADE"), nullable=False, index=True)
    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id", ondelete="CASCADE"), nullable=False, index=True)
    joined_at: Mapped[datetime] = _ts(default=True)
    removed_at: Mapped[datetime | None] = _ts(nullable=True)

    __table_args__ = (
        Index("uq_course_enrollments_active", "course_id", "student_id", unique=True,
              postgresql_where=text("removed_at IS NULL")),
    )


# ---------------------------------------------------------------- sessions & attendance
class AttendanceSession(Base):
    __tablename__ = "attendance_sessions"
    id: Mapped[uuid.UUID] = _uuid_pk()
    course_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("courses.id"), nullable=False, index=True)
    teacher_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default=SessionStatus.ACTIVE.value)
    paused: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    liveness_mode: Mapped[str] = mapped_column(String(20), nullable=False)
    started_at: Mapped[datetime] = _ts(default=True)
    closed_at: Mapped[datetime | None] = _ts(nullable=True)
    config_version: Mapped[str | None] = mapped_column(String(40))

    __table_args__ = (
        CheckConstraint("status IN ('ACTIVE','CLOSED')", name="ck_sessions_status"),
        Index("ix_sessions_started_at", "started_at"),
        # one active session per course at a time
        Index("uq_sessions_active_course", "course_id", unique=True, postgresql_where=text("status = 'ACTIVE'")),
    )


class SessionRoster(Base):
    __tablename__ = "session_roster"
    session_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("attendance_sessions.id", ondelete="CASCADE"), primary_key=True)
    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id", ondelete="CASCADE"), primary_key=True, index=True)


class AttendanceRecord(Base):
    __tablename__ = "attendance_records"
    id: Mapped[uuid.UUID] = _uuid_pk()
    session_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("attendance_sessions.id", ondelete="CASCADE"), nullable=False)
    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id", ondelete="CASCADE"), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(10), nullable=False)
    source: Mapped[str] = mapped_column(String(10), nullable=False)
    marked_at: Mapped[datetime] = _ts(default=True)
    updated_at: Mapped[datetime] = _ts(default=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)

    __table_args__ = (
        UniqueConstraint("session_id", "student_id", name="uq_attendance_session_student"),
        CheckConstraint("status IN ('PRESENT','ABSENT')", name="ck_attendance_status"),
    )


class DecisionEvent(Base):
    __tablename__ = "decision_events"
    id: Mapped[uuid.UUID] = _uuid_pk()
    session_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("attendance_sessions.id", ondelete="CASCADE"), nullable=False, index=True)
    transient_track_ref: Mapped[str] = mapped_column(String(40), nullable=False)
    outcome: Mapped[str] = mapped_column(String(30), nullable=False)
    reason_code: Mapped[str] = mapped_column(String(60), nullable=False)
    candidate_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("students.id", ondelete="SET NULL"))
    score: Mapped[float | None] = mapped_column(Float)
    liveness_result: Mapped[str | None] = mapped_column(String(40))
    config_version: Mapped[str | None] = mapped_column(String(40))
    created_at: Mapped[datetime] = _ts(default=True)


class ReviewItem(Base):
    __tablename__ = "review_items"
    id: Mapped[uuid.UUID] = _uuid_pk()
    decision_event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("decision_events.id", ondelete="CASCADE"), nullable=False, unique=True)
    session_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("attendance_sessions.id", ondelete="CASCADE"), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default=ReviewStatus.PENDING.value)
    reason: Mapped[str] = mapped_column(String(60), nullable=False)
    reviewed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    resolution: Mapped[str | None] = mapped_column(String(30))
    resolution_note: Mapped[str | None] = mapped_column(Text)
    resolved_student_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("students.id", ondelete="SET NULL"))
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = _ts(default=True)
    resolved_at: Mapped[datetime | None] = _ts(nullable=True)

    __table_args__ = (Index("ix_review_items_status", "status"),)


class AttendanceCorrection(Base):
    __tablename__ = "attendance_corrections"
    id: Mapped[uuid.UUID] = _uuid_pk()
    attendance_record_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("attendance_records.id", ondelete="CASCADE"), nullable=False, index=True)
    old_status: Mapped[str] = mapped_column(String(10), nullable=False)
    new_status: Mapped[str] = mapped_column(String(10), nullable=False)
    actor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = _ts(default=True)


# ---------------------------------------------------------------- AI configuration & evaluation
class ModelConfig(Base):
    __tablename__ = "model_configs"
    id: Mapped[uuid.UUID] = _uuid_pk()
    version: Mapped[str] = mapped_column(String(40), unique=True, nullable=False)
    detector_model: Mapped[str] = mapped_column(String(120), nullable=False)
    recognizer_model: Mapped[str] = mapped_column(String(120), nullable=False)
    t_reject: Mapped[float] = mapped_column(Float, nullable=False)
    t_accept: Mapped[float] = mapped_column(Float, nullable=False)
    margin: Mapped[float] = mapped_column(Float, nullable=False)
    temporal_frames: Mapped[int] = mapped_column(Integer, nullable=False)
    liveness_policy: Mapped[dict] = mapped_column(JSONB, nullable=False)
    validated: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    validation_run_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("evaluation_runs.id", ondelete="SET NULL"))
    reason: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    published_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    published_at: Mapped[datetime | None] = _ts(nullable=True)
    created_at: Mapped[datetime] = _ts(default=True)

    __table_args__ = (Index("uq_model_configs_active", "is_active", unique=True, postgresql_where=text("is_active")),)


class EvaluationRun(Base):
    __tablename__ = "evaluation_runs"
    id: Mapped[uuid.UUID] = _uuid_pk()
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    kind: Mapped[str] = mapped_column(String(30), nullable=False)  # RECOGNITION | LIVENESS | PERFORMANCE | FAIRNESS | ROBUSTNESS
    dataset_version: Mapped[str] = mapped_column(String(80), nullable=False)
    split: Mapped[str] = mapped_column(String(20), nullable=False)  # validation | test
    config_version: Mapped[str | None] = mapped_column(String(40))
    model_version: Mapped[str | None] = mapped_column(String(120))
    hardware: Mapped[str | None] = mapped_column(String(200))
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="COMPLETED")
    is_synthetic: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    results_json: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    artifact_ref: Mapped[str | None] = mapped_column(String(300))
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = _ts(default=True)


# ---------------------------------------------------------------- privacy & audit
class DeletionRequest(Base):
    __tablename__ = "deletion_requests"
    id: Mapped[uuid.UUID] = _uuid_pk()
    student_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("students.id", ondelete="SET NULL"))
    student_ref: Mapped[str] = mapped_column(String(80), nullable=False)  # non-biometric reference kept after deletion
    scope: Mapped[str] = mapped_column(String(20), nullable=False)  # BIOMETRIC | FULL
    status: Mapped[str] = mapped_column(String(20), nullable=False, default=DeletionStatus.REQUESTED.value)
    reason: Mapped[str | None] = mapped_column(Text)
    requested_at: Mapped[datetime] = _ts(default=True)
    completed_at: Mapped[datetime | None] = _ts(nullable=True)
    actor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    outcome: Mapped[dict | None] = mapped_column(JSONB)


class AuditLog(Base):
    __tablename__ = "audit_logs"
    id: Mapped[uuid.UUID] = _uuid_pk()
    actor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    action: Mapped[str] = mapped_column(String(60), nullable=False)
    resource_type: Mapped[str] = mapped_column(String(40), nullable=False)
    resource_ref: Mapped[str | None] = mapped_column(String(80))
    safe_metadata: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    created_at: Mapped[datetime] = _ts(default=True)

    __table_args__ = (Index("ix_audit_logs_created_at", "created_at"), Index("ix_audit_logs_action", "action"))


class AppSetting(Base):
    """Key/value system settings (camera defaults, retention days, test mode…)."""
    __tablename__ = "app_settings"
    key: Mapped[str] = mapped_column(String(60), primary_key=True)
    value: Mapped[dict] = mapped_column(JSONB, nullable=False)
    updated_at: Mapped[datetime] = _ts(default=True)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
