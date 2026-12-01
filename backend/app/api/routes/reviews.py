from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session, aliased

from app.api.deps import CurrentUser, ensure_session_access, require, teacher_course_ids
from app.core.db import get_db
from app.core.errors import ApiError, conflict, not_found
from app.models import (
    AttendanceCorrection,
    AttendanceRecord,
    AttendanceSession,
    Course,
    DecisionEvent,
    ReviewItem,
    SessionRoster,
    Student,
    User,
    utcnow,
)
from app.schemas import Page, ReviewOut, ReviewResolveIn
from app.services.audit import audit
from app.services.live import live_registry

router = APIRouter(tags=["reviews"])


def _base_query():
    cand = aliased(Student)
    return (
        select(ReviewItem, DecisionEvent, Course.code, cand.name, cand.roll_number, User.full_name)
        .join(DecisionEvent, DecisionEvent.id == ReviewItem.decision_event_id)
        .join(AttendanceSession, AttendanceSession.id == ReviewItem.session_id)
        .join(Course, Course.id == AttendanceSession.course_id)
        .outerjoin(cand, cand.id == DecisionEvent.candidate_id)
        .outerjoin(User, User.id == ReviewItem.reviewed_by)
    )


def _to_out(row) -> ReviewOut:
    r, e, code, cname, croll, reviewer = row
    return ReviewOut(
        id=r.id, session_id=r.session_id, course_code=code, decision_event_id=e.id, reason=r.reason, status=r.status,
        candidate_id=e.candidate_id, candidate_name=cname, candidate_roll_number=croll, score=e.score,
        liveness_result=e.liveness_result, created_at=r.created_at, resolved_at=r.resolved_at, resolution=r.resolution,
        resolution_note=r.resolution_note, reviewer_name=reviewer, version=r.version,
    )


def list_reviews_query(db: Session, cu: CurrentUser, status: str | None = None, session_id: uuid.UUID | None = None,
                       reason: str | None = None):
    stmt = _base_query()
    allowed = teacher_course_ids(db, cu)
    if allowed is not None:
        stmt = stmt.where(AttendanceSession.course_id.in_(allowed or [uuid.uuid4()]))
    if status:
        stmt = stmt.where(ReviewItem.status == status)
    if session_id:
        stmt = stmt.where(ReviewItem.session_id == session_id)
    if reason:
        stmt = stmt.where(ReviewItem.reason == reason)
    return stmt


@router.get("/reviews", response_model=Page[ReviewOut])
def list_reviews(
    status: str | None = None,
    session_id: uuid.UUID | None = Query(None, alias="sessionId"),
    reason: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=200, alias="pageSize"),
    cu: CurrentUser = Depends(require("reviews:resolve")),
    db: Session = Depends(get_db),
):
    stmt = list_reviews_query(db, cu, status, session_id, reason)
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.execute(stmt.order_by(ReviewItem.created_at.desc()).offset((page - 1) * page_size).limit(page_size)).all()
    return Page[ReviewOut](items=[_to_out(r) for r in rows], total=total, page=page, page_size=page_size)


@router.post("/reviews/{review_id}/resolve", response_model=ReviewOut)
def resolve(review_id: uuid.UUID, body: ReviewResolveIn, cu: CurrentUser = Depends(require("reviews:resolve")), db: Session = Depends(get_db)):
    item = db.scalars(select(ReviewItem).where(ReviewItem.id == review_id).with_for_update()).first()
    if not item:
        raise not_found("Review item")
    sess = ensure_session_access(db, cu, item.session_id)
    if item.version != body.expected_version:
        raise conflict("Someone else updated this review — reload to see the latest state", code="VERSION_CONFLICT")
    if item.status != "PENDING":
        raise conflict("This review has already been resolved", code="ALREADY_RESOLVED")

    before = item.status
    if body.action == "MARK_PRESENT":
        if body.student_id is None:
            raise ApiError(422, "VALIDATION_ERROR", "Invalid input", {"studentId": "Choose the roster student you verified in person"})
        in_roster = db.scalars(select(SessionRoster).where(SessionRoster.session_id == sess.id, SessionRoster.student_id == body.student_id)).first()
        if not in_roster:
            raise ApiError(422, "VALIDATION_ERROR", "Invalid input", {"studentId": "Student is not on this session's roster"})
        rec = db.scalars(select(AttendanceRecord).where(AttendanceRecord.session_id == sess.id,
                                                        AttendanceRecord.student_id == body.student_id).with_for_update()).first()
        if rec is None:
            rec = AttendanceRecord(session_id=sess.id, student_id=body.student_id, status="PRESENT", source="REVIEW", version=1)
            db.add(rec)
            db.flush()
            db.add(AttendanceCorrection(attendance_record_id=rec.id, old_status="UNMARKED", new_status="PRESENT", actor_id=cu.id, reason=body.reason))
        elif rec.status != "PRESENT":
            db.add(AttendanceCorrection(attendance_record_id=rec.id, old_status=rec.status, new_status="PRESENT", actor_id=cu.id, reason=body.reason))
            rec.status, rec.source, rec.updated_at = "PRESENT", "REVIEW", utcnow()
            rec.version += 1
        item.status, item.resolution, item.resolved_student_id = "RESOLVED", "MARKED_PRESENT", body.student_id
    elif body.action == "DISMISS":
        # No reliable identity: dismiss without any attendance change.
        # A failed check never marks anyone absent automatically.
        item.status, item.resolution = "DISMISSED", "DISMISSED"
    else:
        item.status, item.resolution = "DISMISSED", "RETRY_REQUESTED"

    item.reviewed_by = cu.id
    item.resolution_note = body.reason
    item.resolved_at = utcnow()
    item.version += 1
    audit(db, cu.id, "review.resolved", "review", item.id, action=body.action, before=before, after=item.status,
          session=str(sess.id), student=str(body.student_id) if body.student_id else None)
    db.commit()
    live_registry.refresh_counts(sess.id)
    row = db.execute(_base_query().where(ReviewItem.id == item.id)).first()
    return _to_out(row)
