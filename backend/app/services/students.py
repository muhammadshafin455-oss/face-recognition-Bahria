"""Batch builders for student DTOs (avoid N+1 queries)."""
from __future__ import annotations

import uuid
from collections import defaultdict

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import (
    AttendanceRecord,
    AttendanceSession,
    Consent,
    Course,
    CourseEnrollment,
    FaceTemplate,
    Student,
    utcnow,
)
from app.schemas import CourseRef, StudentOut


def consent_states(db: Session, ids: list[uuid.UUID]) -> dict[uuid.UUID, str]:
    out: dict[uuid.UUID, str] = {i: "NONE" for i in ids}
    if not ids:
        return out
    for sid, withdrawn in db.execute(select(Consent.student_id, Consent.withdrawn_at).where(Consent.student_id.in_(ids))):
        if withdrawn is None:
            out[sid] = "ACTIVE"
        elif out[sid] != "ACTIVE":
            out[sid] = "WITHDRAWN"
    return out


def biometric_states(db: Session, ids: list[uuid.UUID]) -> dict[uuid.UUID, str]:
    out: dict[uuid.UUID, str] = {i: "NOT_ENROLLED" for i in ids}
    if not ids:
        return out
    now = utcnow()
    for sid, exp in db.execute(
        select(FaceTemplate.student_id, FaceTemplate.expires_at).where(FaceTemplate.student_id.in_(ids), FaceTemplate.active)
    ):
        out[sid] = "ENROLLED" if exp > now else "EXPIRED"
    return out


def build_student_outs(db: Session, students: list[Student]) -> list[StudentOut]:
    ids = [s.id for s in students]
    if not ids:
        return []
    courses: dict[uuid.UUID, list[CourseRef]] = defaultdict(list)
    for sid, c in db.execute(
        select(CourseEnrollment.student_id, Course)
        .join(Course, Course.id == CourseEnrollment.course_id)
        .where(CourseEnrollment.student_id.in_(ids), CourseEnrollment.removed_at.is_(None))
        .order_by(Course.code)
    ):
        courses[sid].append(CourseRef.model_validate(c))
    last: dict[uuid.UUID, object] = dict(
        db.execute(
            select(AttendanceRecord.student_id, func.max(AttendanceRecord.marked_at))
            .where(AttendanceRecord.student_id.in_(ids), AttendanceRecord.status == "PRESENT")
            .group_by(AttendanceRecord.student_id)
        ).all()
    )
    cons = consent_states(db, ids)
    bio = biometric_states(db, ids)
    return [
        StudentOut(
            id=s.id, name=s.name, roll_number=s.roll_number, email=s.email, status=s.status,
            courses=courses.get(s.id, []), consent=cons[s.id], biometric_status=bio[s.id],  # type: ignore[arg-type]
            last_attendance_at=last.get(s.id), created_at=s.created_at,  # type: ignore[arg-type]
        )
        for s in students
    ]


def session_roster_ids(db: Session, session: AttendanceSession) -> list[uuid.UUID]:
    from app.models import SessionRoster

    return list(db.scalars(select(SessionRoster.student_id).where(SessionRoster.session_id == session.id)))
