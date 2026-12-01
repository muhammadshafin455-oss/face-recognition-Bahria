"""Live attendance pipeline: one JPEG frame in -> per-track statuses out.

Order of checks per track (PRD §6.4):
    stale/closed/paused -> quality -> liveness (configured strategy) -> identity
    -> temporal consistency -> roster + consent (re-checked transactionally) -> atomic insert

Raw frames are decoded in memory and discarded; nothing about the image is stored.
"""
from __future__ import annotations

import logging
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any

import cv2
import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from ai_engine import liveness_active as la
from ai_engine.config import DEFAULT_UNVALIDATED, EngineConfig, LivenessPolicy
from ai_engine.decision import Decision, Gate, decide, liveness_gate
from ai_engine.liveness_passive import classify
from ai_engine.matching import MatchOutcome, MatchResult, MatchThresholds, match, temporal_vote
from ai_engine.quality import assess
from ai_engine.runtime import engine, template_cache
from ai_engine.tracking import IouTracker, Track
from app.core.config import get_settings
from app.core.db import SessionLocal
from app.core.errors import ApiError
from app.models import AttendanceRecord, AttendanceSession, DecisionEvent, ModelConfig, ReviewItem, SessionRoster, Student
from app.schemas import BoxOut, ChallengeOut, FrameResultOut, SessionCounts, TrackOut
from app.services.attendance import eligible_for_auto_mark, insert_present_atomic, session_counts

log = logging.getLogger("smartattend.live")

STALE_AFTER_S = 2.5
FINAL_STATUSES = {"VERIFIED", "ALREADY_MARKED", "NOT_ELIGIBLE", "UNKNOWN", "REVIEW", "SPOOF_SUSPECTED"}


def load_active_config(db: Session) -> EngineConfig:
    row = db.scalars(select(ModelConfig).where(ModelConfig.is_active)).first()
    if row is None:
        if get_settings().is_production:
            raise ApiError(503, "ENGINE_NOT_READY", "No validated configuration has been published")
        return DEFAULT_UNVALIDATED
    return EngineConfig(
        version=row.version,
        validated=row.validated,
        thresholds=MatchThresholds(row.t_reject, row.t_accept, row.margin),
        temporal_frames=row.temporal_frames,
        liveness=LivenessPolicy.from_json(row.liveness_policy),
    )


@dataclass
class SessionRuntime:
    session_id: uuid.UUID
    course_id: uuid.UUID
    mode: str
    config: EngineConfig
    roster: set[uuid.UUID]
    names: dict[uuid.UUID, str]
    tracker: IouTracker = field(default_factory=lambda: IouTracker(max_age_s=4.0))
    lock: threading.Lock = field(default_factory=threading.Lock)
    last_seq: int = -1
    last_processed: float = 0.0
    challenge_owner: str | None = None
    status: str = "ACTIVE"
    paused: bool = False
    allowed_users: set[uuid.UUID] = field(default_factory=set)
    counts: SessionCounts | None = None
    counts_at: float = 0.0
    counts_refreshing: bool = False


class LiveRegistry:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sessions: dict[uuid.UUID, SessionRuntime] = {}

    def get_or_create(self, db: Session, sess: AttendanceSession) -> SessionRuntime:
        with self._lock:
            rt = self._sessions.get(sess.id)
            if rt is not None:
                return rt
        roster_rows = db.execute(
            select(Student.id, Student.name).join(SessionRoster, SessionRoster.student_id == Student.id)
            .where(SessionRoster.session_id == sess.id)
        ).all()
        rt = SessionRuntime(
            session_id=sess.id, course_id=sess.course_id, mode=sess.liveness_mode,
            config=load_active_config(db), roster={r[0] for r in roster_rows}, names={r[0]: r[1] for r in roster_rows},
            status=sess.status, paused=sess.paused,
        )
        with self._lock:
            return self._sessions.setdefault(sess.id, rt)

    def peek(self, session_id: uuid.UUID) -> SessionRuntime | None:
        return self._sessions.get(session_id)

    def update_state(self, session_id: uuid.UUID, *, status: str | None = None, paused: bool | None = None) -> None:
        rt = self._sessions.get(session_id)
        if rt is None:
            return
        if status is not None:
            rt.status = status
        if paused is not None:
            rt.paused = paused
            if paused:   # pausing resets in-progress liveness so nothing goes stale
                rt.tracker = IouTracker(max_age_s=4.0)
                rt.challenge_owner = None
        if status == "CLOSED":
            with self._lock:
                self._sessions.pop(session_id, None)

    def refresh_counts(self, session_id: uuid.UUID) -> None:
        rt = self._sessions.get(session_id)
        if rt:
            rt.counts_at = 0.0


live_registry = LiveRegistry()


# ------------------------------------------------------------------ helpers
def _norm_box(box: np.ndarray, w: int, h: int) -> BoxOut:
    x, y, bw, bh = (float(v) for v in box)
    x0, y0 = max(0.0, x), max(0.0, y)
    return BoxOut(x=x0 / w, y=y0 / h, width=min(bw, w - x0) / w, height=min(bh, h - y0) / h)


def _expanded_crop(bgr: np.ndarray, box: np.ndarray, scale: float = 1.5) -> np.ndarray:
    h, w = bgr.shape[:2]
    x, y, bw, bh = box
    cx, cy = x + bw / 2, y + bh / 2
    s = max(bw, bh) * scale
    x0, y0 = int(max(0, cx - s / 2)), int(max(0, cy - s / 2))
    x1, y1 = int(min(w, cx + s / 2)), int(min(h, cy + s / 2))
    return bgr[y0:y1, x0:x1]


def decode_jpeg(data: bytes) -> np.ndarray:
    arr = np.frombuffer(data, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ApiError(422, "INVALID_IMAGE", "Frame is not a decodable JPEG/PNG image")
    h, w = img.shape[:2]
    if w < 64 or h < 64 or w > 4096 or h > 4096:
        raise ApiError(422, "INVALID_IMAGE", "Frame dimensions out of range")
    # Downscale large frames for CPU budget, preserving aspect ratio.
    if max(w, h) > 960:
        f = 960 / max(w, h)
        img = cv2.resize(img, (int(w * f), int(h * f)), interpolation=cv2.INTER_AREA)
    return img


# ------------------------------------------------------------------ main entry
def process_frame(db: Session, rt: SessionRuntime, jpeg: bytes, seq: int, captured_at: datetime | None) -> FrameResultOut:
    if not engine.recognition_ready:
        raise ApiError(503, "ENGINE_NOT_READY", "Face detection/recognition models are not loaded — see Settings › Engine")
    if rt.mode not in engine.available_modes():
        raise ApiError(503, "ENGINE_NOT_READY", f"Liveness mode {rt.mode} is not available on this engine")
    if rt.status != "ACTIVE":
        raise ApiError(409, "SESSION_CLOSED", "Session is closed; automatic marking is disabled")

    def dropped(reason: str) -> FrameResultOut:
        return FrameResultOut(frame_sequence=seq, processed=False, dropped_reason=reason, tracks=[], counts=_counts(db, rt))

    if rt.paused:
        return dropped("PAUSED")
    now_wall = datetime.now(timezone.utc)
    if captured_at is not None:
        cap = captured_at if captured_at.tzinfo else captured_at.replace(tzinfo=timezone.utc)
        if abs((now_wall - cap).total_seconds()) > STALE_AFTER_S:
            return dropped("STALE")
    if seq <= rt.last_seq:
        return dropped("OUT_OF_ORDER")
    min_gap = 1.0 / get_settings().max_frames_per_second
    if time.monotonic() - rt.last_processed < min_gap:
        return dropped("RATE_LIMITED")
    if not rt.lock.acquire(blocking=False):
        return dropped("BUSY")   # backpressure: one frame per session at a time
    try:
        t0 = time.perf_counter()
        rt.last_seq = seq
        rt.last_processed = time.monotonic()
        bgr = decode_jpeg(jpeg)
        faces = engine.detector.detect(bgr)  # type: ignore[union-attr]
        now = time.monotonic()
        visible, expired = rt.tracker.update(faces, now)
        for t in expired:
            if rt.challenge_owner == t.track_id:
                rt.challenge_owner = None   # challenge invalidated on track loss
        if rt.challenge_owner and rt.challenge_owner not in rt.tracker.tracks:
            rt.challenge_owner = None

        gallery = template_cache.gallery()
        h, w = bgr.shape[:2]
        tracks_out = [_process_track(db, rt, t, bgr, gallery, now, now_wall, w, h) for t in visible]
        latency = (time.perf_counter() - t0) * 1000
        return FrameResultOut(frame_sequence=seq, processed=True, tracks=tracks_out, counts=_counts(db, rt), latency_ms=round(latency, 1))
    finally:
        rt.lock.release()


def _refresh_counts_async(rt: SessionRuntime) -> None:
    """Neon is remote (and can be slow); never make a camera frame wait for a counts query."""
    if rt.counts_refreshing:
        return
    rt.counts_refreshing = True

    def work() -> None:
        try:
            with SessionLocal() as db2:
                rt.counts = session_counts(db2, rt.session_id)
                rt.counts_at = time.monotonic()
        except Exception:  # noqa: BLE001 - keep serving the cached value
            log.warning("Could not refresh session counts", exc_info=True)
        finally:
            rt.counts_refreshing = False

    threading.Thread(target=work, daemon=True).start()


def _counts(db: Session, rt: SessionRuntime) -> SessionCounts:
    if rt.counts is None:
        rt.counts = session_counts(db, rt.session_id)   # first frame only
        rt.counts_at = time.monotonic()
    elif time.monotonic() - rt.counts_at > 3.0:
        _refresh_counts_async(rt)
    return rt.counts


def _process_track(db: Session, rt: SessionRuntime, t: Track, bgr: np.ndarray, gallery: dict[uuid.UUID, np.ndarray],
                   now: float, now_wall: datetime, w: int, h: int) -> TrackOut:
    st = t.state
    box = _norm_box(t.box, w, h)

    def out(status: str, message: str | None = None, **kw: Any) -> TrackOut:
        return TrackOut(track_id=t.track_id, box=box, status=status, message=message, **kw)

    if st.get("final"):
        f = st["final"]
        return out(f["status"], f.get("message"), label=f.get("label"), decision_id=f.get("decision_id"))

    cfg = rt.config
    pol = cfg.liveness
    rec = engine.recognizer
    assert rec is not None
    aligned = rec.align_crop(bgr, t.face_row)
    gray = cv2.cvtColor(aligned, cv2.COLOR_BGR2GRAY)
    ch: la.Challenge | None = st.get("challenge")
    in_challenge = ch is not None and not ch.done
    q = assess(gray, (float(t.box[2]), float(t.box[3])), t.face_row[4:14].reshape(5, 2), float(t.face_row[14]),
               cfg.quality, allow_pose=in_challenge)
    if not q.ok and not in_challenge:
        return out("QUALITY_ISSUE", q.message)

    # ---------------- liveness
    for _ in range(3):   # gate may advance (e.g. passive verdict -> challenge) within one frame
        gate = liveness_gate(rt.mode, st.get("passive_verdict"), st.get("challenge_result"))

        if gate is Gate.NEED_PASSIVE:
            assert engine.passive is not None
            st.setdefault("passive_scores", []).append(engine.passive.spoof_probability(aligned))
            scores = st["passive_scores"]
            if len(scores) < pol.passive_frames:
                return out("CHECKING_LIVENESS", "Hold still")
            st["passive_mean"] = float(np.mean(scores[-pol.passive_frames:]))
            st["passive_verdict"] = classify(st["passive_mean"], pol.passive_spoof_threshold, pol.passive_genuine_threshold)
            continue

        if gate is Gate.NEED_CHALLENGE:
            if rt.challenge_owner not in (None, t.track_id):
                return out("CHECKING_LIVENESS", "Please wait — one student at a time")
            if ch is None:
                ch = la.new_challenge(t.track_id, str(rt.session_id), now, pol)
                st["challenge"] = ch
                rt.challenge_owner = t.track_id
            assert engine.landmarker is not None
            sig = engine.landmarker.signals(_expanded_crop(bgr, t.box))
            la.step(ch, sig, now, pol, t.track_id, str(rt.session_id))
            if ch.state is la.ChallengeState.PASSED:
                st["challenge_result"] = "PASSED"
                rt.challenge_owner = None
                continue
            if ch.state is la.ChallengeState.FAILED:
                st["challenge_result"] = "FAILED"
                rt.challenge_owner = None
                continue
            expires = now_wall + timedelta(seconds=max(0.0, ch.expires_at - now))
            hint = "Look straight at the camera" if ch.state is la.ChallengeState.WAIT_NEUTRAL else ch.prompt
            return out("CHALLENGE", hint, challenge=ChallengeOut(action=ch.action, expires_at=expires))
        break
    gate = liveness_gate(rt.mode, st.get("passive_verdict"), st.get("challenge_result"))
    if gate in (Gate.NEED_PASSIVE, Gate.NEED_CHALLENGE):   # defensive: never fall through unconcluded
        return out("CHECKING_LIVENESS", "Hold still")

    liveness_desc = _liveness_desc(st)
    if gate in (Gate.FAIL, Gate.UNCERTAIN):
        fail_reason = ch.fail_reason if (ch is not None and st.get("challenge_result") == "FAILED") else None
        d = decide(gate, MatchResult(MatchOutcome.UNKNOWN, None, None, None), False, False, fail_reason)
        return _finalize(db, rt, t, d, None, liveness_desc, box)

    # ---------------- identity (gate is PASS); needs good-quality frontal frames
    if not q.ok:
        return out("QUALITY_ISSUE", q.message)
    emb = rec.embed(aligned)
    res = match(emb, gallery, cfg.thresholds)
    st.setdefault("matches", []).append(res)
    vote = temporal_vote(st["matches"], cfg.temporal_frames)
    if vote is None:
        return out("DETECTING", "Identifying…")
    cand = vote.candidate if isinstance(vote.candidate, uuid.UUID) else None
    d = decide(gate, vote, in_roster=cand in rt.roster if cand else False, consent_active=cand in gallery if cand else False)
    return _finalize(db, rt, t, d, vote.s1, liveness_desc, box)


def _liveness_desc(st: dict) -> str:
    parts = []
    if "passive_verdict" in st:
        parts.append(f"PASSIVE:{st['passive_verdict']}({st.get('passive_mean', 0):.2f})")
    if "challenge" in st:
        ch: la.Challenge = st["challenge"]
        parts.append(f"ACTIVE:{st.get('challenge_result', 'PENDING')}({ch.action})")
    return "|".join(parts) or "NONE"


def _finalize(db: Session, rt: SessionRuntime, t: Track, d: Decision, score: float | None,
              liveness_desc: str, box: BoxOut) -> TrackOut:
    """Persist the decision. Session status and eligibility are re-checked under a row lock."""
    sess = db.scalars(select(AttendanceSession).where(AttendanceSession.id == rt.session_id).with_for_update(read=True)).first()
    if sess is None or sess.status != "ACTIVE":
        db.rollback()
        rt.status = "CLOSED"
        return TrackOut(track_id=t.track_id, box=box, status="DETECTING", message="Session closed")

    cand = d.candidate if isinstance(d.candidate, uuid.UUID) else None
    outcome, reason, status, review_reason = d.outcome, d.reason_code, d.track_status, d.review_reason
    label: str | None = None
    if d.mark_present and cand is not None:
        why_not = eligible_for_auto_mark(db, rt.session_id, cand)
        if why_not:
            outcome, reason, status, cand = "NOT_ELIGIBLE", why_not, "NOT_ELIGIBLE", None
            template_cache.invalidate_student(d.candidate)  # type: ignore[arg-type]
        else:
            created = insert_present_atomic(db, rt.session_id, cand, source="AI")
            if created is None:
                outcome, reason, status = "ALREADY_MARKED", "RECORD_EXISTS", "ALREADY_MARKED"
            label = rt.names.get(cand)

    # Keep candidate identity only where needed for review or as the verified subject.
    keep_candidate = outcome in ("VERIFIED", "ALREADY_MARKED", "AMBIGUOUS")
    ev = DecisionEvent(
        session_id=rt.session_id, transient_track_ref=t.track_id, outcome=outcome, reason_code=reason,
        candidate_id=cand if keep_candidate else None,
        score=round(score, 4) if (score is not None and keep_candidate) else None,
        liveness_result=liveness_desc, config_version=rt.config.version,
    )
    db.add(ev)
    db.flush()
    if review_reason:
        db.add(ReviewItem(decision_event_id=ev.id, session_id=rt.session_id, reason=review_reason))
    db.commit()
    rt.counts_at = 0.0

    messages = {
        "VERIFIED": "Marked present", "ALREADY_MARKED": "Already marked", "NOT_ELIGIBLE": "Not eligible for this session",
        "UNKNOWN": "Not recognised — please see the teacher", "REVIEW": "Sent to teacher review",
        "SPOOF_SUSPECTED": "Liveness check failed — please see the teacher",
    }
    t.state["final"] = {"status": status, "label": label, "message": messages.get(status), "decision_id": ev.id}
    return TrackOut(track_id=t.track_id, box=box, status=status, label=label, message=messages.get(status), decision_id=ev.id)


def existing_record(db: Session, session_id: uuid.UUID, student_id: uuid.UUID) -> AttendanceRecord | None:
    return db.scalars(select(AttendanceRecord).where(AttendanceRecord.session_id == session_id,
                                                     AttendanceRecord.student_id == student_id)).first()
