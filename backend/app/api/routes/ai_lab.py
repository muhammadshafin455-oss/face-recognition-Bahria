"""Engine status, evaluation runs and validated configuration publishing."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ai_engine.config import DETECTOR_MODEL, RECOGNIZER_MODEL, LivenessPolicy
from ai_engine.runtime import engine
from app.api.deps import CurrentUser, get_current_user, require
from app.core.db import get_db
from app.core.errors import ApiError, conflict, not_found
from app.models import EvaluationRun, ModelConfig, utcnow
from app.schemas import (
    ComponentStatus,
    ConfigPublishIn,
    EngineStatusOut,
    EvaluationRunIn,
    EvaluationRunOut,
    ModelConfigOut,
)
from app.services.audit import audit
from app.services.live import load_active_config

router = APIRouter(tags=["ai-lab"])


@router.get("/engine/status", response_model=EngineStatusOut)
def engine_status(cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    try:
        cfg = load_active_config(db).summary()
    except ApiError:
        cfg = None
    comps = [ComponentStatus(name=c.name, ready=c.ready, detail=c.detail, version=c.version) for c in engine.components()]
    return EngineStatusOut(ready=engine.recognition_ready and bool(engine.available_modes()), components=comps,
                           active_config=cfg, available_liveness_modes=engine.available_modes())


@router.post("/engine/reload", response_model=EngineStatusOut)
def engine_reload(cu: CurrentUser = Depends(require("settings:write")), db: Session = Depends(get_db)):
    engine.load()
    audit(db, cu.id, "engine.reloaded", "engine", None, modes=engine.available_modes())
    db.commit()
    return engine_status(cu, db)


@router.get("/evaluation-runs", response_model=list[EvaluationRunOut])
def list_runs(kind: str | None = None, cu: CurrentUser = Depends(require("ai_lab:read")), db: Session = Depends(get_db)):
    stmt = select(EvaluationRun).order_by(EvaluationRun.created_at.desc())
    if kind:
        stmt = stmt.where(EvaluationRun.kind == kind)
    return [EvaluationRunOut.model_validate(r) for r in db.scalars(stmt)]


@router.post("/evaluation-runs", response_model=EvaluationRunOut, status_code=201)
def import_run(body: EvaluationRunIn, cu: CurrentUser = Depends(require("ai_lab:write")), db: Session = Depends(get_db)):
    # Structured metrics only — raw datasets / images never enter the database or browser.
    forbidden = {"images", "frames", "embeddings", "templates"}
    if forbidden & set(body.results.keys()):
        raise ApiError(422, "VALIDATION_ERROR", "Invalid input", {"results": "Results must contain metrics only, not raw data"})
    run = EvaluationRun(name=body.name, kind=body.kind, dataset_version=body.dataset_version, split=body.split,
                        config_version=body.config_version, model_version=body.model_version, hardware=body.hardware,
                        is_synthetic=body.is_synthetic, results_json=body.results, created_by=cu.id, status="COMPLETED")
    db.add(run)
    db.flush()
    audit(db, cu.id, "evaluation.imported", "evaluation_run", run.id, kind=body.kind, split=body.split, synthetic=body.is_synthetic)
    db.commit()
    return EvaluationRunOut.model_validate(run)


@router.get("/evaluation-runs/{run_id}", response_model=EvaluationRunOut)
def get_run(run_id: uuid.UUID, cu: CurrentUser = Depends(require("ai_lab:read")), db: Session = Depends(get_db)):
    run = db.get(EvaluationRun, run_id)
    if not run:
        raise not_found("Evaluation run")
    return EvaluationRunOut.model_validate(run)


@router.get("/configs", response_model=list[ModelConfigOut])
def list_configs(cu: CurrentUser = Depends(require("ai_lab:read")), db: Session = Depends(get_db)):
    return [ModelConfigOut.model_validate(c) for c in db.scalars(select(ModelConfig).order_by(ModelConfig.created_at.desc()))]


@router.post("/configs/publish", response_model=ModelConfigOut, status_code=201)
def publish_config(body: ConfigPublishIn, cu: CurrentUser = Depends(require("configs:publish")), db: Session = Depends(get_db)):
    if body.t_reject > body.t_accept:
        raise ApiError(422, "VALIDATION_ERROR", "Invalid input", {"tReject": "T_reject must not exceed T_accept"})
    run = db.get(EvaluationRun, body.validation_run_id)
    if not run:
        raise ApiError(422, "VALIDATION_ERROR", "Invalid input", {"validationRunId": "Unknown evaluation run"})
    if run.is_synthetic:
        raise ApiError(422, "VALIDATION_ERROR", "Invalid input", {"validationRunId": "Synthetic runs cannot validate a configuration"})
    if run.split != "validation":
        raise ApiError(422, "VALIDATION_ERROR", "Invalid input",
                       {"validationRunId": "Thresholds must be calibrated on the validation split, not the held-out test split"})
    if db.scalars(select(ModelConfig).where(ModelConfig.version == body.version)).first():
        raise conflict("A configuration with this version already exists")
    try:
        policy = LivenessPolicy.from_json(body.liveness_policy).to_json()
    except TypeError as e:
        raise ApiError(422, "VALIDATION_ERROR", "Invalid input", {"livenessPolicy": str(e)}) from e
    db.execute(update(ModelConfig).where(ModelConfig.is_active).values(is_active=False))
    db.flush()
    cfg = ModelConfig(version=body.version, detector_model=DETECTOR_MODEL, recognizer_model=RECOGNIZER_MODEL,
                      t_reject=body.t_reject, t_accept=body.t_accept, margin=body.margin, temporal_frames=body.temporal_frames,
                      liveness_policy=policy, validated=True, validation_run_id=run.id, reason=body.reason,
                      is_active=True, published_by=cu.id, published_at=utcnow())
    db.add(cfg)
    audit(db, cu.id, "config.published", "model_config", body.version, t_reject=body.t_reject, t_accept=body.t_accept,
          margin=body.margin, temporal_frames=body.temporal_frames, validation_run=str(run.id))
    db.commit()
    return ModelConfigOut.model_validate(cfg)
