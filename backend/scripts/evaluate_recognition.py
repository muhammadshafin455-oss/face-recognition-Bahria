"""Offline recognition evaluation → JSON you can import into the AI Lab.

Layout (authorised, pseudonymised data only):

    DATA/
      enroll/<identity>/*.jpg        gallery images (>=10 per identity recommended)
      probe/<identity>/*.jpg         held-out probes of enrolled identities
      unknown/*.jpg                  probes of people NOT in the gallery (open-set)

    python scripts/evaluate_recognition.py --data DATA --split validation \
        --dataset-version classroom-v1 --out results/recognition-validation.json

Calibrate T_reject / T_accept / M on --split validation; report final numbers on a
separate --split test run with the thresholds fixed.
"""
from __future__ import annotations

import argparse
import json
import platform
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import cv2  # noqa: E402
import numpy as np  # noqa: E402

from ai_engine.config import DEFAULT_UNVALIDATED, MODEL_VERSION  # noqa: E402
from ai_engine.evaluation import eer, far_frr, open_set_summary, roc_points  # noqa: E402
from ai_engine.matching import MatchOutcome, MatchThresholds, build_template, l2_normalize, match  # noqa: E402
from ai_engine.models import MODEL_SPECS, Detector, Recognizer  # noqa: E402
from app.core.config import BACKEND_DIR  # noqa: E402

EXTS = {".jpg", ".jpeg", ".png"}


def embed_dir(det: Detector, rec: Recognizer, folder: Path, latencies: list[float]) -> list[np.ndarray]:
    out = []
    for p in sorted(folder.iterdir()):
        if p.suffix.lower() not in EXTS:
            continue
        img = cv2.imread(str(p))
        if img is None:
            continue
        t0 = time.perf_counter()
        faces = det.detect(img)
        if len(faces) != 1:
            continue
        out.append(l2_normalize(rec.embed(rec.align_crop(img, faces[0]))))
        latencies.append((time.perf_counter() - t0) * 1000)
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", type=Path, required=True)
    ap.add_argument("--split", choices=["validation", "test"], required=True)
    ap.add_argument("--dataset-version", required=True)
    ap.add_argument("--t-reject", type=float, default=DEFAULT_UNVALIDATED.thresholds.t_reject)
    ap.add_argument("--t-accept", type=float, default=DEFAULT_UNVALIDATED.thresholds.t_accept)
    ap.add_argument("--margin", type=float, default=DEFAULT_UNVALIDATED.thresholds.margin)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()

    md = BACKEND_DIR / "models"
    det, rec = Detector(md / MODEL_SPECS["detector"].filename), Recognizer(md / MODEL_SPECS["recognizer"].filename)
    lat: list[float] = []

    gallery = {}
    for ident in sorted((args.data / "enroll").iterdir()):
        if ident.is_dir():
            embs = embed_dir(det, rec, ident, lat)
            if embs:
                gallery[ident.name] = build_template(embs)
    genuine, impostor, decisions = [], [], []
    th = MatchThresholds(args.t_reject, args.t_accept, args.margin)
    for ident in sorted((args.data / "probe").iterdir()):
        if not ident.is_dir() or ident.name not in gallery:
            continue
        for e in embed_dir(det, rec, ident, lat):
            for gid, tpl in gallery.items():
                (genuine if gid == ident.name else impostor).append(float(np.dot(e, tpl)))
            r = match(e, gallery, th)
            decisions.append((ident.name, r.candidate if r.outcome is MatchOutcome.MATCH else None))
    unknown_dir = args.data / "unknown"
    if unknown_dir.exists():
        for e in embed_dir(det, rec, unknown_dir, lat):
            impostor.extend(float(np.dot(e, t)) for t in gallery.values())
            r = match(e, gallery, th)
            decisions.append((None, r.candidate if r.outcome is MatchOutcome.MATCH else None))

    g, i = np.array(genuine), np.array(impostor)
    ts = np.round(np.arange(0.0, 0.8001, 0.02), 3)
    e, et = eer(g, i)
    results = {
        "thresholdSweep": far_frr(g, i, ts), "roc": roc_points(g, i, ts), "eer": e, "eerThreshold": et,
        **open_set_summary(decisions),
        "thresholds": {"tReject": args.t_reject, "tAccept": args.t_accept, "margin": args.margin},
        "sampleCounts": {"identities": len(gallery), "genuineTrials": int(g.size), "impostorTrials": int(i.size),
                         "probeDecisions": len(decisions)},
        "latencyMs": {"p50": float(np.percentile(lat, 50)), "p95": float(np.percentile(lat, 95))} if lat else None,
        "limitations": "Small classroom sample; results do not generalise beyond these conditions.",
    }
    payload = {"name": f"Recognition {args.split} — {args.dataset_version}", "kind": "RECOGNITION",
               "datasetVersion": args.dataset_version, "split": args.split, "modelVersion": MODEL_VERSION,
               "hardware": f"{platform.processor() or platform.machine()} / {platform.system()}", "isSynthetic": False,
               "results": results}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(payload, indent=2))
    print(f"EER={e:.4f} at t={et:.3f}; wrote {args.out} (import it in AI Lab › Experiment History)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
