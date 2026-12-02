"""FastAPI application entry point.

Run:  uvicorn app.main:app --reload --port 8000   (from backend/)
"""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from ai_engine.runtime import engine, template_cache
from app.api.routes import admin, ai_lab, auth, courses, enrollment, reports, reviews, sessions, students
from app.core.config import BACKEND_DIR, get_settings
from app.core.errors import install_error_handlers
from app.services.templates import load_gallery

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(_: FastAPI):
    s = get_settings()
    s.encryption_key_bytes  # fail fast on a malformed key
    engine.configure(s.models_dir)
    template_cache.set_loader(load_gallery)
    for name, err in engine.errors.items():
        logging.getLogger("smartattend.engine").warning("%s not ready: %s", name, err)
    yield


app = FastAPI(title="SmartAttend AI", version="0.1.0", lifespan=lifespan,
              docs_url="/api/docs", openapi_url="/api/openapi.json", redoc_url=None)
install_error_handlers(app)

settings = get_settings()
app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.frontend_origin],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Content-Type", "Authorization"],
)


@app.middleware("http")
async def security_headers(request, call_next):
    resp = await call_next(request)
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    resp.headers.setdefault("X-Frame-Options", "DENY")
    resp.headers.setdefault("Permissions-Policy", "camera=(self)")
    if request.url.path.startswith("/api/"):
        resp.headers.setdefault("Cache-Control", "no-store")
    return resp


for r in (auth, students, enrollment, courses, sessions, reviews, reports, ai_lab, admin):
    app.include_router(r.router, prefix="/api/v1")


@app.get("/api/health")
def health():
    return {"status": "ok", "engineReady": engine.recognition_ready}


# Production-style local demo: serve the built React app from the same origin.
DIST = (BACKEND_DIR.parent / "frontend" / "dist").resolve()
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def spa(full_path: str):
        if full_path.startswith("api/"):
            return JSONResponse({"code": "NOT_FOUND", "message": "Not found"}, status_code=404)
        candidate = (DIST / full_path).resolve()
        if full_path and candidate.is_file() and DIST in candidate.parents:
            return FileResponse(candidate)
        return FileResponse(DIST / "index.html")
