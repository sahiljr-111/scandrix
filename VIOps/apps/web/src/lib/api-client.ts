import type { RepositoryRecord } from '@scandrix/shared-types';

const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_BASE_URL ?? process.env.API_BASE_URL ?? 'http://localhost:4000';

interface FetchOptions extends RequestInit {
  /** Disable Next.js cache for live data. Default true. */
  noCache?: boolean;
}

/**
 * HTTP error preserving the response status code so callers (login flow,
 * middleware-style redirects) can distinguish 401 / 403 from other failures.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * On the server (Next.js Server Components / Route Handlers), `fetch` does NOT
 * automatically forward the incoming request's cookies. We pull the session
 * cookie out of `next/headers` and inject it into the outgoing API call so
 * the JwtStrategy on the NestJS side can find it.
 *
 * On the browser, `credentials: 'include'` is enough — the cookie is on the
 * same site and the API's CORS config allows credentialed cross-origin
 * requests from the dev origin.
 */
async function getServerCookieHeader(): Promise<string | null> {
  if (typeof window !== 'undefined') return null;
  try {
    // Dynamic import keeps the bundler from trying to ship `next/headers`
    // into client-side code. The module only exists in the server runtime.
    const mod = await import('next/headers');
    const jar = mod.cookies();
    const all = jar.getAll();
    if (all.length === 0) return null;
    return all.map((c) => `${c.name}=${c.value}`).join('; ');
  } catch {
    // Outside the request scope (e.g. background scripts) — no cookie to send.
    return null;
  }
}

async function request<T>(path: string, options: FetchOptions = {}): Promise<T> {
  const { noCache = true, ...init } = options;
  const url = `${API_BASE_URL}/api/v1${path}`;
  const serverCookie = await getServerCookieHeader();

  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(serverCookie ? { cookie: serverCookie } : {}),
      ...(init.headers ?? {}),
    },
    ...(noCache ? { cache: 'no-store' as const } : {}),
  });

  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    // NestJS error bodies look like { statusCode, message, code, path, … }.
    // Surface just `message` so toasts and form errors read cleanly. Fall
    // back to the raw body then to HTTP status text.
    let message = res.statusText || `Request failed (${res.status})`;
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { message?: unknown };
        if (typeof parsed?.message === 'string' && parsed.message.length > 0) {
          message = parsed.message;
        } else if (Array.isArray(parsed?.message) && parsed.message.length > 0) {
          message = parsed.message.join('; ');
        } else {
          message = raw;
        }
      } catch {
        message = raw;
      }
    }
    throw new ApiError(message, res.status);
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

// ---- Auth (Phase 1 RBAC) ----

export type UserRole = 'NORMAL' | 'DEVOPS';

export interface CurrentUserInfo {
  id: string;
  email: string;
  role: UserRole;
  displayName: string | null;
  isActive: boolean;
  totpEnabled: boolean;
}

/**
 * Phase 3 login response — either a fully-issued session, a TOTP challenge
 * (DEVOPS user with TOTP enabled), or an enrollment prompt (DEVOPS user who
 * hasn't enrolled yet).
 *
 * On `requiresTotp: true` the backend has set the challenge cookie; the UI
 * pushes to /login/totp and calls `loginTotp`.
 * On `requiresEnrollment: true` we already have a real session; we redirect
 * to /setup-2fa as a hard wall until the user enrolls.
 */
export type LoginResponse =
  | { user: CurrentUserInfo; requiresEnrollment: boolean }
  | { requiresTotp: true };

export async function login(email: string, password: string): Promise<LoginResponse> {
  return request('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export async function loginTotp(code: string): Promise<{ user: CurrentUserInfo }> {
  return request('/auth/login/totp', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function logout(): Promise<void> {
  await request('/auth/logout', { method: 'POST' });
}

export async function getCurrentUser(): Promise<CurrentUserInfo> {
  return request('/auth/me');
}

/** Returns { otpauthUrl, qrCodeDataUrl } so the UI can render the QR + manual key. */
export async function startTotpSetup(): Promise<{
  otpauthUrl: string;
  qrCodeDataUrl: string;
}> {
  return request('/auth/totp/setup', { method: 'POST' });
}

export async function confirmTotpSetup(code: string): Promise<{ ok: true }> {
  return request('/auth/totp/confirm', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function disableTotp(code: string): Promise<{ ok: true }> {
  return request('/auth/totp/disable', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

// ---- Phase 3: User management (DEVOPS-only) ----

export interface UserAssignedRepo {
  id: string;
  fullName: string;
}

export interface ManagedUser {
  id: string;
  email: string;
  role: UserRole;
  displayName: string | null;
  isActive: boolean;
  totpEnabled: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  assignedRepositories: UserAssignedRepo[];
}

export async function listUsers(): Promise<{ items: ManagedUser[]; total: number }> {
  return request('/users');
}

export async function getUser(id: string): Promise<ManagedUser> {
  return request(`/users/${id}`);
}

export async function createUser(input: {
  email: string;
  password: string;
  role: UserRole;
  displayName?: string;
}): Promise<ManagedUser> {
  return request('/users', { method: 'POST', body: JSON.stringify(input) });
}

export async function updateUser(
  id: string,
  patch: { displayName?: string; isActive?: boolean },
): Promise<ManagedUser> {
  return request(`/users/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

export async function changeUserRole(id: string, role: UserRole): Promise<ManagedUser> {
  return request(`/users/${id}/role`, { method: 'POST', body: JSON.stringify({ role }) });
}

export async function resetUserPassword(id: string, password: string): Promise<{ ok: true }> {
  return request(`/users/${id}/reset-password`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export async function resetUserTotp(id: string): Promise<{ ok: true }> {
  return request(`/users/${id}/totp-reset`, { method: 'POST' });
}

export async function assignUserToRepo(userId: string, repoRef: string): Promise<ManagedUser> {
  return request(`/users/${userId}/assignments`, {
    method: 'POST',
    body: JSON.stringify({ repoRef }),
  });
}

/**
 * Phase 4 multi-assign: removes a single (user, repo) assignment row. Both
 * args are required — the legacy single-arg unassign cleared whoever was
 * the owner, which doesn't make sense when there are multiple assignees.
 */
export async function unassignRepo(userId: string, repoRef: string): Promise<{ ok: true }> {
  return request(
    `/users/${userId}/assignments/${encodeURIComponent(repoRef)}`,
    { method: 'DELETE' },
  );
}

export async function deactivateUser(id: string): Promise<ManagedUser> {
  return request(`/users/${id}`, { method: 'DELETE' });
}

// ---- Phase 3: Audit log ----

export interface AuditLogEntry {
  id: string;
  action: string;
  actor:
    | {
        id: string;
        email: string;
        displayName: string | null;
        role: UserRole;
      }
    | null;
  actorEmail: string | null;
  subjectType: string | null;
  subjectId: string | null;
  payload: unknown;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

export async function listAuditLog(params: {
  take?: number;
  action?: string;
  actorId?: string;
} = {}): Promise<{ entries: AuditLogEntry[] }> {
  const search = new URLSearchParams();
  if (params.take) search.set('take', String(params.take));
  if (params.action) search.set('action', params.action);
  if (params.actorId) search.set('actorId', params.actorId);
  const qs = search.toString();
  return request(`/audit${qs ? `?${qs}` : ''}`);
}

// ---- Repositories ----

export async function listRepositories(): Promise<{ items: RepositoryRecord[]; total: number }> {
  return request('/repositories');
}

export async function getRepository(id: string): Promise<RepositoryRecord> {
  return request(`/repositories/${id}`);
}

export async function onboardRepository(input: {
  url: string;
  defaultBranch?: string;
  description?: string;
  patToken: string;
}): Promise<RepositoryRecord> {
  return request('/repositories', {
    method: 'POST',
    body: JSON.stringify({ ...input, authProviderKind: 'PAT' }),
  });
}

export async function deleteRepository(id: string): Promise<void> {
  await request(`/repositories/${id}`, { method: 'DELETE' });
}

export interface RemoteBranch {
  name: string;
  sha: string;
}

/**
 * Live-fetches branch heads from the repository's origin. Used by the scan
 * trigger to populate the branch dropdown. Backed by `git ls-remote --heads`
 * on the API — single HTTPS round-trip per call, no GitHub REST quota.
 */
export async function listRepositoryBranches(
  repositoryId: string,
): Promise<{ items: RemoteBranch[]; total: number }> {
  return request(`/repositories/${repositoryId}/branches`);
}

// ---- Scans ----

export interface ScanSummary {
  id: string;
  repositoryId: string;
  branch: string;
  commitSha: string | null;
  status: string;
  trigger: string;
  environment: DbEnvironment;
  workspacePath: string | null;
  errorMessage: string | null;
  stats: Record<string, unknown> | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  isPipelineCompleted?: boolean;
}

export interface ScanDetail extends ScanSummary {
  services: Array<{
    id: string;
    name: string;
    relativePath: string;
    hasSequelize: boolean;
    sequelizeVersion: string | null;
    modelsDirPath: string | null;
    migrationsDirPath: string | null;
    packageJsonName: string | null;
    packageJsonVersion: string | null;
    nodeEngine: string | null;
    dbConfigPaths: string[];
    models: Array<{
      id: string;
      modelName: string;
      tableName: string;
      filePath: string;
      definitionStyle: string;
      timestamps: boolean;
      paranoid: boolean;
      underscored: boolean;
      columns: Array<{
        id: string;
        fieldName: string;
        columnName: string;
        rawType: string;
        normalizedType: unknown;
        allowNull: boolean;
        primaryKey: boolean;
        unique: unknown;
        autoIncrement: boolean;
        defaultValueRaw: string | null;
        defaultValueKind: string | null;
      }>;
      indexes: Array<{
        id: string;
        name: string | null;
        fields: string[];
        unique: boolean;
      }>;
    }>;
  }>;
}

export async function listScans(repositoryId?: string): Promise<{
  items: ScanSummary[];
  total: number;
}> {
  const q = repositoryId ? `?repositoryId=${encodeURIComponent(repositoryId)}` : '';
  return request(`/scans${q}`);
}

export async function getScan(id: string): Promise<ScanDetail> {
  return request(`/scans/${id}`);
}

export async function createScan(input: {
  repositoryId: string;
  branch?: string;
}): Promise<ScanSummary> {
  return request('/scans', { method: 'POST', body: JSON.stringify(input) });
}

export async function deleteScan(id: string): Promise<void> {
  await request(`/scans/${id}`, { method: 'DELETE' });
}

// ---- Database connections (Phase 2 — global registry) ----

export type DbEnvironment = 'STAGING' | 'PRODUCTION' | 'OTHER';
export type RdsResourceType = 'DB_INSTANCE' | 'AURORA_CLUSTER';

export interface DatabaseSummary {
  id: string;
  label: string;
  environment: DbEnvironment;
  host: string;
  port: number;
  username: string;
  databaseName: string;
  passwordRef: string;
  notes: string | null;
  awsRegion: string | null;
  rdsResourceType: RdsResourceType | null;
  rdsDbInstanceIdentifier: string | null;
  rdsDbClusterIdentifier: string | null;
  rdsInstanceIdentifierForHealth: string | null;
  lastInspectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Backwards-compat alias used by older components — same shape. */
export type TargetDbSummary = DatabaseSummary;

export async function listDatabases(
  environment?: DbEnvironment,
): Promise<{ items: DatabaseSummary[]; total: number }> {
  const q = environment ? `?environment=${environment}` : '';
  return request(`/databases${q}`);
}

export async function getDatabase(id: string): Promise<DatabaseSummary> {
  return request(`/databases/${id}`);
}

export async function createDatabase(input: {
  label: string;
  environment: DbEnvironment;
  host: string;
  port: number;
  username: string;
  databaseName: string;
  password: string;
  notes?: string;
  awsRegion?: string | null;
  rdsResourceType?: RdsResourceType | null;
  rdsDbInstanceIdentifier?: string | null;
  rdsDbClusterIdentifier?: string | null;
  rdsInstanceIdentifierForHealth?: string | null;
}): Promise<DatabaseSummary> {
  return request(`/databases`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateDatabase(
  id: string,
  input: Partial<{
    label: string;
    environment: DbEnvironment;
    host: string;
    port: number;
    username: string;
    databaseName: string;
    password: string;
    notes: string;
    awsRegion: string | null;
    rdsResourceType: RdsResourceType | null;
    rdsDbInstanceIdentifier: string | null;
    rdsDbClusterIdentifier: string | null;
    rdsInstanceIdentifierForHealth: string | null;
  }>,
): Promise<DatabaseSummary> {
  return request(`/databases/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function testDatabaseConnection(input: {
  host: string;
  port: number;
  username: string;
  databaseName: string;
  password: string;
}): Promise<{ ok: boolean; serverVersion?: string; message?: string }> {
  return request(`/databases/test-connection`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function deleteDatabase(id: string): Promise<void> {
  await request(`/databases/${id}`, { method: 'DELETE' });
}

/** Triggers a fresh schema inspection for a connection (re-fetch schema). */
export async function triggerDatabaseInspection(
  id: string,
): Promise<{ snapshotId: string; status: string }> {
  return request(`/databases/${id}/inspect`, { method: 'POST' });
}

// ---- Repository ↔ database attachment ----

export async function listRepositoryDatabases(
  repositoryId: string,
): Promise<{ items: DatabaseSummary[]; total: number }> {
  return request(`/repositories/${repositoryId}/databases`);
}

export async function attachDatabaseToRepository(
  repositoryId: string,
  databaseId: string,
): Promise<void> {
  await request(`/repositories/${repositoryId}/databases/${databaseId}`, { method: 'POST' });
}

export async function detachDatabaseFromRepository(
  repositoryId: string,
  databaseId: string,
): Promise<void> {
  await request(`/repositories/${repositoryId}/databases/${databaseId}`, { method: 'DELETE' });
}

// Back-compat shims — keep old names so existing imports compile during the transition.
export const listTargetDatabases = listRepositoryDatabases;
export const triggerInspection = (_repositoryId: string, targetDbId: string) =>
  triggerDatabaseInspection(targetDbId);
export const deleteTargetDatabase = (_repositoryId: string, id: string) => deleteDatabase(id);

// ---- Drift reports (Phase 2) ----

export type DriftSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';

/**
 * Metadata for one database covered by a presence-based drift report.
 * A drift report is per-scan now and unions all the environment's attached DBs.
 */
export interface DriftCoveredDatabase {
  id: string;
  label: string;
  environment: DbEnvironment;
  host: string;
  databaseName: string;
  tableCount: number;
  columnCount: number;
}

export interface DriftReportSummary {
  id: string;
  scanId: string;
  snapshotId: string | null;
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  findingsTotal: number;
  databasesCovered: number;
  bySeverity: Record<DriftSeverity, number> | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  databases: DriftCoveredDatabase[];
}

export interface DriftFindingItem {
  id: string;
  severity: DriftSeverity;
  category: string;
  modelName: string | null;
  tableName: string | null;
  columnName: string | null;
  indexName: string | null;
  modelValue: unknown;
  dbValue: unknown;
  message: string;
  recommendation: string;
}

export interface DriftReportDetail extends DriftReportSummary {
  findings: DriftFindingItem[];
}

export async function listDriftReports(
  scanId: string,
): Promise<{ items: DriftReportSummary[]; total: number }> {
  return request(`/scans/${scanId}/drift-reports`);
}

export async function getDriftReport(
  reportId: string,
  filters: { severities?: DriftSeverity[]; category?: string; tableName?: string } = {},
): Promise<DriftReportDetail> {
  const params = new URLSearchParams();
  if (filters.severities && filters.severities.length > 0) {
    params.set('severity', filters.severities.join(','));
  }
  if (filters.category) params.set('category', filters.category);
  if (filters.tableName) params.set('tableName', filters.tableName);
  const qs = params.toString();
  return request(`/drift-reports/${reportId}${qs ? `?${qs}` : ''}`);
}

// ---- Query analysis (Phase 3) ----

export type QueryFindingSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';

export type QueryFindingCategory =
  | 'SQL_INJECTION'
  | 'RAW_QUERY_DYNAMIC_INPUT'
  | 'SELECT_STAR'
  | 'MISSING_WHERE'
  | 'MISSING_LIMIT'
  | 'OFFSET_PAGINATION'
  | 'LIKE_LEADING_WILDCARD'
  | 'DESTRUCTIVE_MISSING_WHERE'
  | 'N_PLUS_ONE'
  | 'TRANSACTION_MISUSE'
  | 'PARSE_UNAVAILABLE';

export interface QueryFindingItem {
  id: string;
  severity: QueryFindingSeverity;
  category: QueryFindingCategory | string;
  filePath: string;
  lineNumber: number;
  columnNumber: number | null;
  methodName: string | null;
  receiverName: string | null;
  snippet: string | null;
  sqlText: string | null;
  message: string;
  recommendation: string;
}

export interface QueryAnalysisDetail {
  id: string;
  scanId: string;
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  findingsTotal: number;
  bySeverity: Record<QueryFindingSeverity, number> | null;
  byCategory: Record<string, number> | null;
  filesAnalyzed: number;
  filesSkipped: number;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  findings: QueryFindingItem[];
}

export async function getQueryAnalysis(
  scanId: string,
  filters: {
    severities?: QueryFindingSeverity[];
    category?: string;
    filePath?: string;
    limit?: number;
  } = {},
): Promise<QueryAnalysisDetail> {
  const params = new URLSearchParams();
  if (filters.severities && filters.severities.length > 0) {
    params.set('severity', filters.severities.join(','));
  }
  if (filters.category) params.set('category', filters.category);
  if (filters.filePath) params.set('filePath', filters.filePath);
  if (filters.limit) params.set('limit', String(filters.limit));
  const qs = params.toString();
  return request(`/scans/${scanId}/query-analysis${qs ? `?${qs}` : ''}`);
}

export async function listQueryAnalysisFiles(
  scanId: string,
): Promise<{ items: string[]; total: number }> {
  return request(`/scans/${scanId}/query-analysis/files`);
}

// ---- Optimization (Phase 4) ----

export type OptimizationSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
export type OptimizationArea = 'INDEX' | 'SCHEMA';

export interface OptimizationReportSummary {
  id: string;
  scanId: string;
  snapshotId: string;
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  healthScore: number | null;
  indexingScore: number | null;
  optimizationScore: number | null;
  findingsTotal: number;
  bySeverity: Record<OptimizationSeverity, number> | null;
  byCategory: Record<string, number> | null;
  byArea: Record<OptimizationArea, number> | null;
  queryCallSites: number;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  targetDb: { id: string; label: string; host: string; databaseName: string };
}

export interface OptimizationFindingItem {
  id: string;
  severity: OptimizationSeverity;
  area: OptimizationArea;
  category: string;
  tableName: string | null;
  columnName: string | null;
  indexName: string | null;
  columns: string[] | null;
  details: Record<string, unknown> | null;
  impactEstimate: { impact: 'high' | 'medium' | 'low'; notes: string } | null;
  message: string;
  recommendation: string;
  suggestedSql: string | null;
}

export interface OptimizationReportDetail extends OptimizationReportSummary {
  findings: OptimizationFindingItem[];
}

export async function listOptimizationReports(
  scanId: string,
): Promise<{ items: OptimizationReportSummary[]; total: number }> {
  return request(`/scans/${scanId}/optimization-reports`);
}

export async function getOptimizationReport(
  reportId: string,
  filters: {
    severities?: OptimizationSeverity[];
    area?: OptimizationArea;
    category?: string;
    tableName?: string;
  } = {},
): Promise<OptimizationReportDetail> {
  const params = new URLSearchParams();
  if (filters.severities && filters.severities.length > 0) {
    params.set('severity', filters.severities.join(','));
  }
  if (filters.area) params.set('area', filters.area);
  if (filters.category) params.set('category', filters.category);
  if (filters.tableName) params.set('tableName', filters.tableName);
  const qs = params.toString();
  return request(`/optimization-reports/${reportId}${qs ? `?${qs}` : ''}`);
}

// ---- AI (Phase 5) ----

export type AiFindingKind = 'DRIFT' | 'QUERY' | 'OPTIMIZATION';
export type AiProviderKind = 'GEMINI' | 'CLAUDE' | 'OPENAI';

export interface AiRecommendationResponse {
  id: string;
  kind: AiFindingKind;
  findingId: string;
  provider: AiProviderKind;
  model: string;
  summary: string;
  saferAlternative: string | null;
  productionImpact: string | null;
  notes: string | null;
  inputTokens: number;
  outputTokens: number;
  errorMessage: string | null;
  createdAt: string;
}

/** Read the last stored insight. Returns null when none exists yet. */
export async function getCachedAiRecommendation(
  kind: AiFindingKind,
  findingId: string,
): Promise<AiRecommendationResponse | null> {
  try {
    return await request<AiRecommendationResponse>(`/ai/recommendations/${kind}/${findingId}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** Scan live data / call the model and persist a fresh insight. */
export async function generateAiRecommendation(
  kind: AiFindingKind,
  findingId: string,
): Promise<AiRecommendationResponse> {
  return request(`/ai/recommendations/${kind}/${findingId}`, { method: 'POST' });
}

/** @deprecated Use getCachedAiRecommendation or generateAiRecommendation. */
export async function getAiRecommendation(
  kind: AiFindingKind,
  findingId: string,
): Promise<AiRecommendationResponse> {
  const cached = await getCachedAiRecommendation(kind, findingId);
  if (cached) return cached;
  return generateAiRecommendation(kind, findingId);
}

export interface AiConversationSummary {
  id: string;
  scanId: string | null;
  repositoryId: string | null;
  title: string | null;
  provider: AiProviderKind;
  model: string;
  totalInputTokens: number;
  totalOutputTokens: number;
  createdAt: string;
  updatedAt: string;
}

export interface AiMessageItem {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  inputTokens: number;
  outputTokens: number;
  errorMessage: string | null;
  createdAt: string;
}

export interface AiConversationDetail extends AiConversationSummary {
  messages: AiMessageItem[];
}

export async function listAiConversations(
  scanId: string,
): Promise<{ items: AiConversationSummary[]; total: number }> {
  return request(`/ai/conversations?scanId=${encodeURIComponent(scanId)}`);
}

export async function createAiConversation(input: {
  scanId?: string;
  repositoryId?: string;
  title?: string;
}): Promise<AiConversationSummary> {
  return request('/ai/conversations', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function getAiConversation(id: string): Promise<AiConversationDetail> {
  return request(`/ai/conversations/${id}`);
}

// ---- Query analyzer (Phase 6) ----

export type QueryAssessmentMode = 'NL' | 'SQL';
export type QueryRiskLevel = 'SAFE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type QueryIssueSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
export type QueryExecutionStatus =
  | 'PENDING'
  | 'PENDING_APPROVAL'
  | 'REJECTED'
  | 'QUEUED'
  | 'RUNNING'
  | 'PAUSED_FOR_LOAD'
  | 'PAUSED_FOR_WINDOW'
  | 'RESCHEDULED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export interface QueryExecutionCheckpoint {
  cursor: string | null;
  processedCount: number;
  batchSize: number | null;
  meta: Record<string, unknown> | null;
}

export interface QueryAnalyzerTargetDb {
  id: string;
  label: string;
  environment: DbEnvironment;
  host: string;
  databaseName: string;
  latestSnapshot: {
    id: string;
    completedAt: string | null;
    tableCount: number;
    columnCount: number;
  } | null;
}

export interface QueryAssessmentIssue {
  id: string;
  severity: QueryIssueSeverity;
  category: string;
  tableName: string | null;
  columnName: string | null;
  message: string;
  recommendation: string;
  details: Record<string, unknown> | null;
}

export interface QueryAssessment {
  id: string;
  targetDbId: string;
  targetDb?: {
    id: string;
    label: string;
    environment?: DbEnvironment;
    host?: string;
    databaseName: string;
  };
  snapshotId: string | null;
  mode: QueryAssessmentMode;
  userInput: string;
  intent: string | null;
  generatedSql: string;
  optimizedSql: string | null;
  rollbackSql: string | null;
  riskLevel: QueryRiskLevel;
  safetyScore: number;
  recommendations: string | null;
  estimatedImpact: {
    affectedRows: number | null;
    tableRowCount: number | null;
    lockRisk: 'none' | 'short' | 'long' | 'unknown';
    notes: string | null;
  } | null;
  executionRecommendation: string | null;
  suggestedWindow: string | null;
  monitoringNotes: string | null;
  aiProvider: string | null;
  aiModel: string | null;
  errorMessage: string | null;
  createdAt: string;
  issues: QueryAssessmentIssue[];
  executions?: QueryExecutionSummary[];
}

export interface QueryExecutionSummary {
  id: string;
  status: QueryExecutionStatus;
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  checkpointData: QueryExecutionCheckpoint | null;
  batchSize: number | null;
  attemptCount: number;
  maxExecutionDurationMs: number | null;
  windowEndsAt: string | null;
  nextEligibleAt: string | null;
  pausedAt: string | null;
  rescheduledAt: string | null;
  pausedReason: string | null;
  lastMetricsSnapshot: Record<string, unknown> | null;
  chunkingRequired: boolean;
  chunkPlan: Record<string, unknown> | null;
  lastCompletedCursor: string | null;
  chunksCompleted: number;
  totalExecutionSeconds: number;
  retryCount: number;
  lastPauseReason: string | null;
  durationMs: number | null;
  affectedRows: number | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface QueryExecutionDetail extends QueryExecutionSummary {
  assessmentId: string;
  sqlExecuted: string;
  executionLog: Record<string, unknown> | null;
  triggeredBy: string;
  approvalNote: string | null;
  rejectionReason: string | null;
  approvedAt: string | null;
  assessment?: {
    id: string;
    riskLevel: QueryRiskLevel;
    safetyScore?: number;
    targetDb: { id: string; label: string; environment?: DbEnvironment; databaseName: string };
  };
}

export async function listQueryAnalyzerTargets(): Promise<{
  items: QueryAnalyzerTargetDb[];
  total: number;
}> {
  return request('/query-analyzer/target-databases');
}

export async function analyzeQuery(input: {
  targetDbId: string;
  mode: QueryAssessmentMode;
  input: string;
}): Promise<QueryAssessment> {
  return request('/query-analyzer/analyze', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function getQueryAssessment(id: string): Promise<QueryAssessment> {
  return request(`/query-analyzer/assessments/${id}`);
}

export interface NextScheduleSlot {
  suggestedAt: string;
  occupied: Array<{ scheduledAt: string; status: string }>;
}

/**
 * Asks the server for the next free 1-hour scheduling slot on a target DB,
 * plus the list of currently-occupied slots. Used to pre-fill the
 * scheduled-time picker for HIGH/MEDIUM/CRITICAL queries.
 */
export async function getNextScheduleSlot(targetDbId: string): Promise<NextScheduleSlot> {
  return request(`/query-analyzer/target-databases/${targetDbId}/next-slot`);
}

/**
 * DEVOPS direct-execute path. NORMAL users will get 403 — they use
 * submitAssessmentForReview.
 *
 * Phase 4 step-up: when the assessment is HIGH/CRITICAL the API rejects
 * the request unless `stepUpTotpCode` is provided and verifies against
 * the DEVOPS user's current TOTP secret.
 */
export async function executeAssessment(
  id: string,
  input: { scheduledAt?: string; approvalNote?: string; stepUpTotpCode?: string; chunkSize?: number },
): Promise<QueryExecutionDetail> {
  return request(`/query-analyzer/assessments/${id}/execute`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** Phase 2 — NORMAL user submits a query for DEVOPS approval. */
export async function submitAssessmentForReview(
  id: string,
  input: { scheduledAt?: string; approvalNote?: string; chunkSize?: number },
): Promise<QueryExecutionDetail> {
  return request(`/query-analyzer/assessments/${id}/submit-for-review`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/**
 * Phase 2 — DEVOPS approves a PENDING_APPROVAL execution.
 *
 * Phase 4 step-up: HIGH/CRITICAL risk assessments require a freshly-typed
 * TOTP code at approval time (in addition to the session). The API returns
 * 400 if `stepUpTotpCode` is missing for those, 403 if the code is wrong.
 */
export async function approveQueryExecution(
  id: string,
  input?: { scheduledAt?: string; stepUpTotpCode?: string; chunkSize?: number },
): Promise<QueryExecutionDetail> {
  return request(`/query-analyzer/executions/${id}/approve`, {
    method: 'POST',
    body: JSON.stringify(input ?? {}),
  });
}

/** Phase 2 — DEVOPS rejects a PENDING_APPROVAL execution with a reason. */
export async function rejectQueryExecution(
  id: string,
  reason: string,
): Promise<QueryExecutionDetail> {
  return request(`/query-analyzer/executions/${id}/reject`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function listQueryExecutions(
  filters: {
    targetDbId?: string;
    status?: string;
    /**
     * Phase 3 mental model:
     *   'self' (default) → your own history (used by /executions)
     *   'others' → other people's submissions, DEVOPS-only (used by /approvals)
     */
    scope?: 'self' | 'others';
  } = {},
): Promise<{
  items: Array<
    QueryExecutionSummary & {
      sqlExecuted: string;
      approvalNote: string | null;
      rejectionReason: string | null;
      triggeredBy: string;
      assessment: {
        id: string;
        riskLevel: QueryRiskLevel;
        mode: QueryAssessmentMode;
        targetDb: { id: string; label: string; environment?: DbEnvironment; databaseName: string };
      };
    }
  >;
  total: number;
}> {
  const params = new URLSearchParams();
  if (filters.targetDbId) params.set('targetDbId', filters.targetDbId);
  if (filters.status) params.set('status', filters.status);
  if (filters.scope) params.set('scope', filters.scope);
  const q = params.toString();
  return request(`/query-analyzer/executions${q ? `?${q}` : ''}`);
}

export async function getQueryExecution(id: string): Promise<QueryExecutionDetail> {
  return request(`/query-analyzer/executions/${id}`);
}

export async function cancelQueryExecution(id: string): Promise<QueryExecutionDetail> {
  return request(`/query-analyzer/executions/${id}/cancel`, { method: 'POST' });
}

/**
 * Streams an assistant reply over Server-Sent Events. Returns an async
 * iterable of decoded chunks. Caller is responsible for awaiting completion.
 */
export async function* streamAiMessage(
  conversationId: string,
  content: string,
): AsyncGenerator<{ event: 'delta' | 'done' | 'error'; data: string }, void, undefined> {
  const apiBase =
    process.env.NEXT_PUBLIC_API_BASE_URL ?? process.env.API_BASE_URL ?? 'http://localhost:4000';
  const res = await fetch(`${apiBase}/api/v1/ai/conversations/${conversationId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ content }),
  });
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    throw new Error(`AI stream ${res.status}: ${text || res.statusText}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIndex: number;
    while ((sepIndex = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.substring(0, sepIndex);
      buffer = buffer.substring(sepIndex + 2);

      let event: 'delta' | 'done' | 'error' = 'delta';
      let data = '';
      for (const line of frame.split('\n')) {
        if (line.startsWith('event: ')) {
          const e = line.substring(7).trim();
          if (e === 'delta' || e === 'done' || e === 'error') event = e;
        } else if (line.startsWith('data: ')) {
          data += line.substring(6);
        }
      }
      data = data.replace(/\\n/g, '\n');
      yield { event, data };
      if (event === 'done' || event === 'error') return;
    }
  }
}
