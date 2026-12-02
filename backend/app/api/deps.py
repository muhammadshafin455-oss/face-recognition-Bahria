"""Authentication, CSRF and authorization dependencies."""
from __future__ import annotations

import threading
import time
import uuid
from dataclasses import dataclass

from fastapi import Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.errors import ApiError, forbidden, not_found
from app.core.security import hash_token
from app.models import AttendanceSession, AuthSession, Course, CourseTeacher, Role, User, utcnow

SESSION_COOKIE = "sa_session"
CSRF_COOKIE = "sa_csrf"
CSRF_HEADER = "X-CSRF-Token"
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}

ROLE_PERMISSIONS: dict[str, list[str]] = {
    Role.ADMIN.value: [
        "students:read", "students:write", "enrollment:write", "courses:read", "courses:write",
        "sessions:run", "reviews:resolve", "reports:read", "ai_lab:read", "ai_lab:write", "configs:publish",
        "privacy:manage", "audit:read", "settings:write", "users:manage",
    ],
    Role.TEACHER.value: [
        "students:read", "courses:read", "sessions:run", "reviews:resolve", "reports:read",
    ],
    Role.EVALUATOR.value: ["ai_lab:read", "ai_lab:write"],
}


@dataclass
class CurrentUser:
    user: User
    auth_session: AuthSession

    @property
    def id(self) -> uuid.UUID:
        return self.user.id

    @property
    def role(self) -> str:
        return self.user.role

    @property
    def is_admin(self) -> bool:
        return self.user.role == Role.ADMIN.value

    def can(self, perm: str) -> bool:
        return perm in ROLE_PERMISSIONS.get(self.user.role, [])


# Neon is a remote database; the live camera posts several frames per second, so a
# short-lived in-process cache of session lookups avoids a network round-trip per frame.
# Logout / deactivation / password change clear it explicitly.
_AUTH_CACHE_TTL_S = 60.0
_auth_cache: dict[str, tuple[float, AuthSession, User]] = {}
_auth_lock = threading.Lock()


def invalidate_auth_cache(user_id: uuid.UUID | None = None) -> None:
    with _auth_lock:
        if user_id is None:
            _auth_cache.clear()
        else:
            for k in [k for k, v in _auth_cache.items() if v[2].id == user_id]:
                del _auth_cache[k]


def bearer_token(request: Request) -> str | None:
    auth = request.headers.get("Authorization", "")
    if auth[:7].lower() == "bearer ":
        return auth[7:].strip() or None
    return None


def get_current_user(request: Request, db: Session = Depends(get_db)) -> CurrentUser:
    """Per-tab sessions: each browser tab sends its own opaque token as a Bearer header.

    Tokens are random, stored only as SHA-256 hashes, revocable and expiring. Because the
    browser never attaches them automatically (unlike cookies), CSRF protection is not
    needed — and two tabs can be signed in as different users at the same time.
    """
    token = bearer_token(request)
    if not token:
        raise ApiError(401, "UNAUTHENTICATED", "Please sign in")
    th = hash_token(token)
    with _auth_lock:
        cached = _auth_cache.get(th)
    if cached and time.monotonic() - cached[0] < _AUTH_CACHE_TTL_S:
        sess, user = cached[1], cached[2]
    else:
        row = db.execute(
            select(AuthSession, User).join(User, User.id == AuthSession.user_id).where(AuthSession.token_hash == th)
        ).first()
        if row is None:
            raise ApiError(401, "UNAUTHENTICATED", "Session not found — please sign in again")
        sess, user = row
        db.expunge(sess)
        db.expunge(user)
        with _auth_lock:
            _auth_cache[th] = (time.monotonic(), sess, user)
    if sess.revoked_at is not None or sess.expires_at <= utcnow() or not user.active:
        raise ApiError(401, "UNAUTHENTICATED", "Session expired — please sign in again")

    return CurrentUser(user=user, auth_session=sess)


def require(perm: str):
    def dep(cu: CurrentUser = Depends(get_current_user)) -> CurrentUser:
        if not cu.can(perm):
            raise forbidden()
        return cu

    return dep


def teacher_course_ids(db: Session, cu: CurrentUser) -> set[uuid.UUID] | None:
    """None means unrestricted (admin). Teachers get only their assigned courses."""
    if cu.is_admin:
        return None
    return set(db.scalars(select(CourseTeacher.course_id).where(CourseTeacher.user_id == cu.id)))


def ensure_course_access(db: Session, cu: CurrentUser, course_id: uuid.UUID) -> Course:
    course = db.get(Course, course_id)
    if course is None:
        raise not_found("Course")
    allowed = teacher_course_ids(db, cu)
    if allowed is not None and course_id not in allowed:
        # Do not reveal existence of courses outside the teacher's scope.
        raise not_found("Course")
    return course


def ensure_session_access(db: Session, cu: CurrentUser, session_id: uuid.UUID, lock: bool = False) -> AttendanceSession:
    stmt = select(AttendanceSession).where(AttendanceSession.id == session_id)
    if lock:
        stmt = stmt.with_for_update()
    sess = db.scalars(stmt).first()
    if sess is None:
        raise not_found("Session")
    allowed = teacher_course_ids(db, cu)
    if allowed is not None and sess.course_id not in allowed:
        raise not_found("Session")
    return sess
