# Model artifacts (not committed)

| File | Purpose | Source / licence | How to get it |
|---|---|---|---|
| `face_detection_yunet_2023mar.onnx` | Multi-face detection + 5 landmarks | OpenCV Zoo, MIT | `python scripts/download_models.py` |
| `face_recognition_sface_2021dec.onnx` | 128-D face embeddings | OpenCV Zoo, Apache-2.0 | `python scripts/download_models.py` |
| `face_landmarker.task` | 478 landmarks for blink / head-turn challenge | Google MediaPipe, Apache-2.0 | `python scripts/download_models.py` |
| `passive_lbp_svm.joblib` + `.json` | Passive liveness (LBP + SVM) | **Trained by you** | `python scripts/train_passive.py --data … --version …` |

`manifest.json` records the SHA-256 of each downloaded file. The engine reports a
component as **not ready** (never random output) when its artifact is missing; check
`GET /api/v1/engine/status` or the top-bar engine pill.

Cite: Wu W. et al., *YuNet: A Tiny Millisecond-level Face Detector* (2023);
Zhong Y. et al., *SFace: Sigmoid-Constrained Hypersphere Loss for Robust Face Recognition* (2021);
Soukupová T. & Čech J., *Real-Time Eye Blink Detection using Facial Landmarks* (2016);
Määttä J. et al., *Face spoofing detection from single images using micro-texture analysis* (2011).
