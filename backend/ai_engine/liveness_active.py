"""Active liveness: randomised challenge–response using MediaPipe face landmarks (PRD §6.3).

The challenge is bound to one track in one session. It passes only if we observe
the full transition  NEUTRAL -> ACTION -> NEUTRAL  inside the time window:

* BLINK       eyes open -> eyes closed (EAR < ear_closed) -> eyes open again
* TURN_LEFT   facing camera -> head turned to the student's left -> back to centre
* TURN_RIGHT  facing camera -> head turned to the student's right -> back to centre

A replayed photo cannot blink or turn on request; a replayed *video* is unlikely to
perform the randomly chosen action at the right moment. This is not foolproof —
results must be measured (APCER/BPCER) and a manual alternative is always offered.
"""
from __future__ import annotations

import enum
import secrets
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from ai_engine.config import LivenessPolicy

# MediaPipe Face Mesh landmark indices (478-point topology).
LEFT_EYE = (33, 160, 158, 133, 153, 144)     # p1..p6 for EAR (image-left eye)
RIGHT_EYE = (362, 385, 387, 263, 373, 380)
NOSE_TIP = 1
CHEEK_IMG_LEFT = 234
CHEEK_IMG_RIGHT = 454

PROMPTS = {
    "BLINK": "Blink slowly",
    "TURN_LEFT": "Turn your head toward your LEFT shoulder, then back",
    "TURN_RIGHT": "Turn your head toward your RIGHT shoulder, then back",
}


def eye_aspect_ratio(pts: np.ndarray, idx: tuple[int, ...]) -> float:
    """Soukupová & Čech (2016): (|p2-p6| + |p3-p5|) / (2|p1-p4|)."""
    p1, p2, p3, p4, p5, p6 = (pts[i] for i in idx)
    horiz = np.linalg.norm(p1 - p4)
    if horiz < 1e-6:
        return 0.0
    return float((np.linalg.norm(p2 - p6) + np.linalg.norm(p3 - p5)) / (2.0 * horiz))


def head_yaw(pts: np.ndarray) -> float:
    """Nose position between the cheeks, centred on 0, in [-0.5, 0.5].

    Frames are un-mirrored camera images. When the student turns to *their* left,
    their nose moves toward the image's right side, so yaw becomes positive.
    """
    l, r, n = pts[CHEEK_IMG_LEFT][0], pts[CHEEK_IMG_RIGHT][0], pts[NOSE_TIP][0]
    width = r - l
    if abs(width) < 1e-6:
        return 0.0
    return float((n - l) / width - 0.5)


@dataclass(frozen=True)
class FaceSignals:
    ear: float      # mean eye aspect ratio
    yaw: float      # see head_yaw


def signals_from_landmarks(pts: np.ndarray) -> FaceSignals:
    ear = (eye_aspect_ratio(pts, LEFT_EYE) + eye_aspect_ratio(pts, RIGHT_EYE)) / 2.0
    return FaceSignals(ear=ear, yaw=head_yaw(pts))


class ChallengeState(str, enum.Enum):
    WAIT_NEUTRAL = "WAIT_NEUTRAL"
    WAIT_ACTION = "WAIT_ACTION"
    WAIT_RETURN = "WAIT_RETURN"
    PASSED = "PASSED"
    FAILED = "FAILED"


@dataclass
class Challenge:
    action: str
    track_id: str
    session_id: str
    started_at: float
    expires_at: float
    state: ChallengeState = ChallengeState.WAIT_NEUTRAL
    observations: int = 0
    fail_reason: str | None = None
    wrong_direction_seen: bool = False
    history: list[FaceSignals] = field(default_factory=list)

    @property
    def prompt(self) -> str:
        return PROMPTS[self.action]

    @property
    def done(self) -> bool:
        return self.state in (ChallengeState.PASSED, ChallengeState.FAILED)


def new_challenge(track_id: str, session_id: str, now: float, policy: LivenessPolicy) -> Challenge:
    action = secrets.choice(list(policy.actions))   # unpredictable to an attacker
    return Challenge(action, track_id, session_id, now, now + policy.challenge_timeout_s)


def _is_neutral(s: FaceSignals, p: LivenessPolicy) -> bool:
    return s.ear >= p.ear_open and abs(s.yaw) <= p.yaw_neutral


def step(ch: Challenge, sig: FaceSignals | None, now: float, policy: LivenessPolicy,
         track_id: str, session_id: str) -> Challenge:
    """Advance the challenge state machine with one fresh observation."""
    if ch.done:
        return ch
    if track_id != ch.track_id or session_id != ch.session_id:
        ch.state, ch.fail_reason = ChallengeState.FAILED, "CHALLENGE_BINDING_MISMATCH"
        return ch
    if now > ch.expires_at:
        ch.state = ChallengeState.FAILED
        ch.fail_reason = "WRONG_DIRECTION_TIMEOUT" if ch.wrong_direction_seen else "CHALLENGE_TIMEOUT"
        return ch
    if sig is None:
        return ch   # landmarks not found this frame; keep waiting until timeout
    ch.observations += 1
    ch.history.append(sig)

    if ch.state is ChallengeState.WAIT_NEUTRAL:
        if _is_neutral(sig, policy):
            ch.state = ChallengeState.WAIT_ACTION
        return ch

    if ch.state is ChallengeState.WAIT_ACTION:
        if ch.action == "BLINK":
            if sig.ear < policy.ear_closed:
                ch.state = ChallengeState.WAIT_RETURN
            return ch
        wanted = 1.0 if ch.action == "TURN_LEFT" else -1.0   # sign of yaw we expect
        if sig.yaw * wanted > policy.yaw_turn:
            ch.state = ChallengeState.WAIT_RETURN
        elif sig.yaw * -wanted > policy.yaw_turn:
            # A turn the wrong way is NOT accepted, but it is not an instant fail either:
            # people mix up left/right on a mirrored preview. Only the requested direction
            # passes, and the timeout still applies.
            ch.wrong_direction_seen = True
        return ch

    if ch.state is ChallengeState.WAIT_RETURN:
        if ch.action == "BLINK" and sig.ear >= policy.ear_open:
            ch.state = ChallengeState.PASSED
        elif ch.action.startswith("TURN") and abs(sig.yaw) <= policy.yaw_neutral:
            ch.state = ChallengeState.PASSED
        return ch
    return ch


class LandmarkExtractor:
    """Thin wrapper over the MediaPipe Tasks FaceLandmarker (IMAGE mode)."""

    def __init__(self, model_path: Path):
        import mediapipe as mp  # imported lazily: optional heavy dependency
        from mediapipe.tasks import python as mp_python
        from mediapipe.tasks.python import vision

        self._mp = mp
        opts = vision.FaceLandmarkerOptions(
            base_options=mp_python.BaseOptions(model_asset_path=str(model_path)),
            running_mode=vision.RunningMode.IMAGE,
            num_faces=1,
        )
        self._lm = vision.FaceLandmarker.create_from_options(opts)
        import threading

        self._lock = threading.Lock()

    def signals(self, bgr_crop: np.ndarray) -> FaceSignals | None:
        import cv2

        if bgr_crop.size == 0:
            return None
        rgb = cv2.cvtColor(bgr_crop, cv2.COLOR_BGR2RGB)
        image = self._mp.Image(image_format=self._mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb))
        with self._lock:
            res = self._lm.detect(image)
        if not res.face_landmarks:
            return None
        h, w = bgr_crop.shape[:2]
        pts = np.array([[p.x * w, p.y * h] for p in res.face_landmarks[0]], dtype=np.float32)
        return signals_from_landmarks(pts)
