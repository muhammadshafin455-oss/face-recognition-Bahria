"""Integration tests against an isolated PostgreSQL database (TEST_DATABASE_URL).

Skipped automatically when TEST_DATABASE_URL is not configured.
"""
from __future__ import annotations

import os
import subprocess
import sys
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from sqlalchemy import text

from app.core.config import get_settings

TEST_URL = get_settings().test_database_url
pytestmark = pytest.mark.skipif(not TEST_URL, reason="TEST_DATABASE_URL not set — integration tests skipped")

BACKEND = Path(__file__).resolve().parents[1]
PW = "integration-test-password"


@pytest.fixture(scope="session")
def engine():
    assert TEST_URL != get_settings().database_url, "TEST_DATABASE_URL must differ from DATABASE_URL"
    env = {**os.environ, "ALEMBIC_DATABASE_URL": TEST_URL}
    subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=BACKEND, env=env, check=True)
    from app.core.db import make_engine, set_engine

    eng = make_engine(TEST_URL)
    set_engine(eng)
    yield eng
    eng.dispose()


@pytest.fixture()
def client(engine):
    from fastapi.testclient import TestClient

    from app.core.security import login_limiter
    from app.main import app

    with engine.begin() as c:
        tables = c.execute(text("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> 'alembic_version'")).scalars().all()
        c.execute(text("TRUNCATE " + ", ".join(f'"{t}"' for t in tables) + " CASCADE"))
    login_limiter._events.clear()
    from app.api.deps import invalidate_auth_cache

    invalidate_auth_cache()
    with TestClient(app) as tc:
        yield tc


def _mk_user(email: str, role: str) -> uuid.UUID:
    from app.core.db import SessionLocal
    from app.core.security import hash_password
    from app.models import User

    with SessionLocal() as db:
        u = User(email=email, full_name=email.split("@")[0], role=role, password_hash=hash_password(PW))
        db.add(u)
        db.commit()
        return u.id


def _login(c, email: str) -> dict:
    """Per-tab bearer auth: the client acts as one browser tab holding one token."""
    r = c.post("/api/v1/auth/login", json={"email": email, "password": PW})
    assert r.status_code == 200, r.text
    c.headers["Authorization"] = f"Bearer {r.json()['sessionToken']}"
    return {}


def _setup_course(c, h, n_students=3):
    course = c.post("/api/v1/courses", json={"code": "CSC-999", "name": "Test"}, headers=h).json()
    ids = []
    for i in range(n_students):
        s = c.post("/api/v1/students", json={"name": f"S{i}", "rollNumber": f"R-{i}", "courseIds": [course["id"]]}, headers=h)
        assert s.status_code == 201, s.text
        ids.append(s.json()["id"])
    return course, ids


def test_auth_and_per_tab_sessions(client):
    _mk_user("admin@t.io", "ADMIN")
    assert client.get("/api/v1/auth/me").status_code == 401
    bad = client.post("/api/v1/auth/login", json={"email": "admin@t.io", "password": "nope"})
    assert bad.status_code == 401 and bad.json()["code"] == "INVALID_CREDENTIALS"
    _mk_user("teach@t.io", "TEACHER")
    h = _login(client, "admin@t.io")
    admin_auth = client.headers["Authorization"]
    assert client.get("/api/v1/auth/me").json()["user"]["role"] == "ADMIN"
    assert client.post("/api/v1/courses", json={"code": "X-1", "name": "x"}, headers=h).status_code == 201
    # a second "tab" signs in as a teacher; the admin tab is unaffected
    _login(client, "teach@t.io")
    teacher_auth = client.headers["Authorization"]
    assert client.get("/api/v1/auth/me").json()["user"]["role"] == "TEACHER"
    assert client.get("/api/v1/auth/me", headers={"Authorization": admin_auth}).json()["user"]["role"] == "ADMIN"
    client.post("/api/v1/auth/logout")
    assert client.get("/api/v1/auth/me", headers={"Authorization": teacher_auth}).status_code == 401
    client.headers["Authorization"] = admin_auth
    assert client.post("/api/v1/auth/logout", headers=h).status_code == 204
    assert client.get("/api/v1/auth/me").status_code == 401


def test_session_lifecycle_manual_marks_and_close(client):
    _mk_user("admin@t.io", "ADMIN")
    h = _login(client, "admin@t.io")
    course, sids = _setup_course(client, h)
    r = client.post("/api/v1/sessions", json={"courseId": course["id"], "livenessMode": "HYBRID"}, headers=h)
    assert r.status_code == 201, r.text
    sess = r.json()
    assert sess["counts"] == {"roster": 3, "present": 0, "absent": 0, "unmarked": 3, "pendingReviews": 0}
    # second active session for same course is refused
    dup = client.post("/api/v1/sessions", json={"courseId": course["id"], "livenessMode": "HYBRID"}, headers=h)
    assert dup.status_code == 409
    # NONE liveness is evaluation-only
    assert client.post("/api/v1/sessions", json={"courseId": course["id"], "livenessMode": "NONE"}, headers=h).status_code == 422

    url = f"/api/v1/sessions/{sess['id']}/attendance/{sids[0]}"
    assert client.put(url, json={"status": "PRESENT", "reason": "x"}, headers=h).status_code == 422  # reason too short
    m = client.put(url, json={"status": "PRESENT", "reason": "seen in class"}, headers=h)
    assert m.status_code == 200 and m.json()["status"] == "PRESENT" and m.json()["version"] == 1
    stale = client.put(url, json={"status": "ABSENT", "reason": "left early", "expectedVersion": 7}, headers=h)
    assert stale.status_code == 409 and stale.json()["code"] == "VERSION_CONFLICT"
    ok = client.put(url, json={"status": "ABSENT", "reason": "left early", "expectedVersion": 1}, headers=h)
    assert ok.json()["version"] == 2 and ok.json()["corrected"]

    closed = client.post(f"/api/v1/sessions/{sess['id']}/close", headers=h).json()
    assert closed["markedAbsent"] == 2 and closed["session"]["status"] == "CLOSED"
    again = client.post(f"/api/v1/sessions/{sess['id']}/close", headers=h).json()
    assert again["markedAbsent"] == 0  # idempotent

    rep = client.get("/api/v1/reports/attendance").json()
    assert rep["summary"]["opportunities"] == 3 and rep["summary"]["present"] == 0 and rep["summary"]["denominator"] == 3
    csv = client.get("/api/v1/reports/attendance.csv")
    assert csv.status_code == 200 and "roll_number" in csv.text and csv.text.count("\r\n") == 4


def test_atomic_insert_prevents_duplicates(client, engine):
    _mk_user("admin@t.io", "ADMIN")
    h = _login(client, "admin@t.io")
    course, sids = _setup_course(client, h, 1)
    sess = client.post("/api/v1/sessions", json={"courseId": course["id"], "livenessMode": "ACTIVE"}, headers=h).json()
    from app.core.db import SessionLocal
    from app.services.attendance import insert_present_atomic

    results = []

    def worker():
        with SessionLocal() as db:
            results.append(insert_present_atomic(db, uuid.UUID(sess["id"]), uuid.UUID(sids[0]), "AI") is not None)
            db.commit()

    threads = [threading.Thread(target=worker) for _ in range(5)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert results.count(True) == 1
    with engine.connect() as c:
        assert c.execute(text("SELECT count(*) FROM attendance_records")).scalar() == 1


def test_teacher_scope_and_review_flow(client):
    _mk_user("admin@t.io", "ADMIN")
    _mk_user("teach@t.io", "TEACHER")
    ha = _login(client, "admin@t.io")
    course, sids = _setup_course(client, ha, 2)
    sess = client.post("/api/v1/sessions", json={"courseId": course["id"], "livenessMode": "HYBRID"}, headers=ha).json()

    # Create a pending review as the pipeline would.
    from app.core.db import SessionLocal
    from app.models import DecisionEvent, ReviewItem

    with SessionLocal() as db:
        ev = DecisionEvent(session_id=uuid.UUID(sess["id"]), transient_track_ref="t-1", outcome="AMBIGUOUS",
                           reason_code="AMBIGUOUS_MATCH", candidate_id=uuid.UUID(sids[0]), score=0.41)
        db.add(ev)
        db.flush()
        db.add(ReviewItem(decision_event_id=ev.id, session_id=ev.session_id, reason="AMBIGUOUS_MATCH"))
        db.commit()

    client.post("/api/v1/auth/logout", headers=ha)
    ht = _login(client, "teach@t.io")
    # unassigned teacher cannot see the course, session or reviews
    assert client.get(f"/api/v1/courses/{course['id']}").status_code == 404
    assert client.get(f"/api/v1/sessions/{sess['id']}").status_code == 404
    assert client.get("/api/v1/reviews").json()["total"] == 0
    assert client.get("/api/v1/audit-logs").status_code == 403

    client.post("/api/v1/auth/logout", headers=ht)
    ha = _login(client, "admin@t.io")
    rv = client.get("/api/v1/reviews?status=PENDING").json()["items"][0]
    bad = client.post(f"/api/v1/reviews/{rv['id']}/resolve",
                      json={"action": "MARK_PRESENT", "studentId": sids[0], "reason": "verified ID card", "expectedVersion": 99}, headers=ha)
    assert bad.status_code == 409
    ok = client.post(f"/api/v1/reviews/{rv['id']}/resolve",
                     json={"action": "MARK_PRESENT", "studentId": sids[0], "reason": "verified ID card", "expectedVersion": rv["version"]}, headers=ha)
    assert ok.status_code == 200 and ok.json()["status"] == "RESOLVED"
    again = client.post(f"/api/v1/reviews/{rv['id']}/resolve",
                        json={"action": "DISMISS", "reason": "dup", "expectedVersion": ok.json()["version"]}, headers=ha)
    assert again.status_code == 409
    detail = client.get(f"/api/v1/sessions/{sess['id']}").json()
    row = next(r for r in detail["attendance"] if r["studentId"] == sids[0])
    assert row["status"] == "PRESENT" and row["source"] == "REVIEW"


def test_consent_withdraw_and_deletion(client):
    _mk_user("admin@t.io", "ADMIN")
    h = _login(client, "admin@t.io")
    _, sids = _setup_course(client, h, 1)
    now = datetime.now(timezone.utc)
    body = {"consentReference": "C-1", "policyVersion": "v1", "grantedAt": now.isoformat(),
            "retentionUntil": (now + timedelta(days=90)).isoformat()}
    d = client.post(f"/api/v1/students/{sids[0]}/consents", json=body, headers=h).json()
    assert d["consent"] == "ACTIVE"
    assert client.post(f"/api/v1/students/{sids[0]}/consents", json=body, headers=h).status_code == 409
    w = client.post(f"/api/v1/students/{sids[0]}/consents/withdraw", json={"reason": "student request"}, headers=h).json()
    assert w["consent"] == "WITHDRAWN" and w["status"] == "WITHDRAWN"

    req = client.post("/api/v1/deletion-requests", json={"studentId": sids[0], "scope": "FULL", "reason": "request"}, headers=h).json()
    done = client.post(f"/api/v1/deletion-requests/{req['id']}/execute", headers=h).json()
    assert done["status"] == "COMPLETED" and done["outcome"]["identity_pseudonymised"]
    assert client.get(f"/api/v1/students/{sids[0]}").json()["name"] == "Deleted student"
    logs = client.get("/api/v1/audit-logs?action=deletion").json()
    assert logs["total"] == 2
