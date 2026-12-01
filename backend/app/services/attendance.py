"""Attendance persistence: atomic marking, counts, finalisation."""
from __future__ import annotations

import uuid

from sqlalchemy import and_, exists, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.models import (
    AttendanceRecord,
    AttendanceSession,
    Consent,
    FaceTemplate,
    ReviewItem,
    SessionRoster,
    utcnow,
)
from app.schemas import SessionCounts


def insert_present_atomic(db: Session, session_id: uuid.UUID, student_id: uuid.UUID, source: str) -> AttendanceRecord | None:
    """INSERT ... ON CONFLICT DO NOTHING on UNIQUE(session_id, student_id).

    Returns the new record, or None if one already existed (original timestamp preserved).
    """
    now = utcnow()
    stmt = (
        pg_insert(AttendanceRecord)
        .values(id=uuid.uuid4(), session_id=session_id, student_id=student_id, status="PRESENT",
                source=source, marked_at=now, updated_at=now, version=1)
        .on_conflict_do_nothing(constraint="uq_attendance_session_student")
        .returning(AttendanceRecord.id)
    )
    new_id = db.execute(stmt).scalar()
    return db.get(AttendanceRecord, new_id) if new_id else None


def eligible_for_auto_mark(db: Session, session_id: uuid.UUID, student_id: uuid.UUID) -> str | None:
    """Re-check roster, consent and template inside the marking transaction. Returns a reason if NOT eligible."""
    in_roster = db.scalar(select(exists().where(SessionRoster.session_id == session_id, SessionRoster.student_id == student_id)))
    if not in_roster:
        return "NOT_IN_ROSTER"
    consent = db.scalar(select(exists().where(Consent.student_id == student_id, Consent.withdrawn_at.is_(None),
                                              Consent.retention_until > utcnow())))
    if not consent:
        return "CONSENT_INACTIVE"
    tpl = db.scalar(select(exists().where(FaceTemplate.student_id == student_id, FaceTemplate.active,
                                          FaceTemplate.expires_at > utcnow())))
    if not tpl:
        return "TEMPLATE_INACTIVE"
    return None


def session_counts(db: Session, session_id: uuid.UUID) -> SessionCounts:
    roster = db.scalar(select(func.count()).select_from(SessionRoster).where(SessionRoster.session_id == session_id)) or 0
    rows = dict(db.execute(
        select(AttendanceRecord.status, func.count())
        .join(SessionRoster, and_(SessionRoster.session_id == AttendanceRecord.session_id,
                                  SessionRoster.student_id == AttendanceRecord.student_id))
        .where(AttendanceRecord.session_id == session_id)
        .group_by(AttendanceRecord.status)
    ).all())
    present, absent = rows.get("PRESENT", 0), rows.get("ABSENT", 0)
    pending = db.scalar(select(func.count()).select_from(ReviewItem)
                        .where(ReviewItem.session_id == session_id, ReviewItem.status == "PENDING")) or 0
    return SessionCounts(roster=roster, present=present, absent=absent,
                         unmarked=max(roster - present - absent, 0), pending_reviews=pending)


def finalize_absent(db: Session, session: AttendanceSession) -> int:
    """On close: every roster student without a record becomes ABSENT (source SYSTEM)."""
    now = utcnow()
    missing = list(db.scalars(
        select(SessionRoster.student_id).where(
            SessionRoster.session_id == session.id,
            ~exists().where(AttendanceRecord.session_id == session.id, AttendanceRecord.student_id == SessionRoster.student_id),
        )
    ))
    if not missing:
        return 0
    stmt = pg_insert(AttendanceRecord).values([
        dict(id=uuid.uuid4(), session_id=session.id, student_id=sid, status="ABSENT", source="SYSTEM",
             marked_at=now, updated_at=now, version=1)
        for sid in missing
    ]).on_conflict_do_nothing(constraint="uq_attendance_session_student")
    return db.execute(stmt).rowcount or 0
