// Hand-written mirrors of backend/app/schemas.py (camelCase wire format).
// Timestamps are UTC ISO-8601 strings.

export type UUID = string;
export type ISODate = string;

export type Role = "ADMIN" | "TEACHER" | "EVALUATOR";

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

// ---------------------------------------------------------------- auth
export interface UserOut {
  id: UUID;
  email: string;
  fullName: string;
  role: Role;
  active: boolean;
  mustChangePassword: boolean;
}

export interface MeOut {
  user: UserOut;
  permissions: string[];
  csrfToken: string;
  sessionToken?: string | null;
}

export interface LoginIn {
  email: string;
  password: string;
}

export interface UserCreateIn {
  email: string;
  fullName: string;
  role: Role;
  password: string;
}

// ---------------------------------------------------------------- students
export interface CourseRef {
  id: UUID;
  code: string;
  name: string;
}

export type StudentStatus = "NOT_ENROLLED" | "ENROLLED" | "WITHDRAWN" | "DELETED";
export type ConsentState = "ACTIVE" | "WITHDRAWN" | "NONE";
export type BiometricStatus = "NOT_ENROLLED" | "ENROLLED" | "EXPIRED";

export interface StudentOut {
  id: UUID;
  name: string;
  rollNumber: string;
  email: string | null;
  status: StudentStatus;
  courses: CourseRef[];
  consent: ConsentState;
  biometricStatus: BiometricStatus;
  lastAttendanceAt: ISODate | null;
  createdAt: ISODate;
}

export interface ConsentOut {
  id: UUID;
  policyVersion: string;
  consentReference: string;
  grantedAt: ISODate;
  withdrawnAt: ISODate | null;
  retentionUntil: ISODate;
}

export interface TemplateInfo {
  modelVersion: string;
  imageCount: number;
  createdAt: ISODate;
  expiresAt: ISODate;
}

export interface AttendanceHistoryRow {
  sessionId: UUID;
  courseCode: string;
  startedAt: ISODate;
  status: AttendanceStatus;
  source: AttendanceSource | null;
  markedAt: ISODate | null;
}

export interface StudentDetailOut extends StudentOut {
  consents: ConsentOut[];
  template: TemplateInfo | null;
  attendanceHistory: AttendanceHistoryRow[];
}

export interface StudentIn {
  name: string;
  rollNumber: string;
  email?: string | null;
  courseIds: UUID[];
}

export type StudentPatchIn = Partial<StudentIn>;

export interface ConsentIn {
  consentReference: string;
  policyVersion: string;
  grantedAt: ISODate;
  retentionUntil: ISODate;
}

export interface ReasonIn {
  reason: string;
}

// ---------------------------------------------------------------- enrollment
export interface EnrollmentStartOut {
  enrollmentId: string;
  requiredImages: number;
  modelVersion: string;
}

export interface FrameQualityOut {
  accepted: boolean;
  reason: string | null;
  acceptedCount: number;
  requiredCount: number;
  quality: Record<string, number> | null;
}

export interface EnrollmentCompleteOut {
  studentId: UUID;
  imageCount: number;
  modelVersion: string;
  replacedPrevious: boolean;
}

// ---------------------------------------------------------------- courses
export interface TeacherRef {
  id: UUID;
  fullName: string;
  email: string;
}

export interface SessionBrief {
  id: UUID;
  status: SessionStatus;
  startedAt: ISODate;
  closedAt: ISODate | null;
  present: number;
  roster: number;
}

export interface CourseOut {
  id: UUID;
  code: string;
  name: string;
  archivedAt: ISODate | null;
  teachers: TeacherRef[];
  rosterCount: number;
  activeSessionId: UUID | null;
  lastSessionAt: ISODate | null;
}

export interface RosterStudent {
  id: UUID;
  name: string;
  rollNumber: string;
  status: StudentStatus;
  consent: ConsentState;
  biometricStatus: BiometricStatus;
  joinedAt: ISODate;
}

export interface CourseDetailOut extends CourseOut {
  roster: RosterStudent[];
  sessions: SessionBrief[];
}

export interface CourseIn {
  code: string;
  name: string;
  teacherIds: UUID[];
}

export interface CoursePatchIn {
  name?: string;
  archived?: boolean;
}

// ---------------------------------------------------------------- sessions
export type LivenessMode = "NONE" | "ACTIVE" | "PASSIVE" | "HYBRID" | "STRICT";
export type SessionStatus = "ACTIVE" | "CLOSED";
export type AttendanceStatus = "UNMARKED" | "PRESENT" | "ABSENT";
export type AttendanceSource = "AI" | "MANUAL" | "REVIEW" | "SYSTEM";

export interface SessionCounts {
  roster: number;
  present: number;
  absent: number;
  unmarked: number;
  pendingReviews: number;
}

export interface SessionOut {
  id: UUID;
  course: CourseRef;
  teacherName: string;
  status: SessionStatus;
  paused: boolean;
  livenessMode: LivenessMode;
  startedAt: ISODate;
  closedAt: ISODate | null;
  configVersion: string | null;
  counts: SessionCounts;
}

export interface SessionAttendanceRow {
  studentId: UUID;
  name: string;
  rollNumber: string;
  status: AttendanceStatus;
  source: AttendanceSource | null;
  markedAt: ISODate | null;
  version: number | null;
  corrected: boolean;
  pendingReview: boolean;
}

export interface SessionDetailOut extends SessionOut {
  attendance: SessionAttendanceRow[];
}

export interface SessionStartIn {
  courseId: UUID;
  livenessMode: LivenessMode;
}

export interface ManualMarkIn {
  status: "PRESENT" | "ABSENT";
  reason: string;
  expectedVersion: number | null;
}

export interface CloseSessionOut {
  session: SessionOut;
  markedAbsent: number;
  unresolvedReviews: number;
}

export type DecisionOutcome =
  | "VERIFIED"
  | "ALREADY_MARKED"
  | "UNKNOWN"
  | "LOW_QUALITY"
  | "AMBIGUOUS"
  | "CHALLENGE_REQUIRED"
  | "LIVENESS_FAILED"
  | "NOT_ELIGIBLE"
  | "ENGINE_ERROR";

export interface DecisionOut {
  id: UUID;
  trackRef: string;
  outcome: DecisionOutcome;
  reasonCode: string;
  studentName: string | null;
  score: number | null;
  livenessResult: string | null;
  createdAt: ISODate;
}

export type TrackStatus =
  | "DETECTING"
  | "QUALITY_ISSUE"
  | "CHECKING_LIVENESS"
  | "CHALLENGE"
  | "VERIFIED"
  | "UNKNOWN"
  | "REVIEW"
  | "SPOOF_SUSPECTED"
  | "ALREADY_MARKED"
  | "NOT_ELIGIBLE";

export interface BoxOut {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ChallengeOut {
  action: "BLINK" | "TURN_LEFT" | "TURN_RIGHT" | string;
  expiresAt: ISODate;
}

export interface TrackOut {
  trackId: string;
  box: BoxOut;
  status: TrackStatus;
  label?: string | null;
  message?: string | null;
  challenge?: ChallengeOut | null;
  decisionId?: UUID | null;
}

export interface FrameResultOut {
  frameSequence: number;
  processed: boolean;
  droppedReason?: string | null;
  tracks: TrackOut[];
  counts: SessionCounts;
  latencyMs?: number | null;
}

// ---------------------------------------------------------------- reviews
export type ReviewStatus = "PENDING" | "RESOLVED" | "DISMISSED";

export interface ReviewOut {
  id: UUID;
  sessionId: UUID;
  courseCode: string;
  decisionEventId: UUID;
  reason: string;
  status: ReviewStatus;
  candidateId: UUID | null;
  candidateName: string | null;
  candidateRollNumber: string | null;
  score: number | null;
  livenessResult: string | null;
  createdAt: ISODate;
  resolvedAt: ISODate | null;
  resolution: string | null;
  resolutionNote: string | null;
  reviewerName: string | null;
  version: number;
}

export interface ReviewResolveIn {
  action: "MARK_PRESENT" | "DISMISS" | "REQUEST_RETRY";
  studentId?: UUID | null;
  reason: string;
  expectedVersion: number;
}

// ---------------------------------------------------------------- dashboard / reports
export interface KpiOut {
  enrolledStudents: number;
  sessionsToday: number;
  presentToday: number;
  pendingReviews: number;
}

export interface TrendPoint {
  date: string;
  present: number;
  eligible: number;
  rate: number | null;
}

export interface DashboardOut {
  kpis: KpiOut;
  trend: TrendPoint[];
  todaySessions: SessionOut[];
  recentReviews: ReviewOut[];
}

export interface ReportSummary {
  sessions: number;
  opportunities: number;
  present: number;
  absent: number;
  pending: number;
  attendanceRate: number | null;
  denominator: number;
}

export interface CourseComparison {
  courseCode: string;
  courseName: string;
  sessions: number;
  present: number;
  eligible: number;
  rate: number | null;
}

export interface StudentReportRow {
  studentId: UUID;
  name: string;
  rollNumber: string;
  present: number;
  absent: number;
  eligible: number;
  rate: number | null;
}

export interface ReportOut {
  summary: ReportSummary;
  trend: TrendPoint[];
  courses: CourseComparison[];
  students: StudentReportRow[];
  includeOpen: boolean;
}

// ---------------------------------------------------------------- engine / AI lab
export interface ComponentStatus {
  name: string;
  ready: boolean;
  detail: string;
  version?: string | null;
}

export interface EngineStatusOut {
  ready: boolean;
  components: ComponentStatus[];
  activeConfig: Record<string, unknown> | null;
  availableLivenessModes: LivenessMode[];
}

export type EvaluationKind = "RECOGNITION" | "LIVENESS" | "PERFORMANCE" | "FAIRNESS" | "ROBUSTNESS";

export interface EvaluationRunIn {
  name: string;
  kind: EvaluationKind;
  datasetVersion: string;
  split: "validation" | "test";
  configVersion?: string | null;
  modelVersion?: string | null;
  hardware?: string | null;
  isSynthetic: boolean;
  results: Record<string, unknown>;
}

export interface EvaluationRunOut {
  id: UUID;
  name: string;
  kind: EvaluationKind;
  datasetVersion: string;
  split: "validation" | "test";
  configVersion: string | null;
  modelVersion: string | null;
  hardware: string | null;
  status: string;
  isSynthetic: boolean;
  results: Record<string, unknown>;
  createdAt: ISODate;
}

export interface ModelConfigOut {
  id: UUID;
  version: string;
  detectorModel: string;
  recognizerModel: string;
  tReject: number;
  tAccept: number;
  margin: number;
  temporalFrames: number;
  livenessPolicy: Record<string, unknown>;
  validated: boolean;
  validationRunId: UUID | null;
  reason: string | null;
  isActive: boolean;
  publishedAt: ISODate | null;
  createdAt: ISODate;
}

export interface ConfigPublishIn {
  version: string;
  tReject: number;
  tAccept: number;
  margin: number;
  temporalFrames: number;
  livenessPolicy: Record<string, unknown>;
  validationRunId: UUID;
  reason: string;
}

// ---------------------------------------------------------------- privacy / audit / settings
export interface DeletionRequestIn {
  studentId: UUID;
  scope: "BIOMETRIC" | "FULL";
  reason: string;
}

export interface DeletionRequestOut {
  id: UUID;
  studentId: UUID | null;
  studentRef: string;
  scope: "BIOMETRIC" | "FULL";
  status: "REQUESTED" | "COMPLETED" | "FAILED";
  reason: string | null;
  requestedAt: ISODate;
  completedAt: ISODate | null;
  outcome: Record<string, unknown> | null;
}

export interface ConsentRegistryRow {
  studentId: UUID;
  name: string;
  rollNumber: string;
  consentReference: string;
  policyVersion: string;
  grantedAt: ISODate;
  withdrawnAt: ISODate | null;
  retentionUntil: ISODate;
  hasTemplate: boolean;
  retentionOverdue: boolean;
}

export interface AuditOut {
  id: UUID;
  actorEmail: string | null;
  action: string;
  resourceType: string;
  resourceRef: string | null;
  safeMetadata: Record<string, unknown>;
  createdAt: ISODate;
}

export interface SettingsOut {
  timezone: string;
  retentionDays: number;
  cameraDefault: string | null;
  defaultLivenessMode: LivenessMode;
  testMode: boolean;
  appEnv: string;
}

export interface SettingsPatchIn {
  retentionDays?: number;
  cameraDefault?: string | null;
  defaultLivenessMode?: LivenessMode;
  testMode?: boolean;
  confirm?: boolean;
}
