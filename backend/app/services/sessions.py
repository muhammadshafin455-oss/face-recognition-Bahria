from __future__ import annotations

import uuid
from collections import defaultdict

from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.models import AttendanceRecord, AttendanceSession, Course, ReviewItem, SessionRoster, User
from app.schemas import CourseRef, SessionCounts, SessionOut


def build_session_outs(db: Session, sessions: list[AttendanceSession]) -> list[SessionOut]:
    ids = [s.id for s in sessions]
    if not ids:
        return []
    courses = {c.id: c for c in db.scalars(select(Course).where(Course.id.in_({s.course_id for s in sessions})))}
    teachers = dict(db.execute(select(User.id, User.full_name).where(User.id.in_({s.teacher_id for s in sessions}))).all())
    roster = dict(db.execute(select(SessionRoster.session_id, func.count()).where(SessionRoster.session_id.in_(ids))
                             .group_by(SessionRoster.session_id)).all())
    status_counts: dict[uuid.UUID, dict[str, int]] = defaultdict(dict)
    for sid, st, n in db.execute(
        select(AttendanceRecord.session_id, AttendanceRecord.status, func.count())
        .join(SessionRoster, and_(SessionRoster.session_id == AttendanceRecord.session_id,
                                  SessionRoster.student_id == AttendanceRecord.student_id))
        .where(AttendanceRecord.session_id.in_(ids)).group_by(AttendanceRecord.session_id, AttendanceRecord.status)
    ):
        status_counts[sid][st] = n
    pending = dict(db.execute(select(ReviewItem.session_id, func.count()).where(ReviewItem.session_id.in_(ids), ReviewItem.status == "PENDING")
                              .group_by(ReviewItem.session_id)).all())
    out = []
    for s in sessions:
        r = roster.get(s.id, 0)
        p, a = status_counts[s.id].get("PRESENT", 0), status_counts[s.id].get("ABSENT", 0)
        c = courses[s.course_id]
        out.append(SessionOut(
            id=s.id, course=CourseRef(id=c.id, code=c.code, name=c.name), teacher_name=teachers.get(s.teacher_id, "—"),
            status=s.status, paused=s.paused, liveness_mode=s.liveness_mode, started_at=s.started_at, closed_at=s.closed_at,
            config_version=s.config_version,
            counts=SessionCounts(roster=r, present=p, absent=a, unmarked=max(r - p - a, 0), pending_reviews=pending.get(s.id, 0)),
        ))
    return out
