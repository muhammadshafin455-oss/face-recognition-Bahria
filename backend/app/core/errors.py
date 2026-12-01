"""Uniform error envelope: {code, message, fieldErrors?, requestId} — PRD §8."""
from __future__ import annotations

import logging
import uuid

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import OperationalError
from starlette.exceptions import HTTPException as StarletteHTTPException

log = logging.getLogger("smartattend")


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, field_errors: dict[str, str] | None = None):
        self.status = status
        self.code = code
        self.message = message
        self.field_errors = field_errors


def not_found(what: str = "Resource") -> ApiError:
    return ApiError(404, "NOT_FOUND", f"{what} not found")


def forbidden(message: str = "You do not have permission to perform this action") -> ApiError:
    return ApiError(403, "FORBIDDEN", message)


def conflict(message: str, code: str = "CONFLICT") -> ApiError:
    return ApiError(409, code, message)


def _rid(request: Request) -> str:
    return getattr(request.state, "request_id", None) or uuid.uuid4().hex[:12]


def _body(request: Request, code: str, message: str, field_errors: dict | None = None) -> dict:
    body = {"code": code, "message": message, "requestId": _rid(request)}
    if field_errors:
        body["fieldErrors"] = field_errors
    return body


def install_error_handlers(app: FastAPI) -> None:
    @app.middleware("http")
    async def request_id_mw(request: Request, call_next):
        request.state.request_id = uuid.uuid4().hex[:12]
        response = await call_next(request)
        response.headers["X-Request-ID"] = request.state.request_id
        return response

    @app.exception_handler(ApiError)
    async def api_error_handler(request: Request, exc: ApiError):
        return JSONResponse(status_code=exc.status, content=_body(request, exc.code, exc.message, exc.field_errors))

    @app.exception_handler(RequestValidationError)
    async def validation_handler(request: Request, exc: RequestValidationError):
        fields: dict[str, str] = {}
        for err in exc.errors():
            loc = [str(p) for p in err.get("loc", []) if p not in ("body", "query", "path")]
            fields[".".join(loc) or "_"] = err.get("msg", "Invalid value")
        return JSONResponse(status_code=422, content=_body(request, "VALIDATION_ERROR", "Invalid input", fields))

    @app.exception_handler(StarletteHTTPException)
    async def http_handler(request: Request, exc: StarletteHTTPException):
        code = {401: "UNAUTHENTICATED", 403: "FORBIDDEN", 404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED"}.get(exc.status_code, "HTTP_ERROR")
        return JSONResponse(status_code=exc.status_code, content=_body(request, code, str(exc.detail)))

    @app.exception_handler(OperationalError)
    async def db_down_handler(request: Request, exc: OperationalError):
        log.error("Database unavailable: %s", exc.__class__.__name__)
        return JSONResponse(
            status_code=503,
            content=_body(request, "DATABASE_UNAVAILABLE",
                          "The database (Neon) is unreachable. Nothing was saved — retry, or record attendance manually for later reconciliation."),
        )
