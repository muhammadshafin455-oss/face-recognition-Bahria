"""Dashboard and attendance reports.

Attendance rate = present / eligible finalised opportunities. An *opportunity* is one
(roster student, session) pair from the frozen roster snapshot. Open sessions are
excluded by default because their unmarked entries are not final.
"""
from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from sqlalchemy import and_, exists, func, select
from sqlalchemy.orm import Session

from app.api.deps import CurrentUser, require, teacher_course_ids
from app.core.config import get_settings
from app.core.db import get_db
from app.models import (
    AttendanceCorrection,
    AttendanceRecord,
    AttendanceSession,
    Consent,
    Course,
    FaceTemplate,
    ReviewItem,
    SessionRoster,
    Student,
    StudentStatus,
    utcnow,
)
from app.schemas import (
    CourseComparison,
    DashboardOut,
    KpiOut,
    ReportOut,
    ReportSummary,
    StudentReportRow,
    TrendPoint,
)
from app.services.audit import audit
from app.services.csv_export import csv_response
from app.services.sessions import build_session_outs

router = APIRouter(tags=["reports"])


def _tz() -> ZoneInfo:
    return ZoneInfo(get_settings().timezone)


def _local_day_bounds(d: date) -> tuple[datetime, datetime]:
    start = datetime.combine(d, time.min, tzinfo=_tz())
    return start, start + timedelta(days=1)


def _rate(p: int, e: int) -> float | None:
    return round(p / e, 4) if e else None


def _opportunities(db: Session, cu: CurrentUser, course_id: uuid.UUID | None, student_id: uuid.UUID | None,
                   d_from: datetime | None, d_to: datetime | None, include_open: bool):
    """Rows: (session_id, course_id, started_at, session_status, student_id, record_status|None)."""
    stmt = (
        select(AttendanceSession.id, AttendanceSession.course_id, AttendanceSession.started_at, AttendanceSession.status,
               SessionRoster.student_id, AttendanceRecord.status)
        .join(SessionRoster, SessionRoster.session_id == AttendanceSession.id)
        .outerjoin(AttendanceRecord, and_(AttendanceRecord.session_id == AttendanceSession.id,
                                          AttendanceRecord.student_id == SessionRoster.student_id))
    )
    allowed = teacher_course_ids(db, cu)
    if allowed is not None:
        stmt = stmt.where(AttendanceSession.course_id.in_(allowed or [uuid.uuid4()]))
    if course_id:
        stmt = stmt.where(AttendanceSession.course_id == course_id)
    if student_id:
        stmt = stmt.where(SessionRoster.student_id == student_id)
    if d_from:
        stmt = stmt.where(AttendanceSession.started_at >= d_from)
    if d_to:
        stmt = stmt.where(AttendanceSession.started_at < d_to)
    if not include_open:
        stmt = stmt.where(AttendanceSession.status == "CLOSED")
    return db.execute(stmt).all()


def _parse_range(d_from: date | None, d_to: date | None) -> tuple[datetime | None, datetime | None]:
    f = _local_day_bounds(d_from)[0] if d_from else None
    t = _local_day_bounds(d_to)[1] if d_to else None
    return f, t


def _trend(rows) -> list[TrendPoint]:
    tz = _tz()
    by_day: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for _, _, started, _, _, rec in rows:
        k = started.astimezone(tz).date().isoformat()
        by_day[k][1] += 1
        if rec == "PRESENT":
            by_day[k][0] += 1
    return [TrendPoint(date=k, present=v[0], eligible=v[1], rate=_rate(v[0], v[1])) for k, v in sorted(by_day.items())]


@router.get("/reports/attendance", response_model=ReportOut)
def attendance_report(
    course_id: uuid.UUID | None = Query(None, alias="courseId"),
    student_id: uuid.UUID | None = Query(None, alias="studentId"),
    d_from: date | None = Query(None, alias="from"),
    d_to: date | None = Query(None, alias="to"),
    include_open: bool = Query(False, alias="includeOpen"),
    cu: CurrentUser = Depends(require("reports:read")),
    db: Session = Depends(get_db),
):
    f, t = _parse_range(d_from, d_to)
    rows = _opportunities(db, cu, course_id, student_id, f, t, include_open)
    present = sum(1 for r in rows if r[5] == "PRESENT")
    absent = sum(1 for r in rows if r[5] == "ABSENT")
    sessions = {r[0] for r in rows}
    sess_ids = list(sessions)
    pending = db.scalar(select(func.count()).select_from(ReviewItem).where(
        ReviewItem.session_id.in_(sess_ids), ReviewItem.status == "PENDING")) if sess_ids else 0
    summary = ReportSummary(sessions=len(sessions), opportunities=len(rows), present=present, absent=absent,
                            pending=pending or 0, attendance_rate=_rate(present, len(rows)), denominator=len(rows))

    courses = {c.id: c for c in db.scalars(select(Course).where(Course.id.in_({r[1] for r in rows})))} if rows else {}
    cagg: dict[uuid.UUID, dict] = defaultdict(lambda: {"s": set(), "p": 0, "e": 0})
    sagg: dict[uuid.UUID, list[int]] = defaultdict(lambda: [0, 0, 0])
    for sid, cid, _, _, stu, rec in rows:
        cagg[cid]["s"].add(sid)
        cagg[cid]["e"] += 1
        sagg[stu][2] += 1
        if rec == "PRESENT":
            cagg[cid]["p"] += 1
            sagg[stu][0] += 1
        elif rec == "ABSENT":
            sagg[stu][1] += 1
    comp = [CourseComparison(course_code=courses[c].code, course_name=courses[c].name, sessions=len(v["s"]),
                             present=v["p"], eligible=v["e"], rate=_rate(v["p"], v["e"])) for c, v in cagg.items()]
    comp.sort(key=lambda x: x.course_code)
    students = {s.id: s for s in db.scalars(select(Student).where(Student.id.in_(list(sagg.keys()))))} if sagg else {}
    srows = [StudentReportRow(student_id=k, name=students[k].name, roll_number=students[k].roll_number,
                              present=v[0], absent=v[1], eligible=v[2], rate=_rate(v[0], v[2]))
             for k, v in sagg.items() if k in students]
    srows.sort(key=lambda r: r.name)
    return ReportOut(summary=summary, trend=_trend(rows), courses=comp, students=srows, include_open=include_open)


@router.get("/reports/attendance.csv")
def attendance_csv(
    course_id: uuid.UUID | None = Query(None, alias="courseId"),
    student_id: uuid.UUID | None = Query(None, alias="studentId"),
    d_from: date | None = Query(None, alias="from"),
    d_to: date | None = Query(None, alias="to"),
    include_open: bool = Query(False, alias="includeOpen"),
    cu: CurrentUser = Depends(require("reports:read")),
    db: Session = Depends(get_db),
) -> Response:
    f, t = _parse_range(d_from, d_to)
    stmt = (
        select(Course.code, AttendanceSession.started_at, AttendanceSession.status, Student.roll_number, Student.name,
               AttendanceRecord.status, AttendanceRecord.source, AttendanceRecord.marked_at, AttendanceRecord.id)
        .join(Course, Course.id == AttendanceSession.course_id)
        .join(SessionRoster, SessionRoster.session_id == AttendanceSession.id)
        .join(Student, Student.id == SessionRoster.student_id)
        .outerjoin(AttendanceRecord, and_(AttendanceRecord.session_id == AttendanceSession.id,
                                          AttendanceRecord.student_id == SessionRoster.student_id))
    )
    allowed = teacher_course_ids(db, cu)
    if allowed is not None:
        stmt = stmt.where(AttendanceSession.course_id.in_(allowed or [uuid.uuid4()]))
    if course_id:
        stmt = stmt.where(AttendanceSession.course_id == course_id)
    if student_id:
        stmt = stmt.where(SessionRoster.student_id == student_id)
    if f:
        stmt = stmt.where(AttendanceSession.started_at >= f)
    if t:
        stmt = stmt.where(AttendanceSession.started_at < t)
    if not include_open:
        stmt = stmt.where(AttendanceSession.status == "CLOSED")
    rows = db.execute(stmt.order_by(AttendanceSession.started_at, Student.roll_number)).all()
    rec_ids = [r[8] for r in rows if r[8]]
    corr: dict[uuid.UUID, tuple[int, str]] = {}
    if rec_ids:
        for rid, n, last in db.execute(select(AttendanceCorrection.attendance_record_id, func.count(), func.max(AttendanceCorrection.reason))
                                       .where(AttendanceCorrection.attendance_record_id.in_(rec_ids))
                                       .group_by(AttendanceCorrection.attendance_record_id)):
            corr[rid] = (n, last)
    tz = _tz()
    out = []
    for code, started, sstatus, roll, name, status, source, marked, rid in rows:
        c = corr.get(rid) if rid else None
        local = started.astimezone(tz)
        out.append([code, local.date().isoformat(), local.strftime("%H:%M"), roll, name, status or "UNMARKED", source or "",
                    marked.astimezone(tz).isoformat() if marked else "", sstatus, c[0] if c else 0, c[1] if c else ""])
    audit(db, cu.id, "export.report_csv", "report", None, rows=len(out), course=str(course_id) if course_id else None)
    db.commit()
    headers = ["course_code", "session_date", "session_time", "roll_number", "name", "status", "source", "marked_at",
               "session_status", "corrections", "correction_reason"]
    return csv_response(f"attendance-report-{utcnow():%Y%m%d}.csv", headers, out)


@router.get("/dashboard", response_model=DashboardOut)
def dashboard(
    course_id: uuid.UUID | None = Query(None, alias="courseId"),
    day: date | None = Query(None, alias="date"),
    cu: CurrentUser = Depends(require("reports:read")),
    db: Session = Depends(get_db),
):
    from app.api.routes.reviews import _to_out, list_reviews_query

    tz = _tz()
    d = day or datetime.now(tz).date()
    start, end = _local_day_bounds(d)
    allowed = teacher_course_ids(db, cu)
    scope = None
    if allowed is not None:
        scope = allowed & {course_id} if course_id else allowed
    elif course_id:
        scope = {course_id}
    scope_list = list(scope) if scope is not None else None

    def scoped(stmt, col):
        return stmt.where(col.in_(scope_list or [uuid.uuid4()])) if scope_list is not None else stmt

    # Enrolled students = distinct active students with a valid template and active consent (in scope).
    from app.models import CourseEnrollment

    enrolled_stmt = select(func.count(func.distinct(Student.id))).select_from(Student).where(
        Student.status == StudentStatus.ENROLLED.value,
        exists().where(FaceTemplate.student_id == Student.id, FaceTemplate.active, FaceTemplate.expires_at > utcnow()),
        exists().where(Consent.student_id == Student.id, Consent.withdrawn_at.is_(None)),
    )
    if scope_list is not None:
        enrolled_stmt = enrolled_stmt.where(exists().where(CourseEnrollment.student_id == Student.id,
                                                           CourseEnrollment.removed_at.is_(None),
                                                           CourseEnrollment.course_id.in_(scope_list or [uuid.uuid4()])))
    enrolled = db.scalar(enrolled_stmt) or 0

    today_sessions = list(db.scalars(scoped(select(AttendanceSession).where(
        AttendanceSession.started_at >= start, AttendanceSession.started_at < end), AttendanceSession.course_id)
        .order_by(AttendanceSession.started_at.desc())))
    present_today = db.scalar(select(func.count()).select_from(AttendanceRecord).where(
        AttendanceRecord.session_id.in_([s.id for s in today_sessions] or [uuid.uuid4()]), AttendanceRecord.status == "PRESENT")) or 0
    pending_stmt = select(func.count()).select_from(ReviewItem).join(AttendanceSession, AttendanceSession.id == ReviewItem.session_id).where(ReviewItem.status == "PENDING")
    pending = db.scalar(scoped(pending_stmt, AttendanceSession.course_id)) or 0

    rows = _opportunities(db, cu, course_id, None, start - timedelta(days=13), end, include_open=False)
    rq = list_reviews_query(db, cu, status="PENDING")
    if course_id:
        rq = rq.where(AttendanceSession.course_id == course_id)
    recent = [_to_out(r) for r in db.execute(rq.order_by(ReviewItem.created_at.desc()).limit(6)).all()]
    return DashboardOut(
        kpis=KpiOut(enrolled_students=enrolled, sessions_today=len(today_sessions), present_today=present_today, pending_reviews=pending),
        trend=_trend(rows), today_sessions=build_session_outs(db, today_sessions), recent_reviews=recent,
    )
