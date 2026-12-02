# SmartAttend AI — single-service image (FastAPI serves the built React app).
# Used by Render (Docker runtime). Secrets come from environment variables, never the image.

# ---------- 1) build the frontend ----------
FROM node:20-bookworm-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# ---------- 2) backend runtime ----------
FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1
# OpenCV / MediaPipe native dependencies
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 libgles2 libegl1 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app/backend
COPY backend/requirements.txt ./
RUN pip install -r requirements.txt

COPY backend/ ./
# Pretrained models (YuNet, SFace, MediaPipe) are fetched at build time, not committed.
RUN python scripts/download_models.py

COPY --from=frontend /app/frontend/dist /app/frontend/dist

# Render sets $PORT. One worker: live sessions and enrollment captures are in-process state.
CMD ["sh", "-c", "alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --proxy-headers --forwarded-allow-ips='*'"]
