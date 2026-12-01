from __future__ import annotations

import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import Response
from sqlalchemy import exists, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ai_engine.decision import LIVE_MODES
from ai_engine.runtime import engine
from app.api.deps import CurrentUser, ensure_course_access, ensure_session_access, require, teacher_course_ids
from app.core.config import get_settings
from app.core.db import get_db
from app.core.errors import ApiError, conflict, not_found
from app.models import (
    AttendanceCorrection,
    AttendanceRecord,
    AttendanceSession,
    Consent,
    Course,
    CourseEnrollment,
    DecisionEvent,
    ReviewItem,
    SessionRoster,
    Student,
    StudentStatus,
    utcnow,
)
from app.schemas import (
    CloseSessionOut,
    DecisionOut,
    FrameResultOut,
    ManualMarkIn,
    Page,
    SessionAttendanceRow,
    SessionDetailOut,
    SessionOut,
    SessionStartIn,
)
from app.services.attendance import finalize_absent
from app.services.audit import audit
from app.services.csv_export import csv_response
from app.services.live import live_registry, load_active_config, process_frame
from app.services.sessions import build_session_outs

router = APIRouter(tags=["sessions"])


def _attendance_rows(db: Session, sess: AttendanceSession) -> list[SessionAttendanceRow]:
    rows = db.execute(
        select(Student, AttendanceRecord)
        .join(SessionRoster, SessionRoster.student_id == Student.id)
        .outerjoin(AttendanceRecord, (AttendanceRecord.session_id == sess.id) & (AttendanceRecord.student_id == Student.id))
        .where(SessionRoster.session_id == sess.id)
        .order_by(Student.name)
    ).all()
    rec_ids = [r.id for _, r in rows if r]
    corrected = set(db.scalars(select(AttendanceCorrection.attendance_record_id).where(
        AttendanceCorrection.attendance_record_id.in_(rec_ids)))) if rec_ids else set()
    pending_students = set(db.scalars(
        select(DecisionEvent.candidate_id).join(ReviewItem, ReviewItem.decision_event_id == DecisionEvent.id)
        .where(ReviewItem.session_id == sess.id, ReviewItem.status == "PENDING", DecisionEvent.candidate_id.is_not(None))))
    return [
        SessionAttendanceRow(
            student_id=s.id, name=s.name, roll_number=s.roll_number,
            status=r.status if r else "UNMARKED", source=r.source if r else None, marked_at=r.marked_at if r else None,
            version=r.version if r else None, corrected=bool(r and r.id in corrected), pending_review=s.id in pending_students,
        )
        for s, r in rows
    ]


def _detail(db: Session, sess: AttendanceSession) -> SessionDetailOut:
    base = build_session_outs(db, [sess])[0]
    return SessionDetailOut(**base.model_dump(), attendance=_attendance_rows(db, sess))


@router.get("/sessions", response_model=Page[SessionOut])
def list_sessions(
    course_id: uuid.UUID | None = Query(None, alias="courseId"),
    status: str | None = None,
    teacher_id: uuid.UUID | None = Query(None, alias="teacherId"),
    date_from: datetime | None = Query(None, alias="from"),
    date_to: datetime | None = Query(None, alias="to"),
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=200, alias="pageSize"),
    cu: CurrentUser = Depends(require("sessions:run")),
    db: Session = Depends(get_db),
):
    stmt = select(AttendanceSession)
    allowed = teacher_course_ids(db, cu)
    if allowed is not None:
        stmt = stmt.where(AttendanceSession.course_id.in_(allowed or [uuid.uuid4()]))
    if course_id:
        stmt = stmt.where(AttendanceSession.course_id == course_id)
    if status:
        stmt = stmt.where(AttendanceSession.status == status)
    if teacher_id:
        stmt = stmt.where(AttendanceSession.teacher_id == teacher_id)
    if date_from:
        stmt = stmt.where(AttendanceSession.started_at >= date_from)
    if date_to:
        stmt = stmt.where(AttendanceSession.started_at <= date_to)
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = list(db.scalars(stmt.order_by(AttendanceSession.started_at.desc()).offset((page - 1) * page_size).limit(page_size)))
    return Page[SessionOut](items=build_session_outs(db, rows), total=total, page=page, page_size=page_size)


@router.post("/sessions", response_model=SessionOut, status_code=201)
def start_session(body: SessionStartIn, cu: CurrentUser = Depends(require("sessions:run")), db: Session = Depends(get_db)):
    course = ensure_course_access(db, cu, body.course_id)
    if course.archived_at:
        raise conflict("Course is archived")
    if body.liveness_mode not in LIVE_MODES:
        raise ApiError(422, "VALIDATION_ERROR", "Invalid input",
                       {"livenessMode": "NONE is evaluation-only; live attendance requires a liveness check"})
    cfg = load_active_config(db)
    roster_ids = list(db.scalars(
        select(Student.id).join(CourseEnrollment, CourseEnrollment.student_id == Student.id)
        .where(CourseEnrollment.course_id == course.id, CourseEnrollment.removed_at.is_(None),
               Student.status != StudentStatus.DELETED.value)))
    if not roster_ids:
        raise conflict("This course has no students on its roster", code="EMPTY_ROSTER")
    sess = AttendanceSession(course_id=course.id, teacher_id=cu.id, status="ACTIVE", liveness_mode=body.liveness_mode,
                             config_version=cfg.version)
    db.add(sess)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise conflict("An attendance session is already active for this course", code="SESSION_ALREADY_ACTIVE")
    db.add_all([SessionRoster(session_id=sess.id, student_id=sid) for sid in roster_ids])  # frozen snapshot
    consented = db.scalar(select(func.count()).select_from(Consent).where(Consent.student_id.in_(roster_ids), Consent.withdrawn_at.is_(None))) or 0
    audit(db, cu.id, "session.started", "session", sess.id, course=course.code, roster=len(roster_ids),
          consented=consented, liveness_mode=body.liveness_mode, config_version=cfg.version,
          engine_ready=engine.recognition_ready)
    db.commit()
    return build_session_outs(db, [sess])[0]


@router.get("/sessions/{session_id}", response_model=SessionDetailOut)
def get_session(session_id: uuid.UUID, cu: CurrentUser = Depends(require("sessions:run")), db: Session = Depends(get_db)):
    return _detail(db, ensure_session_access(db, cu, session_id))


def _set_paused(db: Session, cu: CurrentUser, session_id: uuid.UUID, paused: bool) -> SessionOut:
    sess = ensure_session_access(db, cu, session_id, lock=True)
    if sess.status != "ACTIVE":
        raise conflict("Session is closed", code="SESSION_CLOSED")
    sess.paused = paused
    audit(db, cu.id, "session.paused" if paused else "session.resumed", "session", sess.id)
    db.commit()
    live_registry.update_state(sess.id, paused=paused)
    return build_session_outs(db, [sess])[0]


@router.post("/sessions/{session_id}/pause", response_model=SessionOut)
def pause(session_id: uuid.UUID, cu: CurrentUser = Depends(require("sessions:run")), db: Session = Depends(get_db)):
    return _set_paused(db, cu, session_id, True)


@router.post("/sessions/{session_id}/resume", response_model=SessionOut)
def resume(session_id: uuid.UUID, cu: CurrentUser = Depends(require("sessions:run")), db: Session = Depends(get_db)):
    return _set_paused(db, cu, session_id, False)


@router.post("/sessions/{session_id}/close", response_model=CloseSessionOut)
def close_session(session_id: uuid.UUID, cu: CurrentUser = Depends(require("sessions:run")), db: Session = Depends(get_db)):
    sess = ensure_session_access(db, cu, session_id, lock=True)   # FOR UPDATE serialises with in-flight marking
    marked_absent = 0
    if sess.status == "ACTIVE":          # idempotent: closing a closed session is a no-op
        sess.status = "CLOSED"
        sess.paused = False
        sess.closed_at = utcnow()
        marked_absent = finalize_absent(db, sess)
        audit(db, cu.id, "session.closed", "session", sess.id, marked_absent=marked_absent)
        db.commit()
    live_registry.update_state(sess.id, status="CLOSED")
    unresolved = db.scalar(select(func.count()).select_from(ReviewItem).where(ReviewItem.session_id == sess.id, ReviewItem.status == "PENDING")) or 0
    return CloseSessionOut(session=build_session_outs(db, [sess])[0], marked_absent=marked_absent, unresolved_reviews=unresolved)


@router.post("/sessions/{session_id}/frames", response_model=FrameResultOut)
async def frames(
    session_id: uuid.UUID,
    file: UploadFile = File(...),
    sequence: int = Form(..., ge=0),
    captured_at: datetime | None = Form(None, alias="capturedAt"),
    cu: CurrentUser = Depends(require("sessions:run")),
    db: Session = Depends(get_db),
):
    s = get_settings()
    if file.content_type not in ("image/jpeg", "image/png", "application/octet-stream"):
        raise ApiError(415, "UNSUPPORTED_MEDIA", "Frames must be JPEG or PNG")
    data = await file.read(s.max_frame_bytes + 1)
    if len(data) > s.max_frame_bytes:
        raise ApiError(413, "PAYLOAD_TOO_LARGE", "Frame exceeds the size limit")

    rt = live_registry.peek(session_id)
    if rt is None or cu.id not in rt.allowed_users:
        sess = ensure_session_access(db, cu, session_id)
        if sess.status != "ACTIVE":
            raise ApiError(409, "SESSION_CLOSED", "Session is closed; automatic marking is disabled")
        rt = live_registry.get_or_create(db, sess)
        rt.allowed_users.add(cu.id)
    # CPU-bound work runs in a worker thread so the event loop stays responsive.
    from starlette.concurrency import run_in_threadpool

    return await run_in_threadpool(process_frame, db, rt, data, sequence, captured_at)


@router.get("/sessions/{session_id}/decisions", response_model=list[DecisionOut])
def decisions(session_id: uuid.UUID, limit: int = Query(30, ge=1, le=200),
              cu: CurrentUser = Depends(require("sessions:run")), db: Session = Depends(get_db)):
    ensure_session_access(db, cu, session_id)
    rows = db.execute(
        select(DecisionEvent, Student.name).outerjoin(Student, Student.id == DecisionEvent.candidate_id)
        .where(DecisionEvent.session_id == session_id).order_by(DecisionEvent.created_at.desc()).limit(limit)
    ).all()
    return [DecisionOut(id=e.id, track_ref=e.transient_track_ref, outcome=e.outcome, reason_code=e.reason_code,
                        # Names only for verified outcomes; ambiguous candidates are visible in the review queue only.
                        student_name=name if e.outcome in ("VERIFIED", "ALREADY_MARKED") else None,
                        score=e.score if e.outcome in ("VERIFIED", "ALREADY_MARKED") else None,
                        liveness_result=e.liveness_result, created_at=e.created_at) for e, name in rows]


@router.put("/sessions/{session_id}/attendance/{student_id}", response_model=SessionAttendanceRow)
def manual_mark(session_id: uuid.UUID, student_id: uuid.UUID, body: ManualMarkIn,
                cu: CurrentUser = Depends(require("sessions:run")), db: Session = Depends(get_db)):
    sess = ensure_session_access(db, cu, session_id, lock=True)
    in_roster = db.scalar(select(exists().where(SessionRoster.session_id == sess.id, SessionRoster.student_id == student_id)))
    if not in_roster:
        raise not_found("Student in this session's roster")
    rec = db.scalars(select(AttendanceRecord).where(AttendanceRecord.session_id == sess.id, AttendanceRecord.student_id == student_id)
                     .with_for_update()).first()
    if rec is None:
        if body.expected_version not in (None, 0):
            raise conflict("Attendance changed since you loaded it — refresh and try again", code="VERSION_CONFLICT")
        rec = AttendanceRecord(session_id=sess.id, student_id=student_id, status=body.status, source="MANUAL", version=1)
        db.add(rec)
        db.flush()
        db.add(AttendanceCorrection(attendance_record_id=rec.id, old_status="UNMARKED", new_status=body.status, actor_id=cu.id, reason=body.reason))
    else:
        if body.expected_version != rec.version:
            raise conflict("Attendance changed since you loaded it — refresh and try again", code="VERSION_CONFLICT")
        if rec.status != body.status:
            db.add(AttendanceCorrection(attendance_record_id=rec.id, old_status=rec.status, new_status=body.status, actor_id=cu.id, reason=body.reason))
            rec.status = body.status
            rec.source = "MANUAL"
            rec.updated_at = utcnow()
            rec.version += 1
    audit(db, cu.id, "attendance.manual_mark", "session", sess.id, student=str(student_id), status=body.status,
          after_close=sess.status == "CLOSED")
    db.commit()
    live_registry.refresh_counts(sess.id)
    return next(r for r in _attendance_rows(db, sess) if r.student_id == student_id)


@router.get("/sessions/{session_id}/attendance.csv")
def session_csv(session_id: uuid.UUID, cu: CurrentUser = Depends(require("sessions:run")), db: Session = Depends(get_db)) -> Response:
    sess = ensure_session_access(db, cu, session_id)
    course = db.get(Course, sess.course_id)
    assert course is not None
    rows = [[course.code, sess.started_at.isoformat(), r.roll_number, r.name, r.status, r.source or "",
             r.marked_at.isoformat() if r.marked_at else "", "yes" if r.corrected else "no"] for r in _attendance_rows(db, sess)]
    audit(db, cu.id, "export.session_csv", "session", sess.id, rows=len(rows))
    db.commit()
    return csv_response(f"attendance-{course.code}-{sess.started_at:%Y%m%d-%H%M}.csv",
                        ["course_code", "session_started_at", "roll_number", "name", "status", "source", "marked_at", "corrected"], rows)
