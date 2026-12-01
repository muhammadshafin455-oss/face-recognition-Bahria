"""Train the passive (LBP + SVM) liveness classifier on AUTHORISED data.

Expected layout (images, any of jpg/png):

    DATA/
      genuine/<subject_id>/<presentation_id>/*.jpg
      spoof/<attack_type>/<subject_id>/<presentation_id>/*.jpg     (attack_type: print, replay, ...)

Faces are detected with YuNet and aligned with SFace's alignCrop so preprocessing
matches the live pipeline exactly. Splitting is done **by subject** (GroupShuffleSplit),
so frames from the same person/presentation never appear in both train and test.

    python scripts/train_passive.py --data /path/to/DATA --version passive-v1
Outputs models/passive_lbp_svm.joblib + .json (provenance, params, held-out metrics).
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import cv2  # noqa: E402
import joblib  # noqa: E402
import numpy as np  # noqa: E402
from sklearn.model_selection import GridSearchCV, GroupKFold, GroupShuffleSplit  # noqa: E402
from sklearn.pipeline import make_pipeline  # noqa: E402
from sklearn.preprocessing import StandardScaler  # noqa: E402
from sklearn.svm import SVC  # noqa: E402

from ai_engine.evaluation import apcer_bpcer  # noqa: E402
from ai_engine.liveness_passive import LbpParams, lbp_features  # noqa: E402
from ai_engine.models import MODEL_SPECS, PASSIVE_META_FILE, PASSIVE_MODEL_FILE, Detector, Recognizer  # noqa: E402
from app.core.config import BACKEND_DIR  # noqa: E402

MODELS = BACKEND_DIR / "models"
EXTS = {".jpg", ".jpeg", ".png"}


def collect(data: Path):
    items = []   # (path, label, attack_type, subject)
    for p in (data / "genuine").rglob("*"):
        if p.suffix.lower() in EXTS:
            subject = p.relative_to(data / "genuine").parts[0]
            items.append((p, "genuine", None, subject))
    for p in (data / "spoof").rglob("*"):
        if p.suffix.lower() in EXTS:
            parts = p.relative_to(data / "spoof").parts
            items.append((p, "spoof", parts[0], parts[1] if len(parts) > 2 else "unknown"))
    return items


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", type=Path, required=True)
    ap.add_argument("--version", required=True)
    ap.add_argument("--test-size", type=float, default=0.25)
    args = ap.parse_args()

    det = Detector(MODELS / MODEL_SPECS["detector"].filename)
    rec = Recognizer(MODELS / MODEL_SPECS["recognizer"].filename)
    params = LbpParams()

    X, y, groups, attack = [], [], [], []
    skipped = 0
    for path, label, at, subject in collect(args.data):
        img = cv2.imread(str(path))
        if img is None:
            skipped += 1
            continue
        faces = det.detect(img)
        if len(faces) != 1:
            skipped += 1
            continue
        X.append(lbp_features(rec.align_crop(img, faces[0]), params))
        y.append(label)
        groups.append(subject)
        attack.append(at)
    if len(set(y)) < 2:
        print("Need both genuine and spoof samples.")
        return 1
    X, y, groups = np.array(X), np.array(y), np.array(groups)
    print(f"samples={len(y)} genuine={int((y == 'genuine').sum())} spoof={int((y == 'spoof').sum())} skipped={skipped} subjects={len(set(groups))}")

    tr, te = next(GroupShuffleSplit(n_splits=1, test_size=args.test_size, random_state=7).split(X, y, groups))
    pipe = make_pipeline(StandardScaler(), SVC(kernel="rbf", probability=True, class_weight="balanced", random_state=7))
    n_groups = len(set(groups[tr]))
    search = GridSearchCV(pipe, {"svc__C": [0.5, 2, 8, 32], "svc__gamma": ["scale", 0.001, 0.01]},
                          cv=GroupKFold(n_splits=min(5, n_groups)), scoring="balanced_accuracy", n_jobs=-1)
    search.fit(X[tr], y[tr], groups=groups[tr])
    model = search.best_estimator_

    spoof_idx = list(model.classes_).index("spoof")
    p_spoof = model.predict_proba(X[te])[:, spoof_idx]
    accepted = (p_spoof < 0.5).tolist()     # report at 0.5; calibrate deployment thresholds on validation data
    metrics = apcer_bpcer(["attack" if v == "spoof" else "bonafide" for v in y[te]],
                          [attack[i] for i in te], accepted)

    MODELS.mkdir(exist_ok=True)
    joblib.dump(model, MODELS / PASSIVE_MODEL_FILE)
    meta = {
        "version": args.version, "trained_at": datetime.now(timezone.utc).isoformat(), "lbp_params": params.to_json(),
        "best_params": search.best_params_, "cv_balanced_accuracy": float(search.best_score_),
        "split": "GroupShuffleSplit by subject", "test_metrics_at_0.5": metrics,
        "n_train": int(len(tr)), "n_test": int(len(te)), "dataset": str(args.data.name),
    }
    (MODELS / PASSIVE_META_FILE).write_text(json.dumps(meta, indent=2))
    print(json.dumps(meta, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
