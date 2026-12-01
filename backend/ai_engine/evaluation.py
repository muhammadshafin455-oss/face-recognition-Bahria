"""Evaluation metrics (PRD G1/G2, §5.10). Pure NumPy — reproducible and unit-tested.

Recognition (verification view)
  genuine scores  : similarity of a probe to its own identity's template
  impostor scores : similarity of a probe to another identity's template
  FAR(t) = fraction of impostor scores >= t        (false accepts)
  FRR(t) = fraction of genuine  scores <  t        (false rejects)
  EER    = point where FAR == FRR (linear interpolation over the sweep)

Presentation-attack detection (ISO/IEC 30107-3 terminology)
  APCER = fraction of attack presentations wrongly accepted as bona fide (per attack type)
  BPCER = fraction of bona fide presentations wrongly rejected as attacks
"""
from __future__ import annotations

from typing import Iterable

import numpy as np


def far_frr(genuine: np.ndarray, impostor: np.ndarray, thresholds: Iterable[float]) -> list[dict]:
    g, i = np.asarray(genuine, float), np.asarray(impostor, float)
    if g.size == 0 or i.size == 0:
        raise ValueError("Need both genuine and impostor scores")
    out = []
    for t in thresholds:
        out.append({"threshold": float(t), "far": float(np.mean(i >= t)), "frr": float(np.mean(g < t))})
    return out


def eer(genuine: np.ndarray, impostor: np.ndarray, steps: int = 1001) -> tuple[float, float]:
    """Return (eer, threshold)."""
    lo = float(min(np.min(genuine), np.min(impostor)))
    hi = float(max(np.max(genuine), np.max(impostor)))
    ts = np.linspace(lo, hi, steps)
    sweep = far_frr(genuine, impostor, ts)
    diffs = np.array([s["far"] - s["frr"] for s in sweep])
    idx = int(np.argmin(np.abs(diffs)))
    # interpolate between idx and neighbour where the sign changes
    j = idx + 1 if idx + 1 < len(sweep) and np.sign(diffs[idx]) != np.sign(diffs[idx + 1]) else idx
    a, b = sweep[idx], sweep[j]
    if j != idx and (diffs[idx] - diffs[j]) != 0:
        w = diffs[idx] / (diffs[idx] - diffs[j])
        e = (a["far"] + w * (b["far"] - a["far"]) + a["frr"] + w * (b["frr"] - a["frr"])) / 2
        t = a["threshold"] + w * (b["threshold"] - a["threshold"])
        return float(e), float(t)
    return float((a["far"] + a["frr"]) / 2), float(a["threshold"])


def roc_points(genuine: np.ndarray, impostor: np.ndarray, thresholds: Iterable[float]) -> list[dict]:
    return [{"threshold": s["threshold"], "far": s["far"], "tpr": 1.0 - s["frr"]} for s in far_frr(genuine, impostor, thresholds)]


def precision_recall_f1(tp: int, fp: int, fn: int) -> dict:
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    f = 2 * p * r / (p + r) if p + r else 0.0
    return {"precision": p, "recall": r, "f1": f}


def open_set_summary(decisions: list[tuple[str | None, str | None]]) -> dict:
    """decisions: list of (true_id or None for unknown person, predicted_id or None for rejected).

    Counts a correct identification only when predicted == true. A wrong non-None prediction
    is a misidentification (the dangerous error for attendance).
    """
    tp = fp = fn = unknown_trials = unknown_rejected = misid = 0
    for true, pred in decisions:
        if true is None:
            unknown_trials += 1
            if pred is None:
                unknown_rejected += 1
            else:
                fp += 1
                misid += 1
        else:
            if pred == true:
                tp += 1
            elif pred is None:
                fn += 1
            else:
                fp += 1
                fn += 1
                misid += 1
    return {**precision_recall_f1(tp, fp, fn), "tp": tp, "fp": fp, "fn": fn,
            "openSet": {"unknownTrials": unknown_trials, "unknownRejected": unknown_rejected, "misidentifications": misid}}


def apcer_bpcer(labels: list[str], attack_types: list[str | None], accepted_as_bonafide: list[bool]) -> dict:
    """labels: 'bonafide' | 'attack'; attack_types: e.g. 'print', 'replay' (None for bona fide)."""
    per_type: dict[str, list[bool]] = {}
    bona: list[bool] = []
    for lab, at, acc in zip(labels, attack_types, accepted_as_bonafide):
        if lab == "attack":
            per_type.setdefault(at or "unspecified", []).append(acc)
        else:
            bona.append(acc)
    apcer = {k: float(np.mean(v)) for k, v in per_type.items()}
    return {
        "apcerByAttack": apcer,
        "apcerMax": max(apcer.values()) if apcer else None,   # worst-case attack type
        "bpcer": float(1 - np.mean(bona)) if bona else None,
        "counts": {"bonafide": len(bona), **{f"attack_{k}": len(v) for k, v in per_type.items()}},
    }
