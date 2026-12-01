from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query
from sqlalchemy import exists, func, or_, select
from sqlalchemy.orm import Session

from app.api.deps import CurrentUser, require, teacher_course_ids
from app.core.db import get_db
from app.core.errors import ApiError, conflict, not_found
from app.models import (
    AttendanceRecord,
    AttendanceSession,
    Consent,
    Course,
    CourseEnrollment,
    FaceTemplate,
    SessionRoster,
    Student,
    StudentStatus,
    utcnow,
)
from app.schemas import (
    AttendanceHistoryRow,
    ConsentIn,
    ConsentOut,
    Page,
    ReasonIn,
    StudentDetailOut,
    StudentIn,
    StudentOut,
    StudentPatchIn,
    TemplateInfo,
)
from app.services.audit import audit
from app.services.students import build_student_outs
from ai_engine.runtime import template_cache

router = APIRouter(tags=["students"])


def _scoped_student(db: Session, cu: CurrentUser, student_id: uuid.UUID) -> Student:
    s = db.get(Student, student_id)
    if s is None or s.status == StudentStatus.DELETED.value and not cu.is_admin:
        raise not_found("Student")
    allowed = teacher_course_ids(db, cu)
    if allowed is not None:
        ok = db.scalar(
            select(exists().where(CourseEnrollment.student_id == student_id, CourseEnrollment.course_id.in_(allowed or [uuid.uuid4()])))
        )
        if not ok:
            raise not_found("Student")
    return s


def _sync_courses(db: Session, student: Student, course_ids: list[uuid.UUID]) -> None:
    wanted = set(course_ids)
    if wanted:
        found = set(db.scalars(select(Course.id).where(Course.id.in_(wanted), Course.archived_at.is_(None))))
        if missing := wanted - found:
            raise ApiError(422, "VALIDATION_ERROR", "Invalid input", {"courseIds": f"Unknown or archived course(s): {len(missing)}"})
    active = {e.course_id: e for e in db.scalars(
        select(CourseEnrollment).where(CourseEnrollment.student_id == student.id, CourseEnrollment.removed_at.is_(None)))}
    for cid, enr in active.items():
        if cid not in wanted:
            enr.removed_at = utcnow()  # preserve history; never hard-delete
    for cid in wanted - active.keys():
        db.add(CourseEnrollment(course_id=cid, student_id=student.id))


def _detail(db: Session, s: Student) -> StudentDetailOut:
    base = build_student_outs(db, [s])[0]
    consents = [ConsentOut.model_validate(c) for c in db.scalars(
        select(Consent).where(Consent.student_id == s.id).order_by(Consent.granted_at.desc()))]
    tpl = db.scalars(select(FaceTemplate).where(FaceTemplate.student_id == s.id, FaceTemplate.active)).first()
    hist_rows = db.execute(
        select(AttendanceSession, Course.code, AttendanceRecord)
        .join(SessionRoster, SessionRoster.session_id == AttendanceSession.id)
        .join(Course, Course.id == AttendanceSession.course_id)
        .outerjoin(AttendanceRecord, (AttendanceRecord.session_id == AttendanceSession.id) & (AttendanceRecord.student_id == s.id))
        .where(SessionRoster.student_id == s.id)
        .order_by(AttendanceSession.started_at.desc())
        .limit(100)
    ).all()
    history = [
        AttendanceHistoryRow(
            session_id=sess.id, course_code=code, started_at=sess.started_at,
            status=rec.status if rec else "UNMARKED", source=rec.source if rec else None,
            marked_at=rec.marked_at if rec else None,
        )
        for sess, code, rec in hist_rows
    ]
    return StudentDetailOut(
        **base.model_dump(),
        consents=consents,
        template=TemplateInfo.model_validate(tpl) if tpl else None,
        attendance_history=history,
    )


@router.get("/students", response_model=Page[StudentOut])
def list_students(
    search: str | None = None,
    course_id: uuid.UUID | None = Query(None, alias="courseId"),
    consent: str | None = None,
    biometric: str | None = None,
    include_deleted: bool = Query(False, alias="includeDeleted"),
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=200, alias="pageSize"),
    cu: CurrentUser = Depends(require("students:read")),
    db: Session = Depends(get_db),
):
    stmt = select(Student)
    if not (include_deleted and cu.is_admin):
        stmt = stmt.where(Student.status != StudentStatus.DELETED.value)
    allowed = teacher_course_ids(db, cu)
    course_filter = {course_id} if course_id else None
    if allowed is not None:
        course_filter = (course_filter & allowed) if course_filter else allowed
    if course_filter is not None:
        stmt = stmt.where(exists().where(
            CourseEnrollment.student_id == Student.id,
            CourseEnrollment.course_id.in_(course_filter or [uuid.uuid4()]),
            CourseEnrollment.removed_at.is_(None)))
    if search:
        like = f"%{search.strip()}%"
        stmt = stmt.where(or_(Student.name.ilike(like), Student.roll_number.ilike(like)))
    active_consent = exists().where(Consent.student_id == Student.id, Consent.withdrawn_at.is_(None))
    any_consent = exists().where(Consent.student_id == Student.id)
    if consent == "ACTIVE":
        stmt = stmt.where(active_consent)
    elif consent == "WITHDRAWN":
        stmt = stmt.where(any_consent, ~active_consent)
    elif consent == "NONE":
        stmt = stmt.where(~any_consent)
    has_tpl = exists().where(FaceTemplate.student_id == Student.id, FaceTemplate.active, FaceTemplate.expires_at > utcnow())
    if biometric == "ENROLLED":
        stmt = stmt.where(has_tpl)
    elif biometric == "NOT_ENROLLED":
        stmt = stmt.where(~has_tpl)

    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = list(db.scalars(stmt.order_by(Student.name).offset((page - 1) * page_size).limit(page_size)))
    return Page[StudentOut](items=build_student_outs(db, rows), total=total, page=page, page_size=page_size)


@router.post("/students", response_model=StudentOut, status_code=201)
def create_student(body: StudentIn, cu: CurrentUser = Depends(require("students:write")), db: Session = Depends(get_db)):
    if db.scalars(select(Student).where(func.lower(Student.roll_number) == body.roll_number.lower())).first():
        raise ApiError(409, "CONFLICT", "Roll number already exists", {"rollNumber": "This roll number is already registered"})
    s = Student(name=body.name, roll_number=body.roll_number, email=body.email)
    db.add(s)
    db.flush()
    _sync_courses(db, s, body.course_ids)
    audit(db, cu.id, "student.created", "student", s.id, courses=len(body.course_ids))
    db.commit()
    return build_student_outs(db, [s])[0]


@router.get("/students/{student_id}", response_model=StudentDetailOut)
def get_student(student_id: uuid.UUID, cu: CurrentUser = Depends(require("students:read")), db: Session = Depends(get_db)):
    return _detail(db, _scoped_student(db, cu, student_id))


@router.patch("/students/{student_id}", response_model=StudentOut)
def patch_student(student_id: uuid.UUID, body: StudentPatchIn, cu: CurrentUser = Depends(require("students:write")), db: Session = Depends(get_db)):
    s = _scoped_student(db, cu, student_id)
    if s.status == StudentStatus.DELETED.value:
        raise conflict("Deleted students cannot be edited")
    if body.roll_number and body.roll_number.lower() != s.roll_number.lower():
        if db.scalars(select(Student).where(func.lower(Student.roll_number) == body.roll_number.lower())).first():
            raise ApiError(409, "CONFLICT", "Roll number already exists", {"rollNumber": "This roll number is already registered"})
        s.roll_number = body.roll_number
    if body.name is not None:
        s.name = body.name
    if "email" in body.model_fields_set:
        s.email = body.email
    if body.course_ids is not None:
        _sync_courses(db, s, body.course_ids)
    s.updated_at = utcnow()
    audit(db, cu.id, "student.updated", "student", s.id, fields=sorted(body.model_fields_set))
    db.commit()
    return build_student_outs(db, [s])[0]


@router.post("/students/{student_id}/consents", response_model=StudentDetailOut)
def register_consent(student_id: uuid.UUID, body: ConsentIn, cu: CurrentUser = Depends(require("privacy:manage")), db: Session = Depends(get_db)):
    s = _scoped_student(db, cu, student_id)
    if s.status == StudentStatus.DELETED.value:
        raise conflict("Student record was deleted")
    if body.retention_until <= body.granted_at:
        raise ApiError(422, "VALIDATION_ERROR", "Invalid input", {"retentionUntil": "Retention must end after consent was granted"})
    # Lock existing consents so concurrent registrations cannot both succeed.
    existing = db.scalars(select(Consent).where(Consent.student_id == s.id, Consent.withdrawn_at.is_(None)).with_for_update()).first()
    if existing:
        raise conflict("Student already has an active consent; withdraw it first to record a new one")
    db.add(Consent(student_id=s.id, policy_version=body.policy_version, consent_reference=body.consent_reference,
                   granted_at=body.granted_at, retention_until=body.retention_until, recorded_by=cu.id))
    if s.status == StudentStatus.WITHDRAWN.value:
        s.status = StudentStatus.NOT_ENROLLED.value
    audit(db, cu.id, "consent.registered", "student", s.id, policy_version=body.policy_version)
    db.commit()
    return _detail(db, s)


@router.post("/students/{student_id}/consents/withdraw", response_model=StudentDetailOut)
def withdraw_consent(student_id: uuid.UUID, body: ReasonIn, cu: CurrentUser = Depends(require("privacy:manage")), db: Session = Depends(get_db)):
    s = _scoped_student(db, cu, student_id)
    c = db.scalars(select(Consent).where(Consent.student_id == s.id, Consent.withdrawn_at.is_(None)).with_for_update()).first()
    if not c:
        raise conflict("No active consent to withdraw")
    now = utcnow()
    c.withdrawn_at = now
    # Withdrawal immediately excludes the student from matching: deactivate + destroy the template.
    removed = 0
    for t in db.scalars(select(FaceTemplate).where(FaceTemplate.student_id == s.id)):
        db.delete(t)
        removed += 1
    s.status = StudentStatus.WITHDRAWN.value
    s.updated_at = now
    audit(db, cu.id, "consent.withdrawn", "student", s.id, templates_deleted=removed, reason=body.reason[:200])
    db.commit()
    template_cache.invalidate_student(s.id)
    return _detail(db, s)
