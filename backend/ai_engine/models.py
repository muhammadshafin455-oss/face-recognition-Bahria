"""Model artifact locations, provenance and loading (YuNet, SFace, MediaPipe, passive SVM).

Nothing here falls back to random or fake predictions: a missing artifact makes the
corresponding component report ``ready=False`` with an explicit reason.
"""
from __future__ import annotations

import hashlib
import json
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from ai_engine.config import DETECTOR_MODEL, RECOGNIZER_MODEL


@dataclass(frozen=True)
class ModelSpec:
    key: str
    filename: str
    url: str
    license: str
    source: str
    min_bytes: int


MODEL_SPECS: dict[str, ModelSpec] = {
    "detector": ModelSpec(
        "detector", f"{DETECTOR_MODEL}.onnx",
        "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
        "MIT", "OpenCV Zoo — YuNet (Wu et al., 2023)", 100_000,
    ),
    "recognizer": ModelSpec(
        "recognizer", f"{RECOGNIZER_MODEL}.onnx",
        "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx",
        "Apache-2.0", "OpenCV Zoo — SFace (Zhong et al., 2021)", 1_000_000,
    ),
    "landmarker": ModelSpec(
        "landmarker", "face_landmarker.task",
        "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        "Apache-2.0", "Google MediaPipe Face Landmarker", 1_000_000,
    ),
}

PASSIVE_MODEL_FILE = "passive_lbp_svm.joblib"
PASSIVE_META_FILE = "passive_lbp_svm.json"


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def artifact_status(models_dir: Path, key: str) -> tuple[bool, str]:
    spec = MODEL_SPECS[key]
    p = models_dir / spec.filename
    if not p.exists():
        return False, f"Missing {spec.filename} — run `python scripts/download_models.py`"
    if p.stat().st_size < spec.min_bytes:
        return False, f"{spec.filename} looks truncated (Git LFS pointer?) — re-download"
    return True, spec.source


class Detector:
    """YuNet multi-face detector. Thread-safe via a lock (cv2 objects are stateful)."""

    def __init__(self, path: Path, score_threshold: float = 0.7, nms_threshold: float = 0.3, top_k: int = 50):
        self._det = cv2.FaceDetectorYN.create(str(path), "", (320, 320), score_threshold, nms_threshold, top_k)
        self._lock = threading.Lock()

    def detect(self, bgr: np.ndarray) -> np.ndarray:
        """Return an (N, 15) array: x, y, w, h, 5 landmarks (x, y), score."""
        h, w = bgr.shape[:2]
        with self._lock:
            self._det.setInputSize((w, h))
            _, faces = self._det.detect(bgr)
        return faces if faces is not None else np.zeros((0, 15), dtype=np.float32)


class Recognizer:
    """SFace embeddings (128-D). ``align_crop`` uses YuNet landmarks for alignment."""

    def __init__(self, path: Path):
        self._rec = cv2.FaceRecognizerSF.create(str(path), "")
        self._lock = threading.Lock()

    def align_crop(self, bgr: np.ndarray, face_row: np.ndarray) -> np.ndarray:
        with self._lock:
            return self._rec.alignCrop(bgr, face_row)

    def embed(self, aligned: np.ndarray) -> np.ndarray:
        with self._lock:
            feat = self._rec.feature(aligned)
        return np.asarray(feat, dtype=np.float32).reshape(-1)


def load_passive_meta(models_dir: Path) -> dict[str, Any] | None:
    p = models_dir / PASSIVE_META_FILE
    if not p.exists():
        return None
    return json.loads(p.read_text())
