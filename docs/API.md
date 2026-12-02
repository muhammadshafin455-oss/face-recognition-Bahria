# SmartAttend AI — API contract (v1)

Base path: `/api/v1`. JSON bodies are **camelCase** (DTOs in `backend/app/schemas.py`). Timestamps are UTC ISO-8601.
Interactive docs: `http://localhost:8000/api/docs` while the backend runs.

## Conventions
- **Auth (per-tab sessions):** server-side revocable sessions. `POST /auth/login` returns `sessionToken` once; the
  frontend keeps it in `sessionStorage` (private to one tab) and sends `Authorization: Bearer <token>` on every request.
  Two tabs can therefore be signed in as different users (e.g. admin + teacher), and signing out in one does not affect
  the other. Only the SHA-256 hash of the token is stored; tokens expire and are revoked on logout.
- **CSRF:** not applicable — bearer tokens are never attached automatically by the browser. CSV downloads use `fetch`
  with the header, not plain links.
- **Pagination:** `?page=1&pageSize=25` → `{items, total, page, pageSize}`.
- **Errors:** `{code, message, fieldErrors?, requestId}`. Codes: 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 409 `CONFLICT` / `VERSION_CONFLICT` / `SESSION_CLOSED`, 422 `VALIDATION_ERROR`, 429 `RATE_LIMITED`, 503 `ENGINE_NOT_READY` / `DATABASE_UNAVAILABLE`.
- **Roles:** `ADMIN`, `TEACHER`, `EVALUATOR`. Teachers are scoped to assigned courses in every query.

## Routes
| Method & route | Body / query | Response | Roles |
|---|---|---|---|
| POST /auth/login | `LoginIn {email,password}` | `MeOut` | public |
| POST /auth/logout | – | 204 | any |
| GET /auth/me | – | `MeOut {user, permissions[], csrfToken}` | any |
| POST /auth/change-password | `ChangePasswordIn` | 204 | any |
| GET /users | `?role=` | `UserOut[]` | admin |
| POST /users | `UserCreateIn` | `UserOut` | admin |
| PATCH /users/{id} | `UserPatchIn` | `UserOut` | admin |
| GET /dashboard | `?courseId&date=YYYY-MM-DD` | `DashboardOut` | admin, teacher |
| GET /students | `?search&courseId&consent=ACTIVE\|WITHDRAWN\|NONE&biometric=ENROLLED\|NOT_ENROLLED&page&pageSize` | `Page<StudentOut>` | admin, teacher(scoped) |
| POST /students | `StudentIn` | `StudentOut` | admin |
| GET /students/{id} | – | `StudentDetailOut` | admin, teacher(scoped) |
| PATCH /students/{id} | `StudentPatchIn` | `StudentOut` | admin |
| POST /students/{id}/consents | `ConsentIn` | `StudentDetailOut` | admin |
| POST /students/{id}/consents/withdraw | `ReasonIn` | `StudentDetailOut` | admin |
| POST /students/{id}/enrollment | – | `EnrollmentStartOut` | admin (503 if engine not ready, 409 if no consent) |
| POST /enrollments/{id}/frames | multipart `file` (JPEG) | `FrameQualityOut` | admin |
| POST /enrollments/{id}/complete | – | `EnrollmentCompleteOut` | admin |
| DELETE /enrollments/{id} | – | 204 | admin |
| GET /courses | `?includeArchived=false` | `CourseOut[]` | admin, teacher(scoped) |
| POST /courses | `CourseIn` | `CourseOut` | admin |
| GET /courses/{id} | – | `CourseDetailOut` | admin, teacher(scoped) |
| PATCH /courses/{id} | `CoursePatchIn` (`archived:true` → 409 if active session) | `CourseOut` | admin |
| POST/DELETE /courses/{id}/students/{studentId} | – | `CourseDetailOut` | admin |
| POST/DELETE /courses/{id}/teachers/{teacherId} | – | `CourseDetailOut` | admin |
| GET /sessions | `?courseId&status=ACTIVE\|CLOSED&from&to&teacherId&page&pageSize` | `Page<SessionOut>` | admin, teacher(scoped) |
| POST /sessions | `SessionStartIn {courseId, livenessMode}` | `SessionOut` (freezes roster snapshot) | admin, teacher |
| GET /sessions/{id} | – | `SessionDetailOut` | scoped |
| POST /sessions/{id}/pause, /resume | – | `SessionOut` | scoped |
| POST /sessions/{id}/close | – | `CloseSessionOut` (idempotent) | scoped |
| POST /sessions/{id}/frames | multipart `file` (JPEG ≤1.5 MB), `sequence`, `capturedAt` | `FrameResultOut` | scoped |
| GET /sessions/{id}/decisions | `?limit=30` | `DecisionOut[]` | scoped |
| PUT /sessions/{id}/attendance/{studentId} | `ManualMarkIn {status, reason, expectedVersion}` | `SessionAttendanceRow` | scoped |
| GET /sessions/{id}/attendance.csv | – | CSV | scoped |
| GET /reviews | `?status&sessionId&reason&page&pageSize` | `Page<ReviewOut>` | scoped |
| POST /reviews/{id}/resolve | `ReviewResolveIn {action, studentId?, reason, expectedVersion}` | `ReviewOut` | scoped |
| GET /reports/attendance | `?courseId&studentId&from&to&includeOpen=false` | `ReportOut` | admin, teacher(scoped) |
| GET /reports/attendance.csv | same | CSV (formula-injection escaped) | admin, teacher(scoped) |
| GET /engine/status | – | `EngineStatusOut` | any |
| GET /evaluation-runs | `?kind` | `EvaluationRunOut[]` | admin, evaluator |
| POST /evaluation-runs | `EvaluationRunIn` | `EvaluationRunOut` | admin, evaluator |
| GET /evaluation-runs/{id} | – | `EvaluationRunOut` | admin, evaluator |
| GET /configs | – | `ModelConfigOut[]` | admin, evaluator |
| POST /configs/publish | `ConfigPublishIn` | `ModelConfigOut` | admin |
| GET /privacy/consents | – | `ConsentRegistryRow[]` | admin |
| GET /deletion-requests | – | `DeletionRequestOut[]` | admin |
| POST /deletion-requests | `DeletionRequestIn` | `DeletionRequestOut` | admin |
| POST /deletion-requests/{id}/execute | – | `DeletionRequestOut` | admin |
| GET /audit-logs | `?actor&action&resourceType&from&to&page&pageSize` | `Page<AuditOut>` | admin |
| GET /settings | – | `SettingsOut` | any |
| PATCH /settings | `SettingsPatchIn` (`confirm:true` required for dangerous changes) | `SettingsOut` | admin |

## Live frame track statuses
`DETECTING`, `QUALITY_ISSUE`, `CHECKING_LIVENESS`, `CHALLENGE`, `VERIFIED`, `UNKNOWN`, `REVIEW`, `SPOOF_SUSPECTED`, `ALREADY_MARKED`, `NOT_ELIGIBLE`.
`label` (student name) is only present when status is `VERIFIED` or `ALREADY_MARKED`. Challenge actions: `BLINK`, `TURN_LEFT`, `TURN_RIGHT`.

## Liveness modes
`NONE` (evaluation only; never auto-marks), `ACTIVE`, `PASSIVE`, `HYBRID` (passive gate → active challenge when uncertain), `STRICT` (both required).
