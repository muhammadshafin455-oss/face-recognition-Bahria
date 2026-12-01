"""Download pretrained model artifacts into backend/models/ and record their SHA-256.

    python scripts/download_models.py

YuNet (MIT) and SFace (Apache-2.0) come from the OpenCV Zoo; the Face Landmarker
(Apache-2.0) from Google MediaPipe. Check the licences before redistributing.
The passive liveness SVM is NOT downloaded — train it with scripts/train_passive.py.
"""
from __future__ import annotations

import json
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from ai_engine.models import MODEL_SPECS, sha256_file  # noqa: E402
from app.core.config import BACKEND_DIR  # noqa: E402

MODELS = BACKEND_DIR / "models"


def main() -> int:
    MODELS.mkdir(exist_ok=True)
    manifest = {}
    failed = False
    for spec in MODEL_SPECS.values():
        dest = MODELS / spec.filename
        if dest.exists() and dest.stat().st_size >= spec.min_bytes:
            print(f"✓ {spec.filename} already present")
        else:
            print(f"↓ {spec.filename} from {spec.url}")
            tmp = dest.with_suffix(dest.suffix + ".part")
            try:
                req = urllib.request.Request(spec.url, headers={"User-Agent": "smartattend-model-fetch/1.0"})
                with urllib.request.urlopen(req, timeout=120) as r, tmp.open("wb") as f:
                    while chunk := r.read(1 << 16):
                        f.write(chunk)
            except Exception as e:  # noqa: BLE001
                print(f"✗ download failed: {e}")
                tmp.unlink(missing_ok=True)
                failed = True
                continue
            if tmp.stat().st_size < spec.min_bytes:
                print(f"✗ {spec.filename} is only {tmp.stat().st_size} bytes (Git LFS pointer?)")
                tmp.unlink()
                failed = True
                continue
            tmp.rename(dest)
        manifest[spec.key] = {"file": spec.filename, "sha256": sha256_file(dest), "source": spec.source,
                              "license": spec.license, "url": spec.url}
    (MODELS / "manifest.json").write_text(json.dumps(manifest, indent=2))
    print("Wrote models/manifest.json")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
