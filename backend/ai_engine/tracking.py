"""Greedy IoU tracker giving faces stable, short-lived track IDs across frames.

Track IDs are transient (``t-<n>``), never persisted as identity, and expire when a
face is not seen for ``max_age_s`` seconds — which also resets its liveness state.
"""
from __future__ import annotations

import itertools
from dataclasses import dataclass, field
from typing import Any

import numpy as np


def iou(a: np.ndarray, b: np.ndarray) -> float:
    ax1, ay1, aw, ah = a
    bx1, by1, bw, bh = b
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax1 + aw, bx1 + bw), min(ay1 + ah, by1 + bh)
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    union = aw * ah + bw * bh - inter
    return float(inter / union) if union > 0 else 0.0


@dataclass
class Track:
    track_id: str
    box: np.ndarray                 # x, y, w, h in pixels
    face_row: np.ndarray            # full YuNet row for alignment
    last_seen: float
    created: float
    hits: int = 1
    state: dict[str, Any] = field(default_factory=dict)  # per-track pipeline state


class IouTracker:
    def __init__(self, iou_threshold: float = 0.3, max_age_s: float = 1.5):
        self.iou_threshold = iou_threshold
        self.max_age_s = max_age_s
        self.tracks: dict[str, Track] = {}
        self._ids = itertools.count(1)

    def update(self, faces: np.ndarray, now: float) -> tuple[list[Track], list[Track]]:
        """Associate detections with tracks. Returns (visible_tracks, expired_tracks)."""
        expired = [t for t in self.tracks.values() if now - t.last_seen > self.max_age_s]
        for t in expired:
            del self.tracks[t.track_id]

        unmatched = list(range(len(faces)))
        pairs: list[tuple[float, str, int]] = []
        for tid, t in self.tracks.items():
            for i in unmatched:
                score = iou(t.box, faces[i][:4])
                if score >= self.iou_threshold:
                    pairs.append((score, tid, i))
        pairs.sort(reverse=True)

        used_t: set[str] = set()
        used_d: set[int] = set()
        visible: list[Track] = []
        for _, tid, i in pairs:
            if tid in used_t or i in used_d:
                continue
            t = self.tracks[tid]
            t.box, t.face_row, t.last_seen = faces[i][:4].copy(), faces[i].copy(), now
            t.hits += 1
            used_t.add(tid)
            used_d.add(i)
            visible.append(t)

        for i in unmatched:
            if i in used_d:
                continue
            tid = f"t-{next(self._ids)}"
            t = Track(tid, faces[i][:4].copy(), faces[i].copy(), now, now)
            self.tracks[tid] = t
            visible.append(t)
        return visible, expired
