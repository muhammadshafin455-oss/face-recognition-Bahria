"""Privacy centre, deletion workflow, audit log and settings."""
from __future__ import annotations

import uuid
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from ai_engine.runtime import template_cache
from app.api.deps import CurrentUser, get_current_user, require
from app.core.config import get_settings
from app.core.db import get_db
from app.core.errors import ApiError, conflict, not_found
from app.models import (
    AppSetting,
    AttendanceRecord,
    AuditLog,
    Consent,
    CourseEnrollment,
    DecisionEvent,
    DeletionRequest,
    FaceTemplate,
    Student,
    StudentStatus,
    User,
    utcnow,
)
from app.schemas import (
    AuditOut,
    ConsentRegistryRow,
    DeletionRequestIn,
    DeletionRequestOut,
    Page,
    SettingsOut,
    SettingsPatchIn,
)
from app.services.audit import audit
from app.services.templates import enrollment_store

router = APIRouter(tags=["admin"])


# ------------------------------------------------------------------ privacy
@router.get("/privacy/consents", response_model=list[ConsentRegistryRow])
def consent_registry(cu: CurrentUser = Depends(require("privacy:manage")), db: Session = Depends(get_db)):
    has_tpl = set(db.scalars(select(FaceTemplate.student_id).where(FaceTemplate.active)))
    now = utcnow()
    rows = db.execute(select(Consent, Student).join(Student, Student.id == Consent.student_id)
                      .order_by(Consent.granted_at.desc())).all()
    out = [ConsentRegistryRow(student_id=s.id, name=s.name, roll_number=s.roll_number, consent_reference=c.consent_reference,
                              policy_version=c.policy_version, granted_at=c.granted_at, withdrawn_at=c.withdrawn_at,
                              retention_until=c.retention_until, has_template=s.id in has_tpl,
                              retention_overdue=c.retention_until < now and s.id in has_tpl) for c, s in rows]
    audit(db, cu.id, "privacy.consent_registry_viewed", "consent", None, rows=len(out))
    db.commit()
    return out


@router.get("/deletion-requests", response_model=list[DeletionRequestOut])
def list_deletions(cu: CurrentUser = Depends(require("privacy:manage")), db: Session = Depends(get_db)):
    return [DeletionRequestOut.model_validate(d) for d in db.scalars(select(DeletionRequest).order_by(DeletionRequest.requested_at.desc()))]


@router.post("/deletion-requests", response_model=DeletionRequestOut, status_code=201)
def create_deletion(body: DeletionRequestIn, cu: CurrentUser = Depends(require("privacy:manage")), db: Session = Depends(get_db)):
    s = db.get(Student, body.student_id)
    if not s or s.status == StudentStatus.DELETED.value:
        raise not_found("Student")
    open_req = db.scalars(select(DeletionRequest).where(DeletionRequest.student_id == s.id, DeletionRequest.status == "REQUESTED")).first()
    if open_req:
        raise conflict("A deletion request for this student is already pending")
    req = DeletionRequest(student_id=s.id, student_ref=f"student:{s.id}", scope=body.scope, reason=body.reason, actor_id=cu.id)
    db.add(req)
    db.flush()
    audit(db, cu.id, "deletion.requested", "deletion_request", req.id, scope=body.scope)
    db.commit()
    return DeletionRequestOut.model_validate(req)


@router.post("/deletion-requests/{req_id}/execute", response_model=DeletionRequestOut)
def execute_deletion(req_id: uuid.UUID, cu: CurrentUser = Depends(require("privacy:manage")), db: Session = Depends(get_db)):
    req = db.scalars(select(DeletionRequest).where(DeletionRequest.id == req_id).with_for_update()).first()
    if not req:
        raise not_found("Deletion request")
    if req.status != "REQUESTED":
        raise conflict("This request was already executed")
    sid = req.student_id
    outcome: dict = {"templates_deleted": 0, "consent_withdrawn": False}
    if sid is not None:
        s = db.scalars(select(Student).where(Student.id == sid).with_for_update()).first()
        tpl = db.execute(delete(FaceTemplate).where(FaceTemplate.student_id == sid))
        outcome["templates_deleted"] = tpl.rowcount or 0
        for c in db.scalars(select(Consent).where(Consent.student_id == sid, Consent.withdrawn_at.is_(None))):
            c.withdrawn_at = utcnow()
            outcome["consent_withdrawn"] = True
        enrollment_store.discard_student(sid)   # temporary capture embeddings in memory
        if req.scope == "FULL" and s is not None:
            # Pseudonymise the person; keep non-biometric attendance aggregates only if policy requires.
            db.execute(delete(CourseEnrollment).where(CourseEnrollment.student_id == sid))
            db.query(DecisionEvent).filter(DecisionEvent.candidate_id == sid).update({"candidate_id": None, "score": None})
            outcome["attendance_records_retained"] = db.scalar(select(func.count()).select_from(AttendanceRecord).where(AttendanceRecord.student_id == sid)) or 0
            s.name = "Deleted student"
            s.email = None
            s.roll_number = f"DELETED-{str(sid)[:8]}"
            s.status = StudentStatus.DELETED.value
            outcome["identity_pseudonymised"] = True
        elif s is not None:
            s.status = StudentStatus.WITHDRAWN.value
        if s is not None:
            s.updated_at = utcnow()
    req.status = "COMPLETED"
    req.completed_at = utcnow()
    outcome["backup_note"] = "Neon point-in-time restore history may retain deleted rows until its retention window expires."
    req.outcome = outcome
    audit(db, cu.id, "deletion.executed", "deletion_request", req.id, scope=req.scope,
          templates_deleted=outcome["templates_deleted"])
    db.commit()
    template_cache.invalidate_all()
    return DeletionRequestOut.model_validate(req)


# ------------------------------------------------------------------ audit
@router.get("/audit-logs", response_model=Page[AuditOut])
def audit_logs(
    actor: str | None = None,
    action: str | None = None,
    resource_type: str | None = Query(None, alias="resourceType"),
    d_from: date | None = Query(None, alias="from"),
    d_to: date | None = Query(None, alias="to"),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200, alias="pageSize"),
    cu: CurrentUser = Depends(require("audit:read")),
    db: Session = Depends(get_db),
):
    tz = ZoneInfo(get_settings().timezone)
    stmt = select(AuditLog, User.email).outerjoin(User, User.id == AuditLog.actor_id)
    if actor:
        stmt = stmt.where(User.email.ilike(f"%{actor}%"))
    if action:
        stmt = stmt.where(AuditLog.action.ilike(f"{action}%"))
    if resource_type:
        stmt = stmt.where(AuditLog.resource_type == resource_type)
    if d_from:
        stmt = stmt.where(AuditLog.created_at >= datetime.combine(d_from, time.min, tzinfo=tz))
    if d_to:
        stmt = stmt.where(AuditLog.created_at < datetime.combine(d_to, time.min, tzinfo=tz) + timedelta(days=1))
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.execute(stmt.order_by(AuditLog.created_at.desc()).offset((page - 1) * page_size).limit(page_size)).all()
    items = [AuditOut(id=a.id, actor_email=email, action=a.action, resource_type=a.resource_type, resource_ref=a.resource_ref,
                      safe_metadata=a.safe_metadata, created_at=a.created_at) for a, email in rows]
    return Page[AuditOut](items=items, total=total, page=page, page_size=page_size)


# ------------------------------------------------------------------ settings
DEFAULTS = {"retention_days": 120, "camera_default": None, "default_liveness_mode": "HYBRID", "test_mode": False}


def _read_settings(db: Session) -> SettingsOut:
    vals = dict(DEFAULTS)
    for row in db.scalars(select(AppSetting)):
        vals[row.key] = row.value.get("v")
    s = get_settings()
    return SettingsOut(timezone=s.timezone, app_env=s.app_env, **vals)


@router.get("/settings", response_model=SettingsOut)
def get_app_settings(cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    return _read_settings(db)


@router.patch("/settings", response_model=SettingsOut)
def patch_settings(body: SettingsPatchIn, cu: CurrentUser = Depends(require("settings:write")), db: Session = Depends(get_db)):
    changes = {k: v for k, v in body.model_dump(exclude={"confirm"}).items() if k in body.model_fields_set}
    dangerous = {"retention_days", "test_mode", "default_liveness_mode"} & changes.keys()
    if dangerous and not body.confirm:
        raise ApiError(409, "CONFIRMATION_REQUIRED", f"Confirm the change to: {', '.join(sorted(dangerous))}")
    for k, v in changes.items():
        row = db.get(AppSetting, k)
        if row:
            row.value, row.updated_at, row.updated_by = {"v": v}, utcnow(), cu.id
        else:
            db.add(AppSetting(key=k, value={"v": v}, updated_by=cu.id))
    audit(db, cu.id, "settings.updated", "settings", None, **{k: v for k, v in changes.items()})
    db.commit()
    return _read_settings(db)
