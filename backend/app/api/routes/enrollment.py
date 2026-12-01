from __future__ import annotations

import uuid

import cv2
import numpy as np
from fastapi import APIRouter, Depends, File, Query, Response, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from ai_engine.config import EMBEDDING_DIM, MODEL_VERSION, QualityThresholds
from ai_engine.matching import build_template, cosine_similarity, l2_normalize
from ai_engine.quality import assess
from ai_engine.runtime import engine, template_cache
from app.api.deps import CurrentUser, require
from app.core.config import get_settings
from app.core.db import get_db
from app.core.errors import ApiError, conflict, not_found
from app.core.security import encrypt_template
from app.models import Consent, FaceTemplate, Student, StudentStatus, utcnow
from app.schemas import EnrollmentCompleteOut, EnrollmentStartOut, FrameQualityOut
from app.services.audit import audit
from app.services.live import decode_jpeg, load_active_config
from app.services.templates import DUPLICATE_SIMILARITY, MAX_IMAGES, REQUIRED_IMAGES, enrollment_store

router = APIRouter(tags=["enrollment"])

ENROLL_QUALITY = QualityThresholds(min_face_px=110, min_blur_var=80.0)


def _active_consent(db: Session, student_id: uuid.UUID) -> Consent | None:
    return db.scalars(select(Consent).where(Consent.student_id == student_id, Consent.withdrawn_at.is_(None),
                                            Consent.retention_until > utcnow())).first()


@router.post("/students/{student_id}/enrollment", response_model=EnrollmentStartOut, status_code=201)
def start_enrollment(student_id: uuid.UUID, cu: CurrentUser = Depends(require("enrollment:write")), db: Session = Depends(get_db)):
    s = db.get(Student, student_id)
    if not s or s.status == StudentStatus.DELETED.value:
        raise not_found("Student")
    if not _active_consent(db, student_id):
        raise conflict("Record the student's written consent before enrollment", code="CONSENT_REQUIRED")
    if not engine.recognition_ready:
        raise ApiError(503, "ENGINE_NOT_READY", "Detection/recognition models are not loaded")
    cap = enrollment_store.create(student_id, cu.id)
    audit(db, cu.id, "enrollment.started", "student", student_id)
    db.commit()
    return EnrollmentStartOut(enrollment_id=cap.id, required_images=REQUIRED_IMAGES, model_version=MODEL_VERSION)


@router.post("/enrollments/{enrollment_id}/frames", response_model=FrameQualityOut)
async def enrollment_frame(enrollment_id: str, file: UploadFile = File(...), cu: CurrentUser = Depends(require("enrollment:write"))):
    cap = enrollment_store.get(enrollment_id)
    if cap is None:
        raise not_found("Enrollment capture (it may have expired)")
    data = await file.read(get_settings().max_frame_bytes + 1)
    if len(data) > get_settings().max_frame_bytes:
        raise ApiError(413, "PAYLOAD_TOO_LARGE", "Frame too large")
    if not engine.recognition_ready:
        raise ApiError(503, "ENGINE_NOT_READY", "Detection/recognition models are not loaded")

    def reject(reason: str, quality: dict | None = None) -> FrameQualityOut:
        return FrameQualityOut(accepted=False, reason=reason, accepted_count=len(cap.embeddings),
                               required_count=REQUIRED_IMAGES, quality=quality)

    if len(cap.embeddings) >= MAX_IMAGES:
        return reject("Enough images captured — finish enrollment")
    bgr = decode_jpeg(data)
    faces = engine.detector.detect(bgr)  # type: ignore[union-attr]
    if len(faces) == 0:
        return reject("No face detected")
    if len(faces) > 1:
        return reject("More than one face in view — only the student should be in frame")
    row = faces[0]
    aligned = engine.recognizer.align_crop(bgr, row)  # type: ignore[union-attr]
    gray = cv2.cvtColor(aligned, cv2.COLOR_BGR2GRAY)
    q = assess(gray, (float(row[2]), float(row[3])), row[4:14].reshape(5, 2), float(row[14]), ENROLL_QUALITY)
    if not q.ok:
        return reject(q.message or "Low quality", q.metrics)
    emb = l2_normalize(engine.recognizer.embed(aligned))  # type: ignore[union-attr]
    if emb.shape[0] != EMBEDDING_DIM:
        raise ApiError(500, "ENGINE_ERROR", "Unexpected embedding dimension")
    if any(cosine_similarity(emb, e) > DUPLICATE_SIMILARITY for e in cap.embeddings):
        return reject("Too similar to an earlier capture — vary pose, expression or lighting", q.metrics)
    cap.embeddings.append(emb)
    return FrameQualityOut(accepted=True, reason=None, accepted_count=len(cap.embeddings),
                           required_count=REQUIRED_IMAGES, quality=q.metrics)


@router.post("/enrollments/{enrollment_id}/complete", response_model=EnrollmentCompleteOut)
def complete_enrollment(
    enrollment_id: str,
    confirm_distinct: bool = Query(False, alias="confirmDistinct"),
    cu: CurrentUser = Depends(require("enrollment:write")),
    db: Session = Depends(get_db),
):
    cap = enrollment_store.get(enrollment_id)
    if cap is None:
        raise not_found("Enrollment capture (it may have expired)")
    if len(cap.embeddings) < REQUIRED_IMAGES:
        raise conflict(f"At least {REQUIRED_IMAGES} accepted images are required ({len(cap.embeddings)} so far)",
                       code="INSUFFICIENT_IMAGES")

    student = db.scalars(select(Student).where(Student.id == cap.student_id).with_for_update()).first()
    if not student or student.status == StudentStatus.DELETED.value:
        enrollment_store.discard(enrollment_id)
        raise not_found("Student")
    consent = _active_consent(db, student.id)
    if not consent:
        enrollment_store.discard(enrollment_id)
        raise conflict("Consent is no longer active", code="CONSENT_REQUIRED")

    template = build_template(cap.embeddings)

    # Duplicate-identity check against other enrolled students: never auto-merge.
    cfg = load_active_config(db)
    gallery = {k: v for k, v in template_cache.gallery().items() if k != student.id}
    dupes = [(sid, float(np.dot(template, v))) for sid, v in gallery.items() if float(np.dot(template, v)) >= cfg.thresholds.t_accept]
    if dupes and not confirm_distinct:
        audit(db, cu.id, "enrollment.duplicate_suspected", "student", student.id, matches=len(dupes))
        db.commit()
        raise conflict("This face closely matches another enrolled student. Verify identity in person, then confirm "
                       "these are different people.", code="DUPLICATE_SUSPECTED")

    enc = encrypt_template(template, student.id, MODEL_VERSION)
    replaced = False
    for old in db.scalars(select(FaceTemplate).where(FaceTemplate.student_id == student.id)):
        db.delete(old)          # atomic replace: old row removed in the same transaction
        replaced = True
    db.flush()
    db.add(FaceTemplate(
        student_id=student.id, ciphertext=enc.ciphertext, nonce=enc.nonce, key_id=enc.key_id,
        model_version=MODEL_VERSION, embedding_dim=int(template.shape[0]), image_count=len(cap.embeddings),
        active=True, expires_at=consent.retention_until,
    ))
    student.status = StudentStatus.ENROLLED.value
    student.updated_at = utcnow()
    audit(db, cu.id, "enrollment.completed" if not replaced else "enrollment.replaced", "student", student.id,
          image_count=len(cap.embeddings), model_version=MODEL_VERSION, duplicate_override=bool(dupes))
    db.commit()
    count = len(cap.embeddings)
    enrollment_store.discard(enrollment_id)
    template_cache.invalidate_all()
    return EnrollmentCompleteOut(student_id=student.id, image_count=count, model_version=MODEL_VERSION, replaced_previous=replaced)


@router.delete("/enrollments/{enrollment_id}", status_code=204)
def cancel_enrollment(enrollment_id: str, cu: CurrentUser = Depends(require("enrollment:write")), db: Session = Depends(get_db)):
    cap = enrollment_store.get(enrollment_id)
    if cap:
        audit(db, cu.id, "enrollment.cancelled", "student", cap.student_id)
        db.commit()
    enrollment_store.discard(enrollment_id)
    return Response(status_code=204)
