"""Engine registry (lazy model loading + readiness) and the decrypted-template cache.

Decrypted templates live only in this process's memory on the classroom laptop.
The cache is invalidated on consent withdrawal, enrollment, deletion and expiry.
"""
from __future__ import annotations

import logging
import threading
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

import numpy as np

from ai_engine.models import (
    MODEL_SPECS,
    PASSIVE_META_FILE,
    PASSIVE_MODEL_FILE,
    Detector,
    Recognizer,
    artifact_status,
)

log = logging.getLogger("smartattend.engine")


@dataclass
class Component:
    name: str
    ready: bool
    detail: str
    version: str | None = None


class EngineRegistry:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.models_dir: Path | None = None
        self.detector: Detector | None = None
        self.recognizer: Recognizer | None = None
        self.landmarker = None
        self.passive = None
        self.errors: dict[str, str] = {}

    def configure(self, models_dir: Path) -> None:
        self.models_dir = models_dir
        self.load()

    def load(self) -> None:
        """(Re)load every artifact that is present. Failures are recorded, not hidden."""
        assert self.models_dir is not None
        with self._lock:
            self.errors.clear()
            md = self.models_dir
            ok, msg = artifact_status(md, "detector")
            self.detector = None
            if ok:
                try:
                    self.detector = Detector(md / MODEL_SPECS["detector"].filename)
                except Exception as e:  # noqa: BLE001 - surface any load failure
                    self.errors["detector"] = f"Failed to load YuNet: {e}"
            else:
                self.errors["detector"] = msg

            ok, msg = artifact_status(md, "recognizer")
            self.recognizer = None
            if ok:
                try:
                    self.recognizer = Recognizer(md / MODEL_SPECS["recognizer"].filename)
                except Exception as e:  # noqa: BLE001
                    self.errors["recognizer"] = f"Failed to load SFace: {e}"
            else:
                self.errors["recognizer"] = msg

            ok, msg = artifact_status(md, "landmarker")
            self.landmarker = None
            if ok:
                try:
                    from ai_engine.liveness_active import LandmarkExtractor

                    self.landmarker = LandmarkExtractor(md / MODEL_SPECS["landmarker"].filename)
                except Exception as e:  # noqa: BLE001
                    self.errors["landmarker"] = f"Failed to load MediaPipe Face Landmarker: {e}"
            else:
                self.errors["landmarker"] = msg

            self.passive = None
            mp, meta = md / PASSIVE_MODEL_FILE, md / PASSIVE_META_FILE
            if mp.exists() and meta.exists():
                try:
                    from ai_engine.liveness_passive import PassiveClassifier

                    self.passive = PassiveClassifier(mp, meta)
                except Exception as e:  # noqa: BLE001
                    self.errors["passive"] = f"Failed to load passive classifier: {e}"
            else:
                self.errors["passive"] = ("Passive LBP+SVM classifier not trained yet — "
                                          "run scripts/train_passive.py on authorised genuine/spoof data")

    # ---------------------------------------------------------------- readiness
    @property
    def recognition_ready(self) -> bool:
        return self.detector is not None and self.recognizer is not None

    def available_modes(self) -> list[str]:
        modes: list[str] = []
        if not self.recognition_ready:
            return modes
        if self.landmarker is not None:
            modes.append("ACTIVE")
        if self.passive is not None:
            modes.append("PASSIVE")
            if self.landmarker is not None:
                modes += ["HYBRID", "STRICT"]
        return modes

    def components(self) -> list[Component]:
        def comp(name: str, key: str, obj, version: str | None) -> Component:
            return Component(name, obj is not None, "Loaded" if obj is not None else self.errors.get(key, "Not loaded"),
                             version if obj is not None else None)

        return [
            comp("Face detector (YuNet)", "detector", self.detector, MODEL_SPECS["detector"].filename),
            comp("Face recognizer (SFace)", "recognizer", self.recognizer, MODEL_SPECS["recognizer"].filename),
            comp("Active liveness (MediaPipe)", "landmarker", self.landmarker, MODEL_SPECS["landmarker"].filename),
            comp("Passive liveness (LBP + SVM)", "passive", self.passive,
                 getattr(self.passive, "version", None)),
        ]


engine = EngineRegistry()


# ------------------------------------------------------------------ template cache
@dataclass(frozen=True)
class CachedTemplate:
    vector: np.ndarray
    expires_at: datetime


TemplateLoader = Callable[[], dict[uuid.UUID, CachedTemplate]]


class TemplateCache:
    """Gallery of decrypted templates for students with active consent + active template."""

    def __init__(self, ttl_s: float = 600.0) -> None:
        self._lock = threading.Lock()
        self._data: dict[uuid.UUID, CachedTemplate] | None = None
        self._loaded_at = 0.0
        self._ttl = ttl_s
        self._loader: TemplateLoader | None = None

    def set_loader(self, loader: TemplateLoader) -> None:
        self._loader = loader
        self.invalidate_all()

    def gallery(self) -> dict[uuid.UUID, np.ndarray]:
        with self._lock:
            if self._data is None or time.monotonic() - self._loaded_at > self._ttl:
                if self._loader is None:
                    raise RuntimeError("Template loader not configured")
                self._data = self._loader()
                self._loaded_at = time.monotonic()
            now = datetime.now(timezone.utc)
            # Drop expired templates without waiting for the TTL.
            return {sid: t.vector for sid, t in self._data.items() if t.expires_at > now}

    def invalidate_student(self, student_id: uuid.UUID) -> None:
        with self._lock:
            if self._data is not None:
                self._data.pop(student_id, None)
            self._data = None   # force a reload from the source of truth

    def invalidate_all(self) -> None:
        with self._lock:
            self._data = None


template_cache = TemplateCache()
