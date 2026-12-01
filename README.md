# SmartAttend AI

*Intelligent attendance. Accountable decisions.*

Face-recognition attendance system for **Bahria University — BSCS 5, Artificial Intelligence, Assignment 4 (CCP)**.
Live multi-face detection (YuNet), recognition (SFace + cosine matching with open-set rejection), two liveness strategies
(active blink/head-turn challenge via MediaPipe, passive LBP + SVM texture classifier) and a hybrid policy, with human
review, privacy controls and an evaluation console. Spec: *SmartAttend AI PRD v1.1*; API contract: [`docs/API.md`](docs/API.md).

```
face-recognition-system/
├── backend/            FastAPI + SQLAlchemy 2 + Alembic (Neon PostgreSQL)
│   ├── app/            API, auth, services, ORM models, seed
│   ├── ai_engine/      detection, quality, tracking, matching, liveness, decision policy, metrics
│   ├── alembic/        database migrations
│   ├── scripts/        download_models, train_passive, evaluate_recognition
│   ├── models/         model artifacts (git-ignored; see models/README.md)
│   └── tests/          pytest (unit + integration)
├── frontend/           React 18 + TypeScript (strict) + Vite + Tailwind
└── docs/               API contract, architecture notes
```

## Prerequisites
- Python **3.12**, Node **20+**, a webcam, internet access to Neon.
- A Neon project. Use a **separate database/branch for tests**; never put real biometric data in development.

## Backend setup
```bash
cd backend
python3.12 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env            # fill DATABASE_URL, DIRECT_DATABASE_URL, TEMPLATE_ENCRYPTION_KEY, demo passwords
alembic upgrade head            # migrates the database named by DIRECT_DATABASE_URL
python scripts/download_models.py   # YuNet, SFace, MediaPipe face landmarker
python -m app.seed              # deterministic SYNTHETIC demo data (no biometrics)
uvicorn app.main:app --reload --port 8000
```
API docs: http://localhost:8000/api/docs · health: http://localhost:8000/api/health

The **passive liveness model is not pretrained.** Until you train it on authorised genuine/spoof captures
(`python scripts/train_passive.py --data <dir> --version passive-v1`), only the `ACTIVE` liveness mode is available,
and the UI says so. `HYBRID` and `STRICT` need both models.

## Frontend setup
```bash
cd frontend
npm install
npm run dev        # http://localhost:5173 — proxies /api to :8000 (same-origin cookies)
npm test           # Vitest
npm run build      # production build into frontend/dist
```
Single-origin demo: after `npm run build`, FastAPI serves `frontend/dist` at http://localhost:8000.
Camera access needs `localhost` or HTTPS.

## Tests
```bash
cd backend && pytest                          # unit tests (no DB needed)
TEST_DATABASE_URL=postgresql://…/smartattend_test pytest   # + integration tests on an isolated DB
```

## How a face becomes "present" (server-authoritative)
1. Frame arrives (bounded size/rate, one in flight per session; stale/out-of-order frames dropped).
2. YuNet detects faces → IoU tracker assigns short-lived track IDs.
3. Quality gate (size, blur, brightness, pose). Low quality ⇒ retry, never "spoof".
4. Liveness per the session's mode — `ACTIVE`, `PASSIVE`, `HYBRID` (passive → challenge if uncertain) or `STRICT` (both).
5. SFace embedding → cosine similarity vs. decrypted templates of consenting students:
   `s1 < T_reject` ⇒ UNKNOWN · `s1 < T_accept` or `s1 − s2 < M` ⇒ REVIEW · else provisional match.
6. Temporal consistency over N fresh frames.
7. Roster + consent re-checked inside the DB transaction, then `INSERT … ON CONFLICT DO NOTHING` on `(session_id, student_id)`.

Read it in code: [`ai_engine/matching.py`](backend/ai_engine/matching.py), [`ai_engine/decision.py`](backend/ai_engine/decision.py),
[`ai_engine/liveness_active.py`](backend/ai_engine/liveness_active.py), [`app/services/live.py`](backend/app/services/live.py).

**Thresholds:** the shipped `default-unvalidated` config (T_accept = 0.363, OpenCV's published SFace/LFW value) is a
development starting point only and is labelled as such in the UI. Calibrate on your validation split with
`scripts/evaluate_recognition.py`, import the JSON into AI Lab, and publish a validated configuration. In
`APP_ENV=production` the engine refuses to run without a published validated configuration.

## Privacy & security summary
- Templates: AES-256-GCM, key in `TEMPLATE_ENCRYPTION_KEY` (outside the DB), bound to student + model version. No raw photos or video stored.
- Frames are processed in memory on the classroom laptop and discarded; nothing is sent to third parties. Only encrypted templates and records go to Neon over TLS.
- Consent withdrawal deletes the template immediately and drops it from the in-memory cache.
- Argon2id passwords, HttpOnly session cookie + CSRF token, login rate limiting, role + course scoping on every query, audit log.
- **Neon backups:** deleted rows may persist in Neon's point-in-time-restore history until its retention window expires.
- Synthetic seed/evaluation data is flagged `isSynthetic` and labelled in the UI. Simulated results never create attendance.

## Known limitations
- Passive liveness requires your own labelled data; APCER/BPCER must be measured, not assumed.
- Challenge-based liveness is not foolproof and some students cannot comply — the manual attendance path is always available.
- Single-process in-memory state (live sessions, rate limits, enrollment captures): run one backend worker.
- Assignment timeline ambiguity (3 vs 8 weeks) — confirm with the instructor.
