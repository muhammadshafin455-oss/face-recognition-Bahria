from __future__ import annotations

import uuid
from collections import defaultdict

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import CurrentUser, ensure_course_access, require, teacher_course_ids
from app.core.db import get_db
from app.core.errors import ApiError, conflict, not_found
from app.models import (
    AttendanceRecord,
    AttendanceSession,
    Course,
    CourseEnrollment,
    CourseTeacher,
    Role,
    SessionRoster,
    Student,
    StudentStatus,
    User,
    utcnow,
)
from app.schemas import CourseDetailOut, CourseIn, CourseOut, CoursePatchIn, RosterStudent, SessionBrief, TeacherRef
from app.services.audit import audit
from app.services.students import biometric_states, consent_states

router = APIRouter(tags=["courses"])


def _course_outs(db: Session, courses: list[Course]) -> list[CourseOut]:
    ids = [c.id for c in courses]
    if not ids:
        return []
    teachers: dict[uuid.UUID, list[TeacherRef]] = defaultdict(list)
    for cid, u in db.execute(select(CourseTeacher.course_id, User).join(User, User.id == CourseTeacher.user_id)
                             .where(CourseTeacher.course_id.in_(ids)).order_by(User.full_name)):
        teachers[cid].append(TeacherRef.model_validate(u))
    roster = dict(db.execute(select(CourseEnrollment.course_id, func.count()).join(Student, Student.id == CourseEnrollment.student_id)
                             .where(CourseEnrollment.course_id.in_(ids), CourseEnrollment.removed_at.is_(None),
                                    Student.status != StudentStatus.DELETED.value)
                             .group_by(CourseEnrollment.course_id)).all())
    active = dict(db.execute(select(AttendanceSession.course_id, AttendanceSession.id)
                             .where(AttendanceSession.course_id.in_(ids), AttendanceSession.status == "ACTIVE")).all())
    last = dict(db.execute(select(AttendanceSession.course_id, func.max(AttendanceSession.started_at))
                           .where(AttendanceSession.course_id.in_(ids)).group_by(AttendanceSession.course_id)).all())
    return [CourseOut(id=c.id, code=c.code, name=c.name, archived_at=c.archived_at, teachers=teachers.get(c.id, []),
                      roster_count=roster.get(c.id, 0), active_session_id=active.get(c.id), last_session_at=last.get(c.id))
            for c in courses]


def _detail(db: Session, c: Course) -> CourseDetailOut:
    base = _course_outs(db, [c])[0]
    rows = db.execute(select(Student, CourseEnrollment.joined_at).join(CourseEnrollment, CourseEnrollment.student_id == Student.id)
                      .where(CourseEnrollment.course_id == c.id, CourseEnrollment.removed_at.is_(None),
                             Student.status != StudentStatus.DELETED.value).order_by(Student.name)).all()
    ids = [s.id for s, _ in rows]
    cons, bio = consent_states(db, ids), biometric_states(db, ids)
    roster = [RosterStudent(id=s.id, name=s.name, roll_number=s.roll_number, status=s.status, consent=cons[s.id],
                            biometric_status=bio[s.id], joined_at=j) for s, j in rows]
    sess = list(db.scalars(select(AttendanceSession).where(AttendanceSession.course_id == c.id)
                           .order_by(AttendanceSession.started_at.desc()).limit(50)))
    sids = [s.id for s in sess]
    present = dict(db.execute(select(AttendanceRecord.session_id, func.count()).where(
        AttendanceRecord.session_id.in_(sids), AttendanceRecord.status == "PRESENT").group_by(AttendanceRecord.session_id)).all()) if sids else {}
    rsize = dict(db.execute(select(SessionRoster.session_id, func.count()).where(SessionRoster.session_id.in_(sids))
                            .group_by(SessionRoster.session_id)).all()) if sids else {}
    briefs = [SessionBrief(id=s.id, status=s.status, started_at=s.started_at, closed_at=s.closed_at,
                           present=present.get(s.id, 0), roster=rsize.get(s.id, 0)) for s in sess]
    return CourseDetailOut(**base.model_dump(), roster=roster, sessions=briefs)


@router.get("/courses", response_model=list[CourseOut])
def list_courses(include_archived: bool = Query(False, alias="includeArchived"),
                 cu: CurrentUser = Depends(require("courses:read")), db: Session = Depends(get_db)):
    stmt = select(Course).order_by(Course.code)
    if not include_archived:
        stmt = stmt.where(Course.archived_at.is_(None))
    allowed = teacher_course_ids(db, cu)
    if allowed is not None:
        stmt = stmt.where(Course.id.in_(allowed or [uuid.uuid4()]))
    return _course_outs(db, list(db.scalars(stmt)))


@router.post("/courses", response_model=CourseOut, status_code=201)
def create_course(body: CourseIn, cu: CurrentUser = Depends(require("courses:write")), db: Session = Depends(get_db)):
    if db.scalars(select(Course).where(func.upper(Course.code) == body.code)).first():
        raise ApiError(409, "CONFLICT", "Course code already exists", {"code": "This course code is already in use"})
    c = Course(code=body.code, name=body.name)
    db.add(c)
    db.flush()
    for tid in set(body.teacher_ids):
        u = db.get(User, tid)
        if not u or u.role != Role.TEACHER.value:
            raise ApiError(422, "VALIDATION_ERROR", "Invalid input", {"teacherIds": "Unknown teacher"})
        db.add(CourseTeacher(course_id=c.id, user_id=tid))
    audit(db, cu.id, "course.created", "course", c.id, code=c.code)
    db.commit()
    return _course_outs(db, [c])[0]


@router.get("/courses/{course_id}", response_model=CourseDetailOut)
def get_course(course_id: uuid.UUID, cu: CurrentUser = Depends(require("courses:read")), db: Session = Depends(get_db)):
    return _detail(db, ensure_course_access(db, cu, course_id))


@router.patch("/courses/{course_id}", response_model=CourseOut)
def patch_course(course_id: uuid.UUID, body: CoursePatchIn, cu: CurrentUser = Depends(require("courses:write")), db: Session = Depends(get_db)):
    c = db.scalars(select(Course).where(Course.id == course_id).with_for_update()).first()
    if not c:
        raise not_found("Course")
    if body.name is not None:
        c.name = body.name
    if body.archived is True and c.archived_at is None:
        active = db.scalars(select(AttendanceSession).where(AttendanceSession.course_id == c.id, AttendanceSession.status == "ACTIVE")).first()
        if active:
            raise conflict("End the active attendance session before archiving this course", code="ACTIVE_SESSION")
        c.archived_at = utcnow()
    elif body.archived is False:
        c.archived_at = None
    audit(db, cu.id, "course.updated", "course", c.id, fields=sorted(body.model_fields_set))
    db.commit()
    return _course_outs(db, [c])[0]


@router.post("/courses/{course_id}/students/{student_id}", response_model=CourseDetailOut)
def add_student(course_id: uuid.UUID, student_id: uuid.UUID, cu: CurrentUser = Depends(require("courses:write")), db: Session = Depends(get_db)):
    c = db.get(Course, course_id)
    s = db.get(Student, student_id)
    if not c or not s or s.status == StudentStatus.DELETED.value:
        raise not_found("Course or student")
    if c.archived_at:
        raise conflict("Course is archived")
    exists_ = db.scalars(select(CourseEnrollment).where(CourseEnrollment.course_id == c.id, CourseEnrollment.student_id == s.id,
                                                       CourseEnrollment.removed_at.is_(None))).first()
    if not exists_:
        db.add(CourseEnrollment(course_id=c.id, student_id=s.id))
        audit(db, cu.id, "course.student_added", "course", c.id, student=str(s.id))
        db.commit()
    return _detail(db, c)


@router.delete("/courses/{course_id}/students/{student_id}", response_model=CourseDetailOut)
def remove_student(course_id: uuid.UUID, student_id: uuid.UUID, cu: CurrentUser = Depends(require("courses:write")), db: Session = Depends(get_db)):
    c = db.get(Course, course_id)
    if not c:
        raise not_found("Course")
    e = db.scalars(select(CourseEnrollment).where(CourseEnrollment.course_id == c.id, CourseEnrollment.student_id == student_id,
                                                 CourseEnrollment.removed_at.is_(None))).first()
    if e:
        e.removed_at = utcnow()   # historical records and past roster snapshots are preserved
        audit(db, cu.id, "course.student_removed", "course", c.id, student=str(student_id))
        db.commit()
    return _detail(db, c)


@router.post("/courses/{course_id}/teachers/{teacher_id}", response_model=CourseDetailOut)
def add_teacher(course_id: uuid.UUID, teacher_id: uuid.UUID, cu: CurrentUser = Depends(require("courses:write")), db: Session = Depends(get_db)):
    c = db.get(Course, course_id)
    u = db.get(User, teacher_id)
    if not c or not u or u.role != Role.TEACHER.value:
        raise not_found("Course or teacher")
    if not db.get(CourseTeacher, (c.id, u.id)):
        db.add(CourseTeacher(course_id=c.id, user_id=u.id))
        audit(db, cu.id, "course.teacher_assigned", "course", c.id, teacher=str(u.id))
        db.commit()
    return _detail(db, c)


@router.delete("/courses/{course_id}/teachers/{teacher_id}", response_model=CourseDetailOut)
def remove_teacher(course_id: uuid.UUID, teacher_id: uuid.UUID, cu: CurrentUser = Depends(require("courses:write")), db: Session = Depends(get_db)):
    c = db.get(Course, course_id)
    if not c:
        raise not_found("Course")
    ct = db.get(CourseTeacher, (course_id, teacher_id))
    if ct:
        db.delete(ct)
        audit(db, cu.id, "course.teacher_unassigned", "course", c.id, teacher=str(teacher_id))
        db.commit()
    return _detail(db, c)
