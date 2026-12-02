"""Pydantic DTOs. Wire format is camelCase; Python attributes are snake_case."""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Generic, Literal, TypeVar

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator
from pydantic.alias_generators import to_camel

T = TypeVar("T")


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, from_attributes=True)


class Page(CamelModel, Generic[T]):
    items: list[T]
    total: int
    page: int
    page_size: int


# ------------------------------------------------------------------ auth
class LoginIn(CamelModel):
    # Plain string (not EmailStr): local demo accounts use the reserved ".local" TLD.
    email: str = Field(min_length=3, max_length=320, pattern=r"^[^@\s]+@[^@\s]+$")
    password: str = Field(min_length=1, max_length=200)


class UserOut(CamelModel):
    id: uuid.UUID
    email: str
    full_name: str
    role: str
    active: bool
    must_change_password: bool = False


class MeOut(CamelModel):
    user: UserOut
    permissions: list[str]
    csrf_token: str                    # kept for API compatibility; bearer auth needs no CSRF
    session_token: str | None = None   # only returned once, by POST /auth/login


class ChangePasswordIn(CamelModel):
    current_password: str
    new_password: str = Field(min_length=10, max_length=200)


class UserCreateIn(CamelModel):
    email: EmailStr
    full_name: str = Field(min_length=1, max_length=200)
    role: Literal["ADMIN", "TEACHER", "EVALUATOR"]
    password: str = Field(min_length=10, max_length=200)


class UserPatchIn(CamelModel):
    full_name: str | None = Field(default=None, min_length=1, max_length=200)
    active: bool | None = None


# ------------------------------------------------------------------ students
class CourseRef(CamelModel):
    id: uuid.UUID
    code: str
    name: str


class StudentIn(CamelModel):
    name: str = Field(min_length=1, max_length=200)
    roll_number: str = Field(min_length=1, max_length=50, pattern=r"^[A-Za-z0-9\-_/]+$")
    email: EmailStr | None = None
    course_ids: list[uuid.UUID] = []

    @field_validator("name", "roll_number")
    @classmethod
    def _strip(cls, v: str) -> str:
        return v.strip()


class StudentPatchIn(CamelModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    roll_number: str | None = Field(default=None, min_length=1, max_length=50, pattern=r"^[A-Za-z0-9\-_/]+$")
    email: EmailStr | None = None
    course_ids: list[uuid.UUID] | None = None


class ConsentOut(CamelModel):
    id: uuid.UUID
    policy_version: str
    consent_reference: str
    granted_at: datetime
    withdrawn_at: datetime | None
    retention_until: datetime


class StudentOut(CamelModel):
    id: uuid.UUID
    name: str
    roll_number: str
    email: str | None
    status: str
    courses: list[CourseRef]
    consent: Literal["ACTIVE", "WITHDRAWN", "NONE"]
    biometric_status: Literal["NOT_ENROLLED", "ENROLLED", "EXPIRED"]
    last_attendance_at: datetime | None
    created_at: datetime


class TemplateInfo(CamelModel):
    model_version: str
    image_count: int
    created_at: datetime
    expires_at: datetime


class AttendanceHistoryRow(CamelModel):
    session_id: uuid.UUID
    course_code: str
    started_at: datetime
    status: str
    source: str | None
    marked_at: datetime | None


class StudentDetailOut(StudentOut):
    consents: list[ConsentOut]
    template: TemplateInfo | None
    attendance_history: list[AttendanceHistoryRow]


class ConsentIn(CamelModel):
    consent_reference: str = Field(min_length=1, max_length=120)
    policy_version: str = Field(min_length=1, max_length=40)
    granted_at: datetime
    retention_until: datetime


class ReasonIn(CamelModel):
    reason: str = Field(min_length=3, max_length=1000)


# ------------------------------------------------------------------ enrollment
class EnrollmentStartOut(CamelModel):
    enrollment_id: str
    required_images: int
    model_version: str


class FrameQualityOut(CamelModel):
    accepted: bool
    reason: str | None
    accepted_count: int
    required_count: int
    quality: dict[str, float] | None


class EnrollmentCompleteOut(CamelModel):
    student_id: uuid.UUID
    image_count: int
    model_version: str
    replaced_previous: bool


# ------------------------------------------------------------------ courses
class CourseIn(CamelModel):
    code: str = Field(min_length=2, max_length=30, pattern=r"^[A-Za-z0-9\-_ ]+$")
    name: str = Field(min_length=1, max_length=200)
    teacher_ids: list[uuid.UUID] = []

    @field_validator("code")
    @classmethod
    def _upper(cls, v: str) -> str:
        return v.strip().upper()


class CoursePatchIn(CamelModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    archived: bool | None = None


class TeacherRef(CamelModel):
    id: uuid.UUID
    full_name: str
    email: str


class SessionBrief(CamelModel):
    id: uuid.UUID
    status: str
    started_at: datetime
    closed_at: datetime | None
    present: int
    roster: int


class CourseOut(CamelModel):
    id: uuid.UUID
    code: str
    name: str
    archived_at: datetime | None
    teachers: list[TeacherRef]
    roster_count: int
    active_session_id: uuid.UUID | None
    last_session_at: datetime | None


class RosterStudent(CamelModel):
    id: uuid.UUID
    name: str
    roll_number: str
    status: str
    consent: str
    biometric_status: str
    joined_at: datetime


class CourseDetailOut(CourseOut):
    roster: list[RosterStudent]
    sessions: list[SessionBrief]


# ------------------------------------------------------------------ sessions
LivenessMode = Literal["NONE", "ACTIVE", "PASSIVE", "HYBRID", "STRICT"]


class SessionStartIn(CamelModel):
    course_id: uuid.UUID
    liveness_mode: LivenessMode = "HYBRID"


class SessionCounts(CamelModel):
    roster: int
    present: int
    absent: int
    unmarked: int
    pending_reviews: int


class SessionOut(CamelModel):
    id: uuid.UUID
    course: CourseRef
    teacher_name: str
    status: str
    paused: bool
    liveness_mode: str
    started_at: datetime
    closed_at: datetime | None
    config_version: str | None
    counts: SessionCounts


class SessionAttendanceRow(CamelModel):
    student_id: uuid.UUID
    name: str
    roll_number: str
    status: str
    source: str | None
    marked_at: datetime | None
    version: int | None
    corrected: bool
    pending_review: bool


class SessionDetailOut(SessionOut):
    attendance: list[SessionAttendanceRow]


class ManualMarkIn(CamelModel):
    status: Literal["PRESENT", "ABSENT"]
    reason: str = Field(min_length=3, max_length=1000)
    expected_version: int | None = None  # None when no record exists yet


class CloseSessionOut(CamelModel):
    session: SessionOut
    marked_absent: int
    unresolved_reviews: int


class DecisionOut(CamelModel):
    id: uuid.UUID
    track_ref: str
    outcome: str
    reason_code: str
    student_name: str | None
    score: float | None
    liveness_result: str | None
    created_at: datetime


class BoxOut(CamelModel):
    x: float
    y: float
    width: float
    height: float


class ChallengeOut(CamelModel):
    action: str
    expires_at: datetime


class TrackOut(CamelModel):
    track_id: str
    box: BoxOut
    status: str
    label: str | None = None
    message: str | None = None
    challenge: ChallengeOut | None = None
    decision_id: uuid.UUID | None = None


class FrameResultOut(CamelModel):
    frame_sequence: int
    processed: bool
    dropped_reason: str | None = None
    tracks: list[TrackOut]
    counts: SessionCounts
    latency_ms: float | None = None


# ------------------------------------------------------------------ reviews
class ReviewOut(CamelModel):
    id: uuid.UUID
    session_id: uuid.UUID
    course_code: str
    decision_event_id: uuid.UUID
    reason: str
    status: str
    candidate_id: uuid.UUID | None
    candidate_name: str | None
    candidate_roll_number: str | None
    score: float | None
    liveness_result: str | None
    created_at: datetime
    resolved_at: datetime | None
    resolution: str | None
    resolution_note: str | None
    reviewer_name: str | None
    version: int


class ReviewResolveIn(CamelModel):
    action: Literal["MARK_PRESENT", "DISMISS", "REQUEST_RETRY"]
    student_id: uuid.UUID | None = None
    reason: str = Field(min_length=3, max_length=1000)
    expected_version: int


# ------------------------------------------------------------------ dashboard / reports
class KpiOut(CamelModel):
    enrolled_students: int
    sessions_today: int
    present_today: int
    pending_reviews: int


class TrendPoint(CamelModel):
    date: str
    present: int
    eligible: int
    rate: float | None


class DashboardOut(CamelModel):
    kpis: KpiOut
    trend: list[TrendPoint]
    today_sessions: list[SessionOut]
    recent_reviews: list[ReviewOut]


class ReportSummary(CamelModel):
    sessions: int
    opportunities: int
    present: int
    absent: int
    pending: int
    attendance_rate: float | None
    denominator: int


class CourseComparison(CamelModel):
    course_code: str
    course_name: str
    sessions: int
    present: int
    eligible: int
    rate: float | None


class StudentReportRow(CamelModel):
    student_id: uuid.UUID
    name: str
    roll_number: str
    present: int
    absent: int
    eligible: int
    rate: float | None


class ReportOut(CamelModel):
    summary: ReportSummary
    trend: list[TrendPoint]
    courses: list[CourseComparison]
    students: list[StudentReportRow]
    include_open: bool


# ------------------------------------------------------------------ engine / AI lab
class ComponentStatus(CamelModel):
    name: str
    ready: bool
    detail: str
    version: str | None = None


class EngineStatusOut(CamelModel):
    ready: bool
    components: list[ComponentStatus]
    active_config: dict[str, Any] | None
    available_liveness_modes: list[str]


class EvaluationRunIn(CamelModel):
    name: str = Field(min_length=1, max_length=200)
    kind: Literal["RECOGNITION", "LIVENESS", "PERFORMANCE", "FAIRNESS", "ROBUSTNESS"]
    dataset_version: str = Field(min_length=1, max_length=80)
    split: Literal["validation", "test"]
    config_version: str | None = None
    model_version: str | None = None
    hardware: str | None = None
    is_synthetic: bool = False
    results: dict[str, Any]


class EvaluationRunOut(CamelModel):
    id: uuid.UUID
    name: str
    kind: str
    dataset_version: str
    split: str
    config_version: str | None
    model_version: str | None
    hardware: str | None
    status: str
    is_synthetic: bool
    results: dict[str, Any] = Field(validation_alias="results_json")
    created_at: datetime


class ModelConfigOut(CamelModel):
    id: uuid.UUID
    version: str
    detector_model: str
    recognizer_model: str
    t_reject: float
    t_accept: float
    margin: float
    temporal_frames: int
    liveness_policy: dict[str, Any]
    validated: bool
    validation_run_id: uuid.UUID | None
    reason: str | None
    is_active: bool
    published_at: datetime | None
    created_at: datetime


class ConfigPublishIn(CamelModel):
    version: str = Field(min_length=1, max_length=40)
    t_reject: float = Field(ge=-1, le=1)
    t_accept: float = Field(ge=-1, le=1)
    margin: float = Field(ge=0, le=1)
    temporal_frames: int = Field(ge=1, le=30)
    liveness_policy: dict[str, Any]
    validation_run_id: uuid.UUID
    reason: str = Field(min_length=3, max_length=1000)


# ------------------------------------------------------------------ privacy / audit / settings
class DeletionRequestIn(CamelModel):
    student_id: uuid.UUID
    scope: Literal["BIOMETRIC", "FULL"]
    reason: str = Field(min_length=3, max_length=1000)


class DeletionRequestOut(CamelModel):
    id: uuid.UUID
    student_id: uuid.UUID | None
    student_ref: str
    scope: str
    status: str
    reason: str | None
    requested_at: datetime
    completed_at: datetime | None
    outcome: dict[str, Any] | None


class ConsentRegistryRow(CamelModel):
    student_id: uuid.UUID
    name: str
    roll_number: str
    consent_reference: str
    policy_version: str
    granted_at: datetime
    withdrawn_at: datetime | None
    retention_until: datetime
    has_template: bool
    retention_overdue: bool


class AuditOut(CamelModel):
    id: uuid.UUID
    actor_email: str | None
    action: str
    resource_type: str
    resource_ref: str | None
    safe_metadata: dict[str, Any]
    created_at: datetime


class SettingsOut(CamelModel):
    timezone: str
    retention_days: int
    camera_default: str | None
    default_liveness_mode: str
    test_mode: bool
    app_env: str


class SettingsPatchIn(CamelModel):
    retention_days: int | None = Field(default=None, ge=1, le=3650)
    camera_default: str | None = None
    default_liveness_mode: LivenessMode | None = None
    test_mode: bool | None = None
    confirm: bool = False
