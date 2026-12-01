"""Engine configuration objects.

IMPORTANT: ``DEFAULT_UNVALIDATED`` is a *development starting point only*.
0.363 is the cosine threshold OpenCV reports for SFace on LFW; it is not calibrated
for this classroom, camera or population. Final T_reject / T_accept / M and the
liveness thresholds must be chosen from held-out validation trials and published
through the AI Lab with a validation run reference (PRD §5.10, §6.2).
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any

from ai_engine.matching import MatchThresholds

DETECTOR_MODEL = "face_detection_yunet_2023mar"
RECOGNIZER_MODEL = "face_recognition_sface_2021dec"
EMBEDDING_DIM = 128
MODEL_VERSION = f"{RECOGNIZER_MODEL}/l2mean-v1"


@dataclass(frozen=True)
class QualityThresholds:
    min_face_px: int = 80              # shorter side of the face box, in pixels
    min_blur_var: float = 60.0         # variance of Laplacian on the aligned crop
    min_brightness: float = 50.0       # mean grey level 0..255
    max_brightness: float = 215.0
    max_yaw_ratio: float = 0.35        # |nose offset| / inter-ocular distance (frontalness)
    min_det_score: float = 0.85


@dataclass(frozen=True)
class LivenessPolicy:
    # Passive LBP+SVM: probability of "spoof" from the classifier
    passive_spoof_threshold: float = 0.70    # >= -> spoof suspected
    passive_genuine_threshold: float = 0.30  # <= -> genuine; in between -> uncertain
    passive_frames: int = 3                  # average over this many fresh frames
    # Active challenge
    challenge_timeout_s: float = 7.0
    ear_closed: float = 0.19                 # eye-aspect-ratio below -> eyes closed
    ear_open: float = 0.24                   # above -> eyes open (hysteresis)
    yaw_turn: float = 0.12                   # |normalised nose offset| beyond -> turned
    yaw_neutral: float = 0.06                # within -> facing camera
    actions: tuple[str, ...] = ("BLINK", "TURN_LEFT", "TURN_RIGHT")

    def to_json(self) -> dict[str, Any]:
        d = asdict(self)
        d["actions"] = list(self.actions)
        return d

    @classmethod
    def from_json(cls, d: dict[str, Any] | None) -> "LivenessPolicy":
        if not d:
            return cls()
        known = {k: v for k, v in d.items() if k in cls.__dataclass_fields__}
        if "actions" in known:
            known["actions"] = tuple(known["actions"])
        return cls(**known)


@dataclass(frozen=True)
class EngineConfig:
    version: str
    validated: bool
    thresholds: MatchThresholds
    temporal_frames: int = 3
    liveness: LivenessPolicy = field(default_factory=LivenessPolicy)
    quality: QualityThresholds = field(default_factory=QualityThresholds)

    def summary(self) -> dict[str, Any]:
        return {
            "version": self.version,
            "validated": self.validated,
            "tReject": self.thresholds.t_reject,
            "tAccept": self.thresholds.t_accept,
            "margin": self.thresholds.margin,
            "temporalFrames": self.temporal_frames,
            "livenessPolicy": self.liveness.to_json(),
        }


DEFAULT_UNVALIDATED = EngineConfig(
    version="default-unvalidated",
    validated=False,
    thresholds=MatchThresholds(t_reject=0.28, t_accept=0.363, margin=0.06),
    temporal_frames=3,
)
