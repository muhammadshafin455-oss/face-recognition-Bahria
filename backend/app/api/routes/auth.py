from __future__ import annotations

import uuid
from datetime import timedelta

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import (
    CSRF_COOKIE,
    ROLE_PERMISSIONS,
    SESSION_COOKIE,
    CurrentUser,
    get_current_user,
    invalidate_auth_cache,
    require,
)
from app.core.config import get_settings
from app.core.db import get_db
from app.core.errors import ApiError, conflict, not_found
from app.core.security import hash_password, hash_token, login_limiter, new_token, verify_password
from app.models import AuthSession, User, utcnow
from app.schemas import ChangePasswordIn, LoginIn, MeOut, UserCreateIn, UserOut, UserPatchIn
from app.services.audit import audit

router = APIRouter(tags=["auth"])

# Constant-time-ish dummy hash so unknown emails cost the same as wrong passwords.
_DUMMY_HASH = hash_password("not-a-real-password-dummy")


def _me(user: User, csrf: str) -> MeOut:
    return MeOut(user=UserOut.model_validate(user), permissions=ROLE_PERMISSIONS.get(user.role, []), csrf_token=csrf)


def _set_cookies(response: Response, token: str, csrf: str, max_age: int) -> None:
    s = get_settings()
    response.set_cookie(SESSION_COOKIE, token, max_age=max_age, httponly=True, samesite="lax", secure=s.cookie_secure, path="/")
    response.set_cookie(CSRF_COOKIE, csrf, max_age=max_age, httponly=False, samesite="lax", secure=s.cookie_secure, path="/")


@router.post("/auth/login", response_model=MeOut)
def login(body: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)) -> MeOut:
    ip = request.client.host if request.client else "unknown"
    key = f"{ip}|{body.email.lower()}"
    if not login_limiter.hit(key):
        raise ApiError(429, "RATE_LIMITED", "Too many sign-in attempts. Wait a few minutes and try again.")

    user = db.scalars(select(User).where(User.email == body.email.lower())).first()
    ok = verify_password(user.password_hash if user else _DUMMY_HASH, body.password)
    if not user or not ok or not user.active:
        audit(db, None, "auth.login_failed", "user", None, email_domain=body.email.split("@")[-1])
        db.commit()
        raise ApiError(401, "INVALID_CREDENTIALS", "Email or password is incorrect")

    s = get_settings()
    token, csrf = new_token(), new_token()
    ttl = timedelta(hours=s.session_ttl_hours)
    db.add(AuthSession(user_id=user.id, token_hash=hash_token(token), csrf_token=csrf, expires_at=utcnow() + ttl))
    audit(db, user.id, "auth.login", "user", user.id)
    db.commit()
    login_limiter.reset(key)
    _set_cookies(response, token, csrf, int(ttl.total_seconds()))
    return _me(user, csrf)


@router.post("/auth/logout", status_code=204)
def logout(response: Response, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> Response:
    sess = db.get(AuthSession, cu.auth_session.id)
    if sess:
        sess.revoked_at = utcnow()
    audit(db, cu.id, "auth.logout", "user", cu.id)
    db.commit()
    invalidate_auth_cache(cu.id)
    response.status_code = 204
    response.delete_cookie(SESSION_COOKIE, path="/")
    response.delete_cookie(CSRF_COOKIE, path="/")
    return response


@router.get("/auth/me", response_model=MeOut)
def me(cu: CurrentUser = Depends(get_current_user)) -> MeOut:
    return _me(cu.user, cu.auth_session.csrf_token)


@router.post("/auth/change-password", status_code=204)
def change_password(body: ChangePasswordIn, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> Response:
    user = db.get(User, cu.id)
    assert user is not None
    if not verify_password(user.password_hash, body.current_password):
        raise ApiError(422, "VALIDATION_ERROR", "Invalid input", {"currentPassword": "Current password is incorrect"})
    user.password_hash = hash_password(body.new_password)
    user.must_change_password = False
    # revoke every other session for this user
    for s in db.scalars(select(AuthSession).where(AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None))):
        if s.id != cu.auth_session.id:
            s.revoked_at = utcnow()
    audit(db, cu.id, "auth.password_changed", "user", cu.id)
    db.commit()
    invalidate_auth_cache(cu.id)
    return Response(status_code=204)


# ------------------------------------------------------------------ user management (admin)
@router.get("/users", response_model=list[UserOut])
def list_users(role: str | None = None, cu: CurrentUser = Depends(require("users:manage")), db: Session = Depends(get_db)):
    stmt = select(User).order_by(User.full_name)
    if role:
        stmt = stmt.where(User.role == role)
    return [UserOut.model_validate(u) for u in db.scalars(stmt)]


@router.post("/users", response_model=UserOut, status_code=201)
def create_user(body: UserCreateIn, cu: CurrentUser = Depends(require("users:manage")), db: Session = Depends(get_db)):
    if db.scalars(select(User).where(User.email == body.email.lower())).first():
        raise conflict("A user with this email already exists")
    user = User(email=body.email.lower(), full_name=body.full_name, role=body.role,
                password_hash=hash_password(body.password), must_change_password=True)
    db.add(user)
    db.flush()
    audit(db, cu.id, "user.created", "user", user.id, role=body.role)
    db.commit()
    return UserOut.model_validate(user)


@router.patch("/users/{user_id}", response_model=UserOut)
def patch_user(user_id: uuid.UUID, body: UserPatchIn, cu: CurrentUser = Depends(require("users:manage")), db: Session = Depends(get_db)):
    user = db.get(User, user_id)
    if not user:
        raise not_found("User")
    if body.full_name is not None:
        user.full_name = body.full_name
    if body.active is not None:
        if user.id == cu.id and not body.active:
            raise conflict("You cannot deactivate your own account")
        user.active = body.active
        if not body.active:
            for s in db.scalars(select(AuthSession).where(AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None))):
                s.revoked_at = utcnow()
    audit(db, cu.id, "user.updated", "user", user.id, active=user.active)
    db.commit()
    invalidate_auth_cache(user.id)
    return UserOut.model_validate(user)
