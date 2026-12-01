"""Passive liveness: LBP texture histograms + SVM (PRD §6.3).

Printed photos and screens re-capture a face through paper / pixels, which changes
fine texture (moiré, print dots, reduced micro-detail). Uniform LBP histograms over
a grid of cells summarise that texture; an RBF SVM separates genuine vs spoof.

The model is NOT pretrained: train it with ``scripts/train_passive.py`` on your own
authorised genuine/spoof captures. Split by *subject and presentation* (never put
adjacent frames of the same clip in both train and test). If the artifact is missing
the component reports not-ready — it never emits random predictions.
"""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from pathlib import Path

import cv2
import numpy as np

CROP_SIZE = 112  # SFace alignCrop output size — keeps preprocessing consistent


@dataclass(frozen=True)
class LbpParams:
    radii: tuple[int, ...] = (1, 2)
    points_per_radius: int = 8
    grid: int = 4             # grid x grid cells
    color_space: str = "YCrCb"

    def to_json(self) -> dict:
        d = asdict(self)
        d["radii"] = list(self.radii)
        return d


def _uniform_lbp(gray: np.ndarray, p: int, r: int) -> np.ndarray:
    from skimage.feature import local_binary_pattern

    return local_binary_pattern(gray, p, r, method="uniform")


def lbp_features(aligned_bgr: np.ndarray, params: LbpParams = LbpParams()) -> np.ndarray:
    """Concatenated, L1-normalised uniform-LBP histograms per channel, radius and grid cell."""
    img = cv2.resize(aligned_bgr, (CROP_SIZE, CROP_SIZE), interpolation=cv2.INTER_AREA)
    conv = cv2.cvtColor(img, cv2.COLOR_BGR2YCrCb) if params.color_space == "YCrCb" else img
    feats: list[np.ndarray] = []
    cell = CROP_SIZE // params.grid
    for ch in range(conv.shape[2]):
        channel = conv[:, :, ch]
        for r in params.radii:
            codes = _uniform_lbp(channel, params.points_per_radius, r)
            n_bins = params.points_per_radius + 2
            for gy in range(params.grid):
                for gx in range(params.grid):
                    block = codes[gy * cell:(gy + 1) * cell, gx * cell:(gx + 1) * cell]
                    hist, _ = np.histogram(block, bins=n_bins, range=(0, n_bins))
                    hist = hist.astype(np.float32)
                    hist /= hist.sum() + 1e-7
                    feats.append(hist)
    return np.concatenate(feats)


class PassiveClassifier:
    """Loads the trained SVM pipeline. ``spoof_probability`` returns P(spoof) in [0, 1]."""

    def __init__(self, model_path: Path, meta_path: Path):
        import joblib

        self.pipeline = joblib.load(model_path)
        self.meta = json.loads(meta_path.read_text())
        self.params = LbpParams(**{**self.meta["lbp_params"], "radii": tuple(self.meta["lbp_params"]["radii"])})
        classes = list(self.pipeline.classes_)
        if "spoof" not in classes:
            raise ValueError("Passive model must be trained with labels 'genuine' and 'spoof'")
        self._spoof_idx = classes.index("spoof")

    @property
    def version(self) -> str:
        return str(self.meta.get("version", "unknown"))

    def spoof_probability(self, aligned_bgr: np.ndarray) -> float:
        f = lbp_features(aligned_bgr, self.params).reshape(1, -1)
        return float(self.pipeline.predict_proba(f)[0, self._spoof_idx])


def classify(mean_spoof_prob: float, spoof_thr: float, genuine_thr: float) -> str:
    """Three-way passive decision: SPOOF / GENUINE / UNCERTAIN."""
    if mean_spoof_prob >= spoof_thr:
        return "SPOOF"
    if mean_spoof_prob <= genuine_thr:
        return "GENUINE"
    return "UNCERTAIN"
