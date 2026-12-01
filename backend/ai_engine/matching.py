"""Template building and open-set matching — the core identity decision.

This module is deliberately small, pure NumPy and free of I/O so students can read,
explain and unit-test it.

Definitions
-----------
* Every SFace embedding is L2-normalised, so cosine similarity == dot product.
* A student's *template* is the L2-normalised mean of their normalised enrollment
  embeddings (PRD §6.2).
* ``s1`` is the best similarity in the gallery, ``s2`` the runner-up.

Decision rule (thresholds are calibrated on held-out validation trials — the
defaults in ``ai_engine.config`` are NOT final values):

    if s1 < T_reject                 -> UNKNOWN    (nobody in the gallery is close)
    elif s1 < T_accept               -> REVIEW     (close-ish, but not confident)
    elif gallery has >= 2 and s1 - s2 < M -> REVIEW (two people look alike)
    else                             -> MATCH      (provisional; liveness + temporal
                                                    consistency still required)

Similarity is NOT a probability; the UI must call it a "similarity score".
"""
from __future__ import annotations

import enum
from dataclasses import dataclass
from typing import Hashable, Mapping

import numpy as np


class MatchOutcome(str, enum.Enum):
    MATCH = "MATCH"
    REVIEW_LOW_SCORE = "REVIEW_LOW_SCORE"
    REVIEW_AMBIGUOUS = "REVIEW_AMBIGUOUS"
    UNKNOWN = "UNKNOWN"
    EMPTY_GALLERY = "EMPTY_GALLERY"


@dataclass(frozen=True)
class MatchThresholds:
    t_reject: float
    t_accept: float
    margin: float

    def __post_init__(self) -> None:
        if not (-1.0 <= self.t_reject <= self.t_accept <= 1.0):
            raise ValueError("Require -1 <= T_reject <= T_accept <= 1")
        if not (0.0 <= self.margin <= 1.0):
            raise ValueError("Margin must be in [0, 1]")


@dataclass(frozen=True)
class MatchResult:
    outcome: MatchOutcome
    candidate: Hashable | None
    s1: float | None
    s2: float | None

    @property
    def margin(self) -> float | None:
        if self.s1 is None or self.s2 is None:
            return None
        return self.s1 - self.s2


def l2_normalize(v: np.ndarray, eps: float = 1e-10) -> np.ndarray:
    v = np.asarray(v, dtype=np.float32).reshape(-1)
    n = float(np.linalg.norm(v))
    if n < eps:
        raise ValueError("Cannot normalise a zero vector")
    return v / n


def build_template(embeddings: list[np.ndarray] | np.ndarray) -> np.ndarray:
    """Normalise each embedding, average, then normalise the mean again."""
    arr = np.asarray(embeddings, dtype=np.float32)
    if arr.ndim != 2 or arr.shape[0] == 0:
        raise ValueError("Need a non-empty 2-D array of embeddings")
    normed = np.stack([l2_normalize(e) for e in arr])
    return l2_normalize(normed.mean(axis=0))


def cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.dot(l2_normalize(a), l2_normalize(b)))


def match(probe: np.ndarray, gallery: Mapping[Hashable, np.ndarray], th: MatchThresholds) -> MatchResult:
    """Open-set identification of one probe embedding against a gallery of templates."""
    if not gallery:
        return MatchResult(MatchOutcome.EMPTY_GALLERY, None, None, None)

    keys = list(gallery.keys())
    mat = np.stack([np.asarray(gallery[k], dtype=np.float32).reshape(-1) for k in keys])
    p = l2_normalize(probe)
    if mat.shape[1] != p.shape[0]:
        raise ValueError(f"Dimension mismatch: probe {p.shape[0]} vs gallery {mat.shape[1]}")

    sims = mat @ p                         # templates are stored normalised
    order = np.argsort(-sims)
    best = int(order[0])
    s1 = float(sims[best])
    s2 = float(sims[order[1]]) if len(keys) > 1 else None
    cand = keys[best]

    if s1 < th.t_reject:
        return MatchResult(MatchOutcome.UNKNOWN, None, s1, s2)
    if s1 < th.t_accept:
        return MatchResult(MatchOutcome.REVIEW_LOW_SCORE, cand, s1, s2)
    # Margin check is not applicable to a one-person gallery.
    if s2 is not None and (s1 - s2) < th.margin:
        return MatchResult(MatchOutcome.REVIEW_AMBIGUOUS, cand, s1, s2)
    return MatchResult(MatchOutcome.MATCH, cand, s1, s2)


def temporal_vote(results: list[MatchResult], required: int) -> MatchResult | None:
    """Require ``required`` consecutive fresh MATCH results for the same candidate.

    Returns the final MatchResult when the window is full, else None (keep waiting).
    Any non-MATCH or a candidate change inside the window yields the "worst" result
    so the caller sends it to review instead of guessing.
    """
    if len(results) < required:
        return None
    window = results[-required:]
    if all(r.outcome is MatchOutcome.MATCH for r in window) and len({r.candidate for r in window}) == 1:
        s1s = [r.s1 for r in window if r.s1 is not None]
        return MatchResult(MatchOutcome.MATCH, window[-1].candidate, float(np.mean(s1s)), window[-1].s2)
    if all(r.outcome is MatchOutcome.UNKNOWN for r in window):
        return window[-1]
    # Mixed evidence: return the most informative non-match for review.
    for preferred in (MatchOutcome.REVIEW_AMBIGUOUS, MatchOutcome.REVIEW_LOW_SCORE, MatchOutcome.MATCH):
        for r in reversed(window):
            if r.outcome is preferred:
                if preferred is MatchOutcome.MATCH:
                    # Matches disagreed on identity
                    return MatchResult(MatchOutcome.REVIEW_AMBIGUOUS, r.candidate, r.s1, r.s2)
                return r
    return window[-1]
