"""Deterministic SYNTHETIC seed data for development and demos.

    python -m app.seed

* Creates the demo admin/teacher from DEMO_* env vars (refuses in production).
* Synthetic courses, students and consent references — no biometric data at all.
* Historical sessions with MANUAL attendance so reports/charts have data. Nothing is
  attributed to the AI: there are no templates, so no AI decision could have happened.
* One AI Lab evaluation run explicitly flagged ``is_synthetic`` for UI development.
Idempotent: re-running skips rows that already exist.
"""
from __future__ import annotations

import random
import sys
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import select

from app.core.config import get_settings
from app.core.db import SessionLocal
from app.core.security import hash_password
from app.models import (
    AttendanceRecord,
    AttendanceSession,
    Consent,
    Course,
    CourseEnrollment,
    CourseTeacher,
    EvaluationRun,
    SessionRoster,
    Student,
    User,
)
from app.services.audit import audit

FIRST = ["Ayesha", "Hamza", "Fatima", "Ali", "Zainab", "Usman", "Maryam", "Bilal", "Hira", "Saad", "Iqra", "Hassan",
         "Sana", "Omar", "Noor", "Ahmed", "Amna", "Fahad", "Mahnoor", "Talha", "Khadija", "Rayyan", "Laiba", "Danish"]
LAST = ["Khan", "Malik", "Qureshi", "Siddiqui", "Butt", "Raza", "Sheikh", "Chaudhry", "Abbasi", "Mirza", "Javed", "Iqbal"]

COURSES = [
    ("CSC-325", "Artificial Intelligence"),
    ("CSC-221", "Database Systems"),
    ("CSC-310", "Operating Systems"),
]


def main() -> None:
    s = get_settings()
    if s.is_production:
        sys.exit("Refusing to seed demo data in production.")
    if not s.demo_admin_password or not s.demo_teacher_password:
        sys.exit("Set DEMO_ADMIN_PASSWORD and DEMO_TEACHER_PASSWORD in backend/.env first.")
    rng = random.Random(4242)
    tz = ZoneInfo(s.timezone)

    with SessionLocal() as db:
        def user(email: str, name: str, role: str, pw: str) -> User:
            u = db.scalars(select(User).where(User.email == email)).first()
            if u is None:
                u = User(email=email, full_name=name, role=role, password_hash=hash_password(pw))
                db.add(u)
                db.flush()
                print(f"created {role.lower()} {email}")
            return u

        admin = user(s.demo_admin_email, "Demo Administrator", "ADMIN", s.demo_admin_password)
        teacher = user(s.demo_teacher_email, "Dr. Demo Teacher", "TEACHER", s.demo_teacher_password)
        user("evaluator@smartattend.local", "Project Evaluator", "EVALUATOR", s.demo_admin_password)

        courses: list[Course] = []
        for code, name in COURSES:
            c = db.scalars(select(Course).where(Course.code == code)).first()
            if c is None:
                c = Course(code=code, name=name)
                db.add(c)
                db.flush()
            courses.append(c)
        for c in courses[:2]:
            if not db.get(CourseTeacher, (c.id, teacher.id)):
                db.add(CourseTeacher(course_id=c.id, user_id=teacher.id))

        students: list[Student] = []
        for i in range(36):
            roll = f"02-134231-{i + 1:03d}"
            st = db.scalars(select(Student).where(Student.roll_number == roll)).first()
            if st is None:
                name = f"{FIRST[i % len(FIRST)]} {LAST[(i * 7) % len(LAST)]}"
                st = Student(roll_number=roll, name=name, email=f"student{i + 1:03d}@example.edu")
                db.add(st)
                db.flush()
                # 30 of 36 have recorded written consent (synthetic reference numbers).
                if i < 30:
                    granted = datetime(2026, 9, 1, 9, 0, tzinfo=tz)
                    db.add(Consent(student_id=st.id, policy_version="v1.0", consent_reference=f"CONSENT-2026-{i + 1:03d}",
                                   granted_at=granted, retention_until=datetime(2027, 1, 31, tzinfo=tz), recorded_by=admin.id))
                # course membership: everyone in AI; alternating DB / OS
                db.add(CourseEnrollment(course_id=courses[0].id, student_id=st.id))
                db.add(CourseEnrollment(course_id=courses[1 + (i % 2)].id, student_id=st.id))
            students.append(st)
        db.flush()

        # Historical closed sessions over the last ~3 weeks with MANUAL attendance.
        if not db.scalars(select(AttendanceSession).limit(1)).first():
            today = datetime.now(tz).date()
            for days_ago in range(20, 0, -1):
                d = today - timedelta(days=days_ago)
                if d.weekday() >= 5:
                    continue
                for ci, c in enumerate(courses):
                    if (days_ago + ci) % 2:
                        continue
                    start = datetime.combine(d, time(9 + ci * 2, 30), tzinfo=tz)
                    sess = AttendanceSession(course_id=c.id, teacher_id=teacher.id if ci < 2 else admin.id, status="CLOSED",
                                             liveness_mode="HYBRID", started_at=start, closed_at=start + timedelta(minutes=50),
                                             config_version="manual-only (seed)")
                    db.add(sess)
                    db.flush()
                    roster = [st for st in students if ci == 0 or (students.index(st) % 2) == (ci - 1)]
                    for st in roster:
                        db.add(SessionRoster(session_id=sess.id, student_id=st.id))
                        present = rng.random() < 0.84
                        db.add(AttendanceRecord(session_id=sess.id, student_id=st.id, status="PRESENT" if present else "ABSENT",
                                                source="MANUAL" if present else "SYSTEM",
                                                marked_at=start + timedelta(minutes=rng.randint(0, 12)),
                                                updated_at=start + timedelta(minutes=50)))
            print("created historical sessions (manual attendance)")

        if not db.scalars(select(EvaluationRun).where(EvaluationRun.is_synthetic)).first():
            thresholds = [round(0.20 + 0.02 * k, 2) for k in range(16)]
            sweep = []
            for t in thresholds:
                far = round(max(0.0, 0.30 * (0.40 - t) / 0.20), 4) if t < 0.40 else round(0.002 * (0.50 - t) / 0.10, 4) if t < 0.5 else 0.0
                frr = round(min(1.0, max(0.0, (t - 0.22) ** 2 * 2.2)), 4)
                sweep.append({"threshold": t, "far": far, "frr": frr})
            db.add(EvaluationRun(
                name="SYNTHETIC demo data — not a measured result", kind="RECOGNITION", dataset_version="synthetic-ui-v1",
                split="validation", config_version="default-unvalidated", model_version="face_recognition_sface_2021dec",
                hardware="n/a (synthetic)", is_synthetic=True, created_by=admin.id,
                results_json={
                    "note": "Hand-made numbers for UI development only. Replace with real runs from scripts/evaluate_recognition.py.",
                    "thresholdSweep": sweep,
                    "roc": [{"far": p["far"], "tpr": round(1 - p["frr"], 4), "threshold": p["threshold"]} for p in sweep],
                    "eer": 0.061, "eerThreshold": 0.36, "precision": 0.95, "recall": 0.91, "f1": 0.93,
                    "openSet": {"unknownTrials": 120, "unknownRejected": 111, "misidentifications": 3},
                    "sampleCounts": {"identities": 12, "genuineTrials": 600, "impostorTrials": 6600},
                    "latencyMs": {"p50": 38.0, "p95": 71.0},
                },
            ))
        audit(db, admin.id, "seed.executed", "system", None)
        db.commit()
    print("Seed complete (synthetic data only).")


if __name__ == "__main__":
    main()
