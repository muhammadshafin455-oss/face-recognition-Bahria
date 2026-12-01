"""Face quality gates (PRD §6.1). A quality rejection is NOT spoof evidence."""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from ai_engine.config import QualityThresholds


@dataclass(frozen=True)
class QualityReport:
    ok: bool
    reason: str | None           # machine code, e.g. TOO_SMALL
    message: str | None          # human guidance
    metrics: dict[str, float]


def yaw_ratio_from_5pts(landmarks: np.ndarray) -> float:
    """Signed horizontal nose offset from the eye midpoint, divided by inter-ocular distance.

    YuNet landmark order: right eye, left eye, nose tip, right mouth corner, left mouth corner
    (from the subject's perspective, as they appear in the image: index 0 is image-left).
    ~0 for a frontal face; magnitude grows as the head turns.
    """
    re, le, nose = landmarks[0], landmarks[1], landmarks[2]
    iod = float(np.linalg.norm(le - re))
    if iod < 1e-6:
        return 0.0
    mid = (re + le) / 2.0
    return float((nose[0] - mid[0]) / iod)


def assess(gray_crop: np.ndarray, box_wh: tuple[float, float], landmarks5: np.ndarray, det_score: float,
           th: QualityThresholds, allow_pose: bool = False) -> QualityReport:
    """``allow_pose`` skips the frontal-pose gate (used while a head-turn challenge runs)."""
    w, h = box_wh
    size = float(min(w, h))
    blur = float(cv2.Laplacian(gray_crop, cv2.CV_64F).var()) if gray_crop.size else 0.0
    bright = float(gray_crop.mean()) if gray_crop.size else 0.0
    yaw = yaw_ratio_from_5pts(landmarks5)
    m = {"faceSize": size, "blur": blur, "brightness": bright, "yaw": yaw, "detScore": float(det_score)}

    if det_score < th.min_det_score:
        return QualityReport(False, "LOW_DETECTION_SCORE", "Face partly hidden — remove obstructions", m)
    if size < th.min_face_px:
        return QualityReport(False, "TOO_SMALL", "Move closer to the camera", m)
    if bright < th.min_brightness:
        return QualityReport(False, "TOO_DARK", "Too dark — face the light", m)
    if bright > th.max_brightness:
        return QualityReport(False, "TOO_BRIGHT", "Too bright — avoid direct light", m)
    if blur < th.min_blur_var:
        return QualityReport(False, "BLURRY", "Hold still", m)
    if not allow_pose and abs(yaw) > th.max_yaw_ratio:
        return QualityReport(False, "POSE", "Look at the camera", m)
    return QualityReport(True, None, None, m)
