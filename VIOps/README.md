# Scandrix — AI-Powered Database Governance & Production Safety Platform

Scandrix is a self-hosted platform that helps engineering teams keep their MySQL databases healthy and their production migrations safe. It scans codebases for Sequelize/ORM models, inspects live MySQL schemas, detects drift between code and database, flags risky SQL via static analysis + AI, and enforces a human approval workflow for every query that touches production.

It is designed for small **DEVOPS** teams (1-2 admins) supporting **20-25 application developers** — the access model, rate limits, and operational defaults all reflect that scale.

---

## Table of contents

- [Project overview](#project-overview)
- [Architecture](#architecture)
- [System components](#system-components)
- [Core features](#core-features)
- [User roles & permissions](#user-roles--permissions)
- [Authentication & authorization](#authentication--authorization)
- [Approval workflow](#approval-workflow)
- [Repository onboarding](#repository-onboarding)
- [Scan lifecycle](#scan-lifecycle)
- [Query Analyzer workflow](#query-analyzer-workflow)
- [AI-powered features](#ai-powered-features)
- [Database & Redis usage](#database--redis-usage)
- [Security architecture](#security-architecture)
- [Concurrency & race-condition protections](#concurrency--race-condition-protections)
- [Audit logging](#audit-logging)
- [Background job processing](#background-job-processing)
- [Environment variables](#environment-variables)
- [Local development setup](#local-development-setup)
- [Running the apps](#running-the-apps)
- [Build, test, typecheck](#build-test-typecheck)
- [Production deployment](#production-deployment)
- [Monitoring & operations](#monitoring--operations)
- [Troubleshooting](#troubleshooting)
- [Folder structure](#folder-structure)
- [API overview](#api-overview)
- [Database schema](#database-schema)
- [Known limitations & roadmap](#known-limitations--roadmap)

---

## Project overview

**Problem.** Teams accumulate Sequelize/ORM models in code and live database schemas in production. They drift apart silently. Developers also write ad-hoc SQL that may be unsafe (missing `WHERE`, full table scans, schema-incompatible queries). When the team is small, ad-hoc Slack-driven approvals don't scale — and when one DEVOPS goes on leave, nothing ships.

**What Scandrix does.**

1. **Continuously inspects** repositories and target databases. Captures point-in-time snapshots of both sides.
2. **Detects drift** between Sequelize models and the actual database schema, classified by severity.
3. **Statically analyzes** SQL patterns in code (`SELECT *`, missing `WHERE`, raw user input, etc.).
4. **Generates optimization recommendations** — missing indexes, oversized columns, duplicate indexes.
5. **Provides a Query Analyzer** where developers can paste SQL (or describe intent in natural language) and get a validated, optimized, risk-scored version of their query.
6. **Enforces a two-step approval workflow** — developers submit, DEVOPS approve/reject. HIGH/CRITICAL risk requires step-up TOTP at the moment of approval.
7. **Audits every sensitive action** in an append-only log.
8. **Enriches findings with AI** (Gemini / Claude / OpenAI) — explanations, safer alternatives, conversational DBA assistant.

**What Scandrix does NOT do.** It does not auto-execute rollbacks. It does not modify your codebase. It treats Sequelize models as the source of truth — when drift is detected, the recommendation is always to fix the model, never the live DB without human review.

---

## Architecture

```mermaid
graph TB
    subgraph "Client"
        Browser[Browser]
    end

    subgraph "Web tier (Next.js — port 3000)"
        Web[Next.js app<br/>Server Components<br/>+ Middleware]
    end

    subgraph "API tier (NestJS — port 4000)"
        API[REST API<br/>Global JwtAuth + Roles guards]
        Auth[Auth module<br/>argon2 + TOTP + JWT]
        QA[Query Analyzer<br/>validator + NL→SQL]
        Audit[Audit log writer]
    end

    subgraph "Worker tier (BullMQ — single process)"
        WClone[clone.processor]
        WScan[scan.processor]
        WParse[parse.processor]
        WInspect[inspect.processor]
        WDrift[drift.processor]
        WAnalyze[analyze.processor]
        WOptimize[optimize.processor]
        WExecute[execute.processor]
        WReaper[stalled-execution-reaper]
    end

    subgraph "Data layer"
        Meta[(MySQL<br/>SCANDRIX_META<br/>Prisma)]
        Redis[(Redis<br/>BullMQ queues)]
        Target[(Target MySQL DBs<br/>your production)]
    end

    subgraph "External"
        GH[GitHub repos]
        AIProv[AI providers<br/>Gemini / Claude / OpenAI]
    end

    Browser -->|HTTPS + httpOnly cookie| Web
    Web -->|server-side fetch w/ cookies| API
    API --> Meta
    API -->|enqueue jobs| Redis
    API -->|read AI cache| AIProv

    Redis -->|deliver jobs| WClone & WScan & WParse & WInspect & WDrift & WAnalyze & WOptimize & WExecute
    WClone -->|git clone| GH
    WInspect -->|INFORMATION_SCHEMA queries| Target
    WExecute -->|approved SQL| Target
    WClone & WScan & WParse & WInspect & WDrift & WAnalyze & WOptimize & WExecute & WReaper --> Meta
```

**Design decisions worth knowing**

| Decision | Why |
|---|---|
| Monorepo with pnpm + Turbo | Shared types between API, worker, web (`@scandrix/shared-types`, `@scandrix/db`) without publishing packages. |
| NestJS for API | First-class module/DI/guard model fits the layered RBAC cleanly. Global guards close every endpoint by default; routes opt out with `@Public()`. |
| BullMQ for jobs | Redis-backed delayed jobs match the "schedule SQL for an off-peak window" requirement. |
| Prisma for the meta DB | Type-safe schema-as-code; the schema *is* the contract between API and worker. |
| Next.js App Router + Server Components | The web app forwards cookies server-side and reads data straight from the API on first paint, which keeps state simple. |
| Separate target databases | The meta DB (Prisma) stores governance state; user SQL runs against a different set of `mysql2` connections per target. |

---

## System components

| Component | Path | Responsibility |
|---|---|---|
| **API** | `apps/api` | NestJS REST API. All read+write endpoints under `/api/v1/*`. Owns auth, RBAC, approval state machine, audit writes. Enqueues background jobs. |
| **Worker** | `apps/worker` | Single BullMQ process running 8 job processors + 1 in-process reaper. Handles repo cloning, code parsing, DB inspection, drift detection, query analysis, optimization, and the actual SQL execution. |
| **Web** | `apps/web` | Next.js 14 (App Router) frontend. Server Components fetch from the API with forwarded session cookies; client components handle interactive forms (login, approve/reject, TOTP enrollment). |
| **Meta DB** | MySQL (via Prisma) | Stores users, repositories, scans, snapshots, findings, executions, audit log. ~29 tables. |
| **Redis** | (BullMQ) | Job queues + delayed-job timers. Not used as a primary cache. |
| **Target DBs** | MySQL | Customer-managed databases that Scandrix inspects + executes against. Credentials encrypted at rest with AES-256-GCM. |
| **AI providers** | Gemini / Claude / OpenAI | NL→SQL translation, finding enrichment, conversational DBA. Provider abstracted via `@scandrix/ai-providers`. |

---

## Core features

- **Repository onboarding** — connect a GitHub repo via PAT (GitHub App support stubbed in schema).
- **Multi-DB attach** — one repo can be attached to multiple target databases per environment (STAGING / PRODUCTION / OTHER).
- **Code scan** — clone, detect Node services, parse Sequelize models (DEFINE / CLASS_INIT / DECORATOR styles).
- **Schema inspection** — pull live `INFORMATION_SCHEMA` for the attached target DBs.
- **Drift detection** — structural diff between Sequelize models and DB tables; severity-classified findings.
- **Query analysis (static)** — Babel + node-sql-parser pass over the codebase; finds SQL injection risks, missing `WHERE`, `SELECT *`, etc.
- **Optimization advisor** — missing/duplicate/wrong-type indexes; column data-type recommendations.
- **Query Analyzer (live)** — paste SQL or natural language, get back validated SQL + risk score (0-100, banded `SAFE → CRITICAL`) + estimated impact + suggested run window.
- **Two-step approval workflow** — `submit → review → approve/reject → execute`. SQL hash + target DB frozen at submit; worker re-verifies before opening a connection.
- **Step-up TOTP** — HIGH/CRITICAL approvals require a freshly-typed 6-digit code on top of the session.
- **Append-only audit log** — every login, role change, repo assignment, DB CRUD, execution submit/approve/reject/ran is recorded with actor, subject, payload, IP, user-agent.
- **AI-enriched findings** — cached per `(kind, finding, model)` so the same finding can be A/B-tested across providers.
- **Conversational DBA** — SSE-streamed chat scoped to a scan or repository.

---

## User roles & permissions

Scandrix ships with two roles. Capabilities are enforced both in the UI (hidden controls) **and** the API (guards return 403/404). The API is the source of truth — the UI cannot grant capabilities it doesn't have.

| Capability | NORMAL (Developer) | DEVOPS (Admin) |
|---|:---:|:---:|
| Sign in with password | ✅ | ✅ |
| TOTP required | optional | **mandatory** |
| Step-up TOTP for HIGH/CRITICAL approvals | n/a | **mandatory** |
| View assigned repositories | ✅ (only assigned) | ✅ (all) |
| Run scans on assigned repos | ✅ | ✅ |
| Onboard / delete a repository | ❌ | ✅ |
| Register / edit / delete a target database | ❌ | ✅ |
| Attach / detach DB ↔ repo | ❌ | ✅ |
| Analyze a query (Query Analyzer) | ✅ | ✅ |
| Submit a query for review | ✅ | ✅ |
| Direct-execute a query (bypass review) | ❌ | ✅ (step-up TOTP for HIGH+) |
| Approve / reject submissions | ❌ | ✅ |
| Create / modify users | ❌ | ✅ |
| Promote / demote roles | ❌ | ✅ (last DEVOPS protected) |
| Reset another user's password / TOTP | ❌ | ✅ |
| Read audit log | ❌ | ✅ |

**Last-DEVOPS protection** — the system refuses to demote or deactivate the only remaining active DEVOPS. Enforced in `UsersService` and the CLI.

**Phase 4 multi-assign** — a single repo can be assigned to multiple NORMAL users via the `RepositoryAssignment` join table. DEVOPS bypass the table entirely (they see everything).

---

## Authentication & authorization

```mermaid
sequenceDiagram
    actor User
    participant Web
    participant API
    participant DB

    User->>Web: Open /login
    Web->>User: Email + password form
    User->>API: POST /auth/login
    API->>DB: SELECT user WHERE email
    API->>API: argon2.verify(password)

    alt password ok + DEVOPS + TOTP enabled
        API->>User: Set scandrix_totp_challenge cookie (5min)<br/>Body: { requiresTotp: true }
        Web->>User: Redirect to /login/totp
        User->>API: POST /auth/login/totp { code }
        API->>API: verify TOTP against<br/>encrypted secret in DB
        API->>User: Set scandrix_session cookie (8h)<br/>Clear challenge cookie
    else password ok + DEVOPS + TOTP not enrolled
        API->>User: Set scandrix_session cookie<br/>Body: { user, requiresEnrollment: true }
        Web->>User: Redirect to /setup-2fa
        User->>API: POST /auth/totp/setup
        API->>User: QR code + otpauth URL
        User->>API: POST /auth/totp/confirm { code }
        API->>DB: Flip totpEnabled = true
    else password ok + NORMAL
        API->>User: Set scandrix_session cookie<br/>Body: { user, requiresEnrollment: false }
    else password fail
        API->>DB: INSERT AuditLogEntry (LOGIN_FAILURE)
        API->>User: 401 Unauthorized<br/>"Invalid email or password"
    end
```

**JWT lifecycle.** The session cookie is a signed JWT (`SESSION_JWT_SECRET`, 8h default TTL). The `JwtStrategy` re-validates the user against the DB on every request — so:

- Deactivating a user takes effect on the next request, no token revocation needed.
- Changing a role takes effect on the next request.
- TOTP being admin-reset by another DEVOPS takes effect on the next request.

**Guard ordering** (`app.module.ts`, runs in registration order):
1. **PerUserThrottlerGuard** — rate-limits keyed by user id (post-auth) or IP (pre-auth).
2. **JwtAuthGuard** — validates session cookie; populates `req.user`. Routes bypass with `@Public()`.
3. **TotpEnrollmentGuard** — blocks every DEVOPS-without-TOTP request except those marked `@AllowPendingTotp()`. This is the wall that closes the "DEVOPS skipped enrollment and went straight to curl" hole.
4. **RolesGuard** — final check against `@Roles('DEVOPS')` metadata.

**TOTP details** — `otplib` (SHA-1, 6 digits, 30s step, ±2 step skew = ~150s tolerance). Secret stored AES-256-GCM-encrypted in the User row (`totpSecretCiphertext` / `totpSecretIv` / `totpSecretAuthTag`).

**Step-up TOTP** (`maybeRequireStepUpTotp` in `QueryAnalyzerService`) — when riskLevel ∈ {HIGH, CRITICAL}, the approve / direct-execute endpoint requires a fresh TOTP code in the request body. Verified server-side BEFORE any mutation, so a bad code doesn't leave half-done state. Always reads `totpEnabled` from the DB fresh — a session cookie cannot bypass a freshly-revoked TOTP.

---

## Approval workflow

The execution state machine (lives on `QueryExecution.status`):

```mermaid
stateDiagram-v2
    [*] --> PENDING_APPROVAL: NORMAL submitForReview
    [*] --> QUEUED: DEVOPS direct-execute<br/>(step-up TOTP if HIGH/CRITICAL)
    PENDING_APPROVAL --> QUEUED: DEVOPS approve<br/>(step-up TOTP if HIGH/CRITICAL)
    PENDING_APPROVAL --> REJECTED: DEVOPS reject + reason
    QUEUED --> RUNNING: worker claims (atomic)
    QUEUED --> CANCELLED: user cancels<br/>(within 60s grace window)
    QUEUED --> FAILED: reaper (60min past schedule)
    RUNNING --> COMPLETED: SQL succeeds
    RUNNING --> FAILED: SQL error / timeout
    RUNNING --> FAILED: reaper (>30min stuck)
    REJECTED --> [*]
    COMPLETED --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
```

**Race safety.** Two DEVOPS clicking Approve/Reject on the same row simultaneously is a real scenario. Both `approveExecution` and `rejectExecution` use a conditional `updateMany WHERE status='PENDING_APPROVAL'` — the loser of the race gets `updateMany.count = 0` and the API returns a clean **409 Conflict** with a "this was just actioned by another reviewer" message. Covered by tests in `approval-workflow.spec.ts`.

**Tamper protection.** At submit time we freeze:
- `frozenSqlHash` — SHA-256 of the SQL.
- `frozenTargetDbId` — which DB it was assessed against.

On approve, the API re-hashes the assessment's CURRENT SQL and target-db; if either diverged, the row is auto-rejected with an explicit reason. On execute, the worker performs the same hash check one more time before opening a DB connection — defense in depth against any mid-flight tampering with the `query_executions` row.

**Step-up TOTP.** For HIGH/CRITICAL risk, the approve / direct-execute body must include `stepUpTotpCode`. Verified against the actor's CURRENT TOTP secret in the DB (not the session). HIGH-risk submissions additionally require a `scheduledAt` (forces planning the run window).

---

## Repository onboarding

```mermaid
sequenceDiagram
    actor DEVOPS
    participant Web
    participant API
    participant CredStore as Credentials store
    participant DB
    participant GH as GitHub

    DEVOPS->>Web: /repositories/new<br/>(URL + PAT)
    Web->>API: POST /repositories
    API->>API: parseRepositoryUrl()<br/>(owner/name extraction)
    API->>CredStore: encrypt + store PAT<br/>(AES-256-GCM)
    CredStore->>DB: INSERT EncryptedCredential
    API->>DB: INSERT Repository<br/>(authCredentialRef → label)
    alt unique-constraint violation
        API->>CredStore: delete orphan credential
        API->>DEVOPS: 400 already onboarded
    end
    API->>DB: INSERT AuditLogEntry (REPO_CREATED)
    API->>DEVOPS: 201 Created

    DEVOPS->>Web: /repositories/[id] → Assign developers
    Web->>API: POST /users/:id/assignments
    API->>DB: INSERT RepositoryAssignment<br/>(idempotent via skipDuplicates)
    API->>DB: INSERT AuditLogEntry (REPO_ASSIGNED)
```

**Notes**
- The PAT is encrypted at rest. The API exposes `passwordRef` as `'[REDACTED]'` on every read; the raw token never leaves the encrypted-credentials table once stored.
- Repository assignment is many-to-many (Phase 4). Same repo can be assigned to multiple developers.
- `assignRepo` uses `createMany skipDuplicates` so concurrent "Add" clicks don't surface a unique-constraint error to the UI — only the first call emits a `REPO_ASSIGNED` audit event.

---

## Scan lifecycle

A scan starts from a repository + branch + environment and fans out through the queue.

```mermaid
flowchart LR
    Submit[POST /scans] --> Q[QUEUED]
    Q --> Clone[CLONING<br/>clone.processor]
    Clone --> Scanning[SCANNING<br/>scan.processor<br/>discover Node services]
    Scanning --> Parsing[PARSING<br/>parse.processor<br/>extract Sequelize models]
    Parsing --> Done[COMPLETED]
    Parsing --> Inspect[inspect.processor<br/>per attached target DB]
    Inspect --> Snap[DbSchemaSnapshot]
    Snap --> Drift[drift.processor<br/>model ↔ live diff]
    Snap --> QAnalysis[analyze.processor<br/>SQL pattern static analysis]
    Snap --> Optimize[optimize.processor<br/>index + schema recommendations]

    Q -.->|any failure| FAILED
    Clone -.-> FAILED
    Scanning -.-> FAILED
    Parsing -.-> FAILED
```

**Status transitions** live on `Scan.status`: `QUEUED → CLONING → SCANNING → PARSING → COMPLETED` (or `FAILED` from any stage). Each transition is a write to the DB and a structured log line in `ScanLog`.

**Idempotency.** The inspect processor silently skips duplicate `(snapshot, schema, table)` rows so stall-recovery retries don't corrupt the snapshot. The execute processor uses an atomic `updateMany QUEUED → RUNNING` so two workers can't both run the same SQL.

---

## Query Analyzer workflow

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant Web
    participant API
    participant Validator as @scandrix/query-validator
    participant AI as AI provider
    participant Worker
    participant TargetDB

    Dev->>Web: Query Analyzer page
    Dev->>API: POST /query-analyzer/analyze<br/>{ mode: NL|SQL, input, targetDbId }
    alt mode = NL
        API->>AI: translate NL → SQL<br/>(uses latest schema snapshot as context)
        AI->>API: SQL + intent
    end
    API->>Validator: parse + validate against schema
    Validator->>API: { riskLevel, safetyScore, issues, optimizedSql }
    API->>API: live INFORMATION_SCHEMA fetch<br/>for referenced tables (override stale snapshot)
    API->>Dev: QueryAssessment (risk + recommendations)

    alt NORMAL user
        Dev->>API: POST /assessments/:id/submit-for-review<br/>{ approvalNote }
        API->>Dev: QueryExecution (PENDING_APPROVAL)
        Note over Dev,API: DEVOPS gets the approval queue.
    else DEVOPS user
        Dev->>API: POST /assessments/:id/execute<br/>{ stepUpTotpCode if HIGH/CRITICAL }
        API->>Dev: QueryExecution (QUEUED)
    end

    Note over API,Worker: After approval / direct-execute…
    API->>Worker: enqueue (delayed by scheduledAt)
    Worker->>Worker: atomic claim<br/>QUEUED → RUNNING
    Worker->>Worker: re-verify frozen SQL hash<br/>+ targetDb hash
    Worker->>TargetDB: SET SESSION max_execution_time = 480000<br/>EXPLAIN (if applicable)<br/>execute SQL
    TargetDB->>Worker: result / affected rows
    Worker->>API: status COMPLETED / FAILED<br/>+ AuditLogEntry (EXECUTION_RAN)
```

**Risk levels** (`QueryRiskLevel` enum): `SAFE`, `LOW`, `MEDIUM`, `HIGH`, `CRITICAL`. **CRITICAL queries are blocked from execution entirely** — the user has to address the validator's issues and re-analyze. `HIGH` queries require both step-up TOTP at approval AND an explicit `scheduledAt` (off-peak window).

**Frozen at submit:** SQL hash + targetDb id. **Verified by worker:** before opening any DB connection. **Re-verified on approve:** against the assessment's current state (catches mid-flight tampering).

---

## AI-powered features

Three surfaces use AI, all proxied through `@scandrix/ai-providers`:

| Surface | When | Cached as |
|---|---|---|
| **NL → SQL translation** | User picks "Natural language" mode in Query Analyzer | Not cached (each input is unique) |
| **Finding enrichment** | User clicks "Explain" on a drift/query/optimization finding | `AiRecommendation` row keyed by `(kind, findingId, model)` |
| **Conversational DBA** | User opens a chat scoped to a scan or repo | `AiConversation` + `AiMessage[]` (SSE streamed) |

**Provider abstraction.** A single interface (`AiProvider`) supports Gemini, Claude, and OpenAI. The `AI_PROVIDER` env var picks the default; per-call overrides exist. `OPENAI_BASE_URL` lets you swap in any OpenAI-compatible endpoint (OpenRouter, GitHub Models, Groq, local proxies).

**Hard limits** to prevent runaway cost / context blow-out:
- `AI_MAX_OUTPUT_TOKENS` (default 2048) — hard cap per response.
- `AI_CONVERSATION_MAX_MESSAGES` (default 40) — caps message count per conversation.
- Token usage is tracked per row + per conversation for budget visibility.

**No PII forwarded by design.** The validator runs locally; AI only sees the SQL text + the table/column structural shape — never live row data.

---

## Database & Redis usage

**Meta MySQL (`SCANDRIX_META`).** All governance state. Prisma is the ORM. Connection pool sized for ~25 concurrent users on the API and ~10 on the worker (auto-applied via `connection_limit` query param; override with `DATABASE_POOL_LIMIT`).

**Target MySQL databases.** Customer-owned. Connected to via `mysql2` (not Prisma). Credentials decrypted at connection time, never logged. Worker sets `SET SESSION max_execution_time = 480000` (8 min) per connection so a runaway query can't hold the BullMQ job lock indefinitely.

**Redis.** Sole consumer is BullMQ. Used for:
- Job queues (one queue per processor type — `repo.clone`, `repo.scan`, `repo.parse`, `db.inspect`, `drift.detect`, `query.analyze`, `optimize`, `query.execute`).
- Delayed jobs (the "schedule for 2am tomorrow" feature).
- Stalled-job detection (with `maxStalledCount: 2` and `stalledInterval: 30s` on the execute worker).

Scandrix does **not** use Redis as a cache for hot data — Prisma queries are direct.

---

## Security architecture

| Layer | Mechanism |
|---|---|
| **Password storage** | argon2id (memoryCost 19456, timeCost 2, parallelism 1). Constant-time-ish verify even for unknown emails (`FAKE_HASH_FOR_TIMING` fallback). |
| **Session cookies** | HttpOnly, `SameSite=lax`, `Secure` in production. JWT signed with `SESSION_JWT_SECRET` (32+ chars). 8h TTL. |
| **TOTP** | RFC 6238 via otplib. Secret AES-256-GCM-encrypted in `users` table. Mandatory for DEVOPS, optional for NORMAL. Step-up required for HIGH/CRITICAL approvals. |
| **Credential store** | AES-256-GCM (`@scandrix/crypto`). Key from `CREDENTIAL_ENCRYPTION_KEY` env (32 bytes, base64). Used for GitHub PATs + MySQL passwords. |
| **HTTP headers** | `helmet()` middleware. CSP off (JSON API), CORP off (cross-origin web app), but X-Frame-Options=DENY, X-Content-Type-Options, HSTS in prod. |
| **CORS** | Explicit allowlist via `CORS_ORIGINS`. Wildcard reflection is impossible (CORS-with-credentials forbids it). |
| **Rate limiting** | Two buckets: `default` (600/min/user) + `auth` (20/min/user) for login + TOTP + step-up + approve + direct-execute. Keyed by user id post-auth, IP otherwise — 25 devs behind shared NAT don't starve each other. |
| **RBAC** | Closed-by-default (`@Public()` opt-out), `@Roles('DEVOPS')` opt-in. `@AllowPendingTotp()` exempts the 4 endpoints needed for the enrollment flow. |
| **IDOR defense** | Every detail endpoint pivots through `RepoAccessService.authorize()` or per-resource scoping. Cross-tenant misses return 404-shaped errors to avoid leaking existence. |
| **SQL tamper** | Frozen SQL hash + frozen targetDbId, re-verified at approve AND at execute time. |
| **Audit log** | Append-only. Write-only application paths. Records actor, subject, payload, IP, UA, timestamp. |
| **Secrets in logs** | Pino redact list includes `req.headers.authorization`, `req.headers.cookie`, `req.body.patToken`, `req.body.password`. |

**Bootstrap.** First DEVOPS is created via `pnpm --filter @scandrix/api scandrix:bootstrap-admin` reading `BOOTSTRAP_ADMIN_EMAIL` + `BOOTSTRAP_ADMIN_PASSWORD` from env. After that, every user is created through the API or `scandrix:users` CLI.

**TOTP recovery.** A DEVOPS who loses their phone is reset by another DEVOPS via the `/users/:id/totp-reset` endpoint (also available as `scandrix:users reset-totp <email>` CLI). With only 1-2 DEVOPS, treat this as the bus-factor mitigation — at least one fellow admin must always be available, or recovery is manual.

---

## Concurrency & race-condition protections

The Phase 4 audit identified two BLOCKER races; both are fixed and tested.

1. **Approve/reject race.** Two DEVOPS clicking on the same `PENDING_APPROVAL` row simultaneously can't both succeed. Both `approveExecution` and `rejectExecution` use `updateMany WHERE id=X AND status='PENDING_APPROVAL'`. The loser gets `count=0` → API returns 409 with a "just actioned by another reviewer" message.

2. **Worker double-pickup.** BullMQ stall-recovery can deliver a job twice if `lockDuration` expires. The execute processor atomically claims `QUEUED → RUNNING` with the same status-precondition pattern. The second worker gets `count=0` and bails before opening a DB connection.

Other protections worth noting:

- **`assignRepo` idempotency.** `createMany skipDuplicates`; only the inserting call emits an audit event.
- **Submission tamper.** Frozen SQL hash + targetDb checked at approve AND at worker time.
- **Stalled-execution reaper.** In-process timer on the worker; sweeps `RUNNING > 30min` and `QUEUED past scheduledAt + 60min` to FAILED with explanation. Uses status preconditions so it never clobbers an in-flight write.
- **Audit failures don't block business writes.** `audit.record()` is fire-and-forget with `.catch(log.warn)` so a transient audit-table issue doesn't block a successful login.
- **Worker poison-pill cap.** `maxStalledCount: 2` on the execute worker means a permanently-broken job can't cycle through the stalled queue forever.

---

## Audit logging

Every sensitive action is recorded in `audit_log`. The schema is intentionally flat and write-only.

| Field | Purpose |
|---|---|
| `action` | Stable machine code, e.g. `LOGIN_SUCCESS`, `EXECUTION_APPROVED`, `ROLE_CHANGED`. |
| `actorId` / `actorEmail` | Who initiated the action. Null for unknown-user login failures. |
| `subjectType` / `subjectId` | What was acted on (`USER`, `REPO`, `DATABASE`, `EXECUTION`, `AUTH`). |
| `payload` | JSON: structured detail (before/after for role changes, reasons, IPs, step-up TOTP flag). |
| `ip` / `userAgent` | Best-effort client info from `x-forwarded-for` / request headers. |
| `createdAt` | Server time, indexed for the audit list page. |

**Read access.** DEVOPS-only via `GET /api/v1/audit`. Page on the web is `/audit` with action + actor filters.

**What's *not* in the audit log** (deliberately): read events. Every DEVOPS list call would 10× the table volume for very little forensic value — the audit log is for state-changes, not browsing.

**Compliance posture.** The application paths only ever INSERT into `audit_log`. There is no UPDATE or DELETE code path. DB-level tampering would require direct DB access — which the credential model is also a defense against, since the `SCANDRIX_META` connection isn't exposed to end users.

---

## Background job processing

Eight processors run in a single worker process. Each follows the same pattern: claim a job, update the relevant DB row's status, do the work, mark the row COMPLETED or FAILED. All processors are idempotent on retry — they either skip duplicate writes or use status preconditions to no-op the second attempt.

| Queue | Processor | Triggers | Concurrency |
|---|---|---|---|
| `repo.clone` | clone.processor | New scan | default |
| `repo.scan` | scan.processor | Clone done | default |
| `repo.parse` | parse.processor | Scan done | default |
| `db.inspect` | inspect.processor | Scan done OR manual `/databases/:id/inspect` | 2 |
| `drift.detect` | drift.processor | Snapshots ready | default |
| `query.analyze` | analyze.processor | Parse done | default |
| `optimize` | optimize.processor | Snapshots + parse done | default |
| `query.execute` | execute.processor | DEVOPS approves OR direct-executes | **1** |

**Execute worker** is concurrency 1 on purpose — you do not want two ALTER TABLEs running against the same target DB by accident. Scale horizontally by running multiple worker processes if needed.

**Lock durations.**
- Most processors: BullMQ defaults.
- `inspect.processor`: 5 minutes (large DBs need time).
- `execute.processor`: 10 minutes + `max_execution_time = 480000` (MySQL server-side cap at 8 minutes) so the job's BullMQ lock outlives any single statement.

**Reaper** (`stalled-execution-reaper.ts`). Runs every 60 seconds in-process:
- `RUNNING > 30 minutes` → FAILED with "worker did not complete within the expected window".
- `QUEUED past scheduledAt + 60 minutes` → FAILED with "dropped delayed job".
- Race-safe via status preconditions. Logs only when it actually flips something.

**Graceful shutdown.** SIGTERM triggers a drain (BullMQ default), then closes Prisma + Redis. Hard 45-second deadline forces exit if drain hangs — under k8s `terminationGracePeriodSeconds: 60`, this leaves room for orderly shutdown before SIGKILL.

---

## Environment variables

Loaded by `@scandrix/config` (Zod-validated). Place in a `.env` at the repo root.

### Required

| Variable | Description | Example |
|---|---|---|
| `DATABASE_URL` | MySQL connection string for `SCANDRIX_META` | `mysql://user:pass@host:3306/SCANDRIX_META` |
| `REDIS_URL` | Redis connection for BullMQ | `redis://localhost:6379` |
| `CREDENTIAL_ENCRYPTION_KEY` | Base64-encoded 32-byte key for AES-256-GCM | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `SESSION_JWT_SECRET` | ≥32 chars, used to sign session JWTs (rotate to invalidate all sessions) | `node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"` |

### Optional

| Variable | Default | Purpose |
|---|---|---|
| `NODE_ENV` | `development` | `development` / `test` / `production` |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |
| `API_PORT` | `4000` | API server port |
| `API_HOST` | `0.0.0.0` | API bind address |
| `API_BASE_URL` | `http://localhost:4000` | Self-URL for callbacks (currently informational) |
| `WEB_PORT` | `3000` | Web app port |
| `DATABASE_POOL_LIMIT` | API: 25, worker: 10 | Prisma connection pool size override. If you see `P2024` errors, **don't** raise this blindly — investigate the slow query first. |
| `REDIS_HOST_PORT` | `6379` | Host port for the docker-managed Redis. Override (e.g. `6380`) when another project is already using 6379. Remember to update `REDIS_URL` to match. |
| `SESSION_TTL_HOURS` | `8` | Session lifetime |
| `CORS_ORIGINS` | `http://localhost:3000` | Comma-separated allowed origins (no wildcards) |
| `SCANDRIX_WORKSPACE_DIR` | `./.scandrix-workspace` | Where the clone processor stages repos |
| `GITHUB_PAT` | — | Fallback GitHub token (per-repo PATs preferred) |
| `GITHUB_WEBHOOK_SECRET` | — | HMAC secret for `/webhooks/github` |
| `BOOTSTRAP_ADMIN_EMAIL` | — | First-admin script input |
| `BOOTSTRAP_ADMIN_PASSWORD` | — | First-admin script input (≥8 chars) |
| `AI_PROVIDER` | `GEMINI` | `GEMINI` / `CLAUDE` / `OPENAI` |
| `AI_DEFAULT_MODEL` | `gemini-2.0-flash` | Model name for the chosen provider |
| `AI_MAX_OUTPUT_TOKENS` | `2048` | Per-response cap |
| `AI_CONVERSATION_MAX_MESSAGES` | `40` | Per-conversation cap |
| `GEMINI_API_KEY` | — | Required if `AI_PROVIDER=GEMINI` |
| `ANTHROPIC_API_KEY` | — | Required if `AI_PROVIDER=CLAUDE` |
| `OPENAI_API_KEY` | — | Required if `AI_PROVIDER=OPENAI` |
| `OPENAI_BASE_URL` | — | Override for OpenAI-compatible endpoints |

---

## Local development setup

### Prerequisites

- **Node.js 20+** (worker uses native `node:crypto`; API uses `ts-node-dev`)
- **pnpm 9+** (workspaces)
- **Docker** (for local Redis — managed via `docker compose`)
- A **MySQL 8.x** server reachable from your machine (RDS, local Docker, etc.) — Scandrix stores its meta DB here. You'll also point it at one or more **target** MySQL DBs for actual governance.

### Installation

```bash
# 1. Clone + install
git clone <your-fork> scandrix && cd scandrix
pnpm install

# 2. Create .env at the repo root (see "Environment variables" above)
cp .env.example .env  # if you have one — otherwise create from scratch
# At minimum: DATABASE_URL, REDIS_URL, CREDENTIAL_ENCRYPTION_KEY, SESSION_JWT_SECRET

# 3. Push the Prisma schema to your meta DB (idempotent for fresh DBs)
pnpm db:push

# 4. Build shared workspace packages so the apps can import their types
pnpm build  # or: pnpm --filter "@scandrix/*" build

# 5. Create the first DEVOPS user (one-time per fresh DB)
BOOTSTRAP_ADMIN_EMAIL=admin@example.com \
BOOTSTRAP_ADMIN_PASSWORD=ChangeMe-PleaseAndThanks \
pnpm --filter @scandrix/api scandrix:bootstrap-admin
```

Redis is started automatically by every `dev:*` script via `pnpm db:up` (which uses `docker compose up -d --wait redis` — blocks until Redis's healthcheck passes). You never have to remember to start it manually.

---

## Running the apps

### The 90% workflow

```bash
pnpm dev
```

This runs `scripts/dev.sh` — a **strict-sequential** boot orchestrator that gates every step on a readiness probe:

1. **Redis** — `scripts/db-up.sh` brings up the docker container and blocks until Redis's healthcheck passes. Smart enough to recover from stale containers and to detect port-6379 collisions (another project's Redis) with a precise error message + remediation steps.
2. **Worker** — started in the background; orchestrator waits for the log line `"Worker started: listening on …"` before proceeding. Proves BullMQ has attached to every queue, so jobs enqueued by the API are guaranteed to have a consumer.
3. **API** — started in the background; orchestrator polls `http://localhost:4000/api/v1/health` until it 200s.
4. **Web** — started last; no downstream dependents to wait for.

Live output from all three services is prefixed `[worker]` / `[api]` / `[web]` so you always know who's talking, and tee'd to `.scandrix-workspace/dev-logs/{worker,api,web}.log` so you can grep history without scrollback.

`Ctrl-C` triggers a clean shutdown — SIGTERM to each service's process group so `ts-node-dev` / `tsx watch` / `next dev` close their watchers properly.

**First login.** Open `http://localhost:3000`. Sign in with bootstrap admin credentials. As a DEVOPS user, you'll be redirected to `/setup-2fa` — scan the QR with Google Authenticator / 1Password / Authy, enter the code, then you land on the dashboard.

### When you need clean per-service logs

Split terminals — useful when actively debugging BullMQ behaviour:

```bash
# Terminal 1 — everything except the worker
pnpm dev:no-worker

# Terminal 2 — worker alone, clean output
pnpm dev:worker
```

### All available dev scripts

| Command | What it runs | Use it when |
|---|---|---|
| `pnpm dev` | Redis + worker + API + web (strict-sequential) | Default daily work |
| `pnpm dev:parallel` | All four in parallel via turbo | Fast (~5s) but occasionally flaky. Only when you're sure your machine is healthy. |
| `pnpm dev:api` | Redis + API only | Debug API in isolation |
| `pnpm dev:worker` | Redis + worker only | Debug worker / inspect BullMQ |
| `pnpm dev:web` | Redis + web only | Iterate on web (still waits for API health) |
| `pnpm dev:no-worker` | Redis + API + web | Pair with `dev:worker` in a second terminal |
| `pnpm dev:no-web` | Redis + API + worker | Backend work while iterating on web elsewhere |

Every script starts by running `scripts/db-up.sh`, which uses `docker compose up -d --wait redis` to block until Redis's healthcheck passes — and falls back to a guided error if port 6379 is held by another project (set `REDIS_HOST_PORT=6380` in `.env` to coexist).

---

## Build, test, typecheck

```bash
# Type-check the whole monorepo (no emit) — fastest sanity check
pnpm typecheck

# Run the API test suite (31 unit tests: auth, RepoAccess, approval workflow)
pnpm --filter @scandrix/api test

# Production build all packages + apps in topological order
pnpm build

# Per-app production build
pnpm --filter @scandrix/api build       # nest build → apps/api/dist/
pnpm --filter @scandrix/worker build    # tsc → apps/worker/dist/
pnpm --filter @scandrix/web build       # next build → apps/web/.next/

# Run a compiled production build locally (in 3 terminals)
pnpm --filter @scandrix/api start
pnpm --filter @scandrix/worker start
pnpm --filter @scandrix/web start
```

**CI pipeline** should run:
```
pnpm install --frozen-lockfile
pnpm typecheck
pnpm --filter @scandrix/api test
pnpm build
```

---

## Production deployment

The reference deployment runs **API + worker + web as three separate processes**, all pointing at the same MySQL + Redis. Each process is supervised by your host (systemd, PM2, the orchestrator you already have — Scandrix doesn't prescribe one).

### Sizing for a 1-2 DEVOPS + 20-25 developer team

| Component | CPU | RAM | Notes |
|---|---|---|---|
| API | 1-2 vCPU | 1 GB | NestJS is light; Prisma pool sized to 25 connections |
| Worker | 1-2 vCPU | 1 GB | Single process is fine; scale horizontally if executes pile up |
| MySQL (meta) | RDS db.t3.small or equivalent | — | Audit log grows ~1 MB / week / DEVOPS |
| Redis | Elasticache cache.t3.micro or equivalent | — | BullMQ keys only |

### Secrets management

- `CREDENTIAL_ENCRYPTION_KEY`: ideally KMS-wrapped at rest, loaded into env at boot via a sidecar / init container. Rotating this key requires re-encrypting every row in `encrypted_credentials` — there's no built-in migration script for this yet (see roadmap).
- `SESSION_JWT_SECRET`: rotation invalidates every active session, which is a feature (post-incident response).
- `BOOTSTRAP_*` env vars: only needed for the initial bootstrap; remove from the running environment after first launch.

### HTTPS

The API sets `secure: true` on session cookies when `NODE_ENV=production`. You **must** terminate TLS upstream (nginx, ALB, Cloudflare). Without HTTPS the browser will silently drop the session cookie.

### Container orchestration

Both worker and API support graceful SIGTERM handling (45-second hard deadline). For Kubernetes:
```yaml
spec:
  terminationGracePeriodSeconds: 60   # > the 45s app deadline
```

### Database migrations

CI/CD should run `pnpm --filter @scandrix/db prisma:deploy` before rolling new app pods. `prisma:push` is dev-only.

### Bootstrapping a fresh production environment

```bash
# On the server, after pnpm install + pnpm build:

# 1. Provision MySQL + Redis (managed services or self-hosted)
# 2. Populate .env with production values
# 3. Apply migrations (NOT prisma:push — that's dev-only)
pnpm --filter @scandrix/db prisma:deploy

# 4. Create the first DEVOPS user (one-time per fresh DB)
BOOTSTRAP_ADMIN_EMAIL=admin@example.com \
BOOTSTRAP_ADMIN_PASSWORD=YourStrongPassword \
  pnpm --filter @scandrix/api scandrix:bootstrap-admin

# 5. Start each process under your process manager (systemd / PM2 / etc.):
node apps/api/dist/main.js     # binds API_HOST:API_PORT
node apps/worker/dist/main.js  # no exposed port
node apps/web/.next/standalone/server.js  # or `next start -p 3000`
```

Each process supports `SIGTERM` and drains gracefully. The worker holds inflight jobs up to 45 seconds before forcing exit; configure your process manager's shutdown grace period accordingly (kubernetes: `terminationGracePeriodSeconds: 60`).

---

## Monitoring & operations

**Logs.** Structured JSON via Pino. Production: pipe stdout to your log aggregator. Dev: pretty-printed via `pino-pretty`. Redacts session cookies + auth headers + raw passwords + PATs.

**Health endpoints.**
- `GET /api/v1/health` — liveness probe. Returns 200 if the process is up.
- `GET /api/v1/health/ready` — readiness probe. Returns 200 only if the DB ping succeeds.

**What to alert on.**

| Signal | Why |
|---|---|
| `EXECUTION_RAN` audit entries with `status=FAILED` | Real production-DB SQL failed. |
| `LOGIN_FAILURE` rate spike | Brute-force or operational issue. |
| Stalled-execution reaper warnings | Worker is crashing mid-job. |
| BullMQ `failed` queue size > 0 | Poison-pill or persistent failures. |
| API 5xx rate | Code crash; check Pino logs. |
| Audit-log write failure log lines | Audit gaps; investigate DB. |

**Operational toolbox** (CLI under `apps/api/scripts/`):
```bash
# Manage users
pnpm --filter @scandrix/api scandrix:users list
pnpm --filter @scandrix/api scandrix:users create <email> <password> [role] [displayName]
pnpm --filter @scandrix/api scandrix:users promote <email>
pnpm --filter @scandrix/api scandrix:users demote <email>       # protected against last-DEVOPS
pnpm --filter @scandrix/api scandrix:users assign <email> <repo-id-or-fullName>
pnpm --filter @scandrix/api scandrix:users unassign <email> <repo-id-or-fullName>
pnpm --filter @scandrix/api scandrix:users reset-totp <email>   # for lost-device recovery
pnpm --filter @scandrix/api scandrix:users executions <email>   # diagnostic: dump exec history

# Bootstrap first admin (only needed once per fresh DB)
pnpm --filter @scandrix/api scandrix:bootstrap-admin

# Migrate legacy single-owner repos to multi-assign (idempotent)
pnpm --filter @scandrix/api scandrix:migrate-multi-assign
```

---

## Troubleshooting

### Runtime (signed-in usage)

| Symptom | Likely cause | Fix |
|---|---|---|
| Web shows "Couldn't reach the API" | CORS misconfigured | Ensure `CORS_ORIGINS` includes the web app's URL. |
| Login succeeds but next page shows no chrome | `/auth/me` failing — usually API restart mid-session | Hard refresh; if persistent, check API logs. |
| DEVOPS bounced to `/setup-2fa` repeatedly | TOTP secret was cleared but DB write didn't land | Run `scandrix:users reset-totp <email>` to clean state, then re-enroll. |
| "TOTP enrollment required" 403 on every API call | DEVOPS skipped `/setup-2fa` — guard is enforcing | Complete enrollment at `/setup-2fa`, or do it via incognito + login. |
| `ThrottlerException: Too Many Requests` | Multiple tabs / dev double-renders + IP-shared | Wait 60s; throttler windows reset. If persistent, raise `auth`/`default` bucket limits in `app.module.ts`. |
| Execution detail page flickers "Not found" then re-renders | Transient API hiccup during the 5s auto-refresh — now caught by the route's error boundary | Click "Try again" or just wait — the next poll will succeed. The page no longer hard-404s on a 5xx / network blip. |
| Execution stuck in `RUNNING` | Worker crashed mid-flight | Reaper flips it to FAILED within ≤30 min. To investigate now, look at the worker logs around the start time. |
| Execution stuck in `QUEUED` past its `scheduledAt` | Worker isn't promoting delayed jobs (process exited / not connected) | See "Worker not picking up delayed jobs" below. Reaper will flip stale rows 60 min past schedule. |
| "Couldn't load list" banner on `/executions` | Underlying API call returned an error | Banner shows the actual error message — refresh, or check the API terminal for the cause. |
| Sidebar disappears after a navigation | `/auth/me` returned 401 / 5xx | Either session expired (re-login) or transient API failure. Re-login if persistent. |
| `Refusing to demote the last active DEVOPS` | Safety guard | Promote another user first via `scandrix:users promote`. |
| Approval click → 409 Conflict | Another DEVOPS just actioned the same row | Refresh the approvals page to see who won. |

### Dev-mode (running `pnpm dev`)

| Symptom | Likely cause | Fix |
|---|---|---|
| Worker logs `ECONNREFUSED ::1:6379` on boot | Redis container isn't healthy yet | Already mitigated — `pnpm db:up` uses `--wait`. If you see it, Docker may not be running; verify with `docker ps`. |
| Web boots before API → server-side fetches 500 with `ECONNREFUSED ::1:4000` | API takes longer to start than web | Already mitigated — web's `dev` script runs `wait-on http://localhost:4000/api/v1/health` first. If you bypass it (running `next dev` directly), refresh the browser after the API is up. |
| Worker doesn't pick up scheduled jobs even though it logged "Worker started" | `tsx watch` (worker) and `tsc --watch` (packages) racing in turbo's parallel mode; worker's BullMQ poll loop gets paused | **Split into two terminals**: `pnpm dev:no-worker` in one, `pnpm dev:worker` in another. Worker BullMQ behaviour becomes reliable. |
| `pnpm up` upgrades deps instead of starting anything | `pnpm up` is pnpm's built-in `upgrade` command, not your script | Use `pnpm dev` to start the stack. |
| BullMQ delayed job stuck in Redis `:delayed` past its time | Worker process exited silently OR isn't polling | Run `pnpm dev:worker` in its own terminal and watch for the delayed-job promotion line. |
| Diagnose what's in Redis | — | `docker exec scandrix-redis redis-cli KEYS "bull:query.execute:*"` and `ZRANGE "bull:query.execute:delayed" 0 -1 WITHSCORES` |

---

## Folder structure

```
scandrix/
├── apps/
│   ├── api/                          # NestJS REST API
│   │   ├── scripts/                  # bootstrap-admin, users-cli, migrate-multi-assign
│   │   └── src/
│   │       ├── app.module.ts         # Root module: imports + global guards
│   │       ├── main.ts               # Bootstrap: helmet, cookie-parser, CORS, ValidationPipe
│   │       ├── common/
│   │       │   ├── filters/          # HttpExceptionFilter
│   │       │   ├── prisma/           # PrismaService (with pool config)
│   │       │   └── throttler/        # PerUserThrottlerGuard
│   │       └── modules/
│   │           ├── auth/             # JWT, TOTP, guards, decorators (@Public, @Roles, etc.)
│   │           ├── audit/            # AuditService + GET /audit
│   │           ├── users/            # User CRUD + role/password/TOTP/assignment endpoints
│   │           ├── repositories/     # Repo onboard + scope-filtered lists
│   │           ├── target-databases/ # DB registry + repo attach/detach
│   │           ├── credentials/      # AES-256-GCM store (used by repos + DBs)
│   │           ├── scans/            # Scan creation + listing
│   │           ├── drift/            # GET /drift-reports/*
│   │           ├── query-analysis/   # Static analysis findings
│   │           ├── optimization/     # Index + schema recommendations
│   │           ├── ai/               # /ai/recommendations + /ai/conversations (SSE)
│   │           ├── query-analyzer/   # The execute path: analyze → submit → approve/reject → run
│   │           ├── queue/            # BullMQ producers (enqueue clone, scan, execute, …)
│   │           ├── github/           # GitHub API client + webhook HMAC verification
│   │           ├── webhooks/         # POST /webhooks/github
│   │           └── health/           # liveness + readiness probes
│   │
│   ├── worker/                       # Single Node process running BullMQ workers
│   │   └── src/
│   │       ├── main.ts               # Worker entrypoint + graceful shutdown
│   │       ├── redis.ts              # IORedis connection factory
│   │       ├── scan-log.ts           # Shared logger that writes to ScanLog table
│   │       ├── git-client.ts         # simple-git wrapper
│   │       ├── refresh-snapshot.ts   # Post-DDL snapshot refresh helper
│   │       └── processors/
│   │           ├── clone.processor.ts
│   │           ├── scan.processor.ts
│   │           ├── parse.processor.ts
│   │           ├── inspect.processor.ts
│   │           ├── drift.processor.ts
│   │           ├── analyze.processor.ts
│   │           ├── optimize.processor.ts
│   │           ├── execute.processor.ts          # Atomic QUEUED → RUNNING + tamper checks
│   │           └── stalled-execution-reaper.ts   # In-process timer; flips stale rows to FAILED
│   │
│   └── web/                          # Next.js 14 App Router
│       └── src/
│           ├── middleware.ts         # Session-cookie gate + path stamp for layout
│           └── app/
│               ├── layout.tsx        # Server-side getCurrentUser + chrome
│               ├── page.tsx          # Dashboard
│               ├── login/            # /login + /login/totp
│               ├── setup-2fa/        # TOTP enrollment
│               ├── repositories/     # List + detail (with multi-assign UI)
│               ├── databases/        # Target DB list + management
│               ├── scans/            # Scan list + detail
│               ├── query-analyzer/   # Analyze + assessment-report + executions/[id]
│               ├── approvals/        # DEVOPS review queue
│               ├── users/            # DEVOPS user management UI
│               ├── audit/            # DEVOPS audit log viewer
│               └── (api-client.ts)   # Single typed HTTP client (cookie-forwarding) in src/lib
│
├── packages/
│   ├── db/                           # Prisma schema + generated client + types re-export
│   ├── config/                       # loadConfig() — Zod-validated env
│   ├── crypto/                       # encrypt() / decrypt() / loadKeyFromBase64()
│   ├── shared-types/                 # API ↔ Web shared TypeScript types
│   ├── ai-providers/                 # Gemini / Claude / OpenAI provider abstraction
│   ├── query-validator/              # SQL parse + risk-score + safety rules
│   ├── query-analyzer/               # Babel AST walker for codebase SQL extraction
│   ├── repo-scanner/                 # Filesystem walker that finds Node services
│   ├── sequelize-parser/             # Sequelize model parser (DEFINE / CLASS_INIT / DECORATOR)
│   ├── drift-engine/                 # Diff between Sequelize models and DB schema
│   ├── optimization-engine/          # Index + datatype recommendation engine
│   ├── mysql-inspector/              # INFORMATION_SCHEMA fetcher
│   └── logger/                       # Pino logger factory
│
├── scripts/                          # Dev-workflow shell scripts
│   ├── dev.sh                        # `pnpm dev` — strict-sequential boot
│   └── db-up.sh                      # Smart Redis-up (handles port collisions)
├── docker-compose.yml                # Local Redis container
├── turbo.json                        # Turborepo task graph
├── pnpm-workspace.yaml
└── README.md
```

---

## API overview

Base path: `/api/v1`. Every endpoint requires a valid session cookie unless marked `PUBLIC`.

### Auth
| Method | Path | Auth | Rate-limit | Purpose |
|---|---|---|---|---|
| POST | `/auth/login` | PUBLIC | auth bucket | Step 1: password. Returns session OR TOTP challenge. |
| POST | `/auth/login/totp` | PUBLIC | auth bucket | Step 2: 6-digit code. Exchanges challenge cookie for session. |
| POST | `/auth/logout` | SESSION | default | Clears all auth cookies. |
| GET | `/auth/me` | SESSION (TOTP-enrollment-allowed) | **skipped** | Current user — used by every page render. |
| POST | `/auth/totp/setup` | SESSION (TOTP-enrollment-allowed) | default | Returns QR + otpauth URL. |
| POST | `/auth/totp/confirm` | SESSION (TOTP-enrollment-allowed) | auth bucket | Enables TOTP after verifying the first code. |
| POST | `/auth/totp/disable` | SESSION | auth bucket | Self-disable (NORMAL) — DEVOPS use admin-reset instead. |

### Users (all DEVOPS-only)
| Method | Path | Purpose |
|---|---|---|
| GET | `/users` | List all users |
| GET | `/users/:id` | User detail with assignments |
| POST | `/users` | Create user |
| PATCH | `/users/:id` | Edit display name / isActive |
| POST | `/users/:id/role` | Promote / demote |
| POST | `/users/:id/reset-password` | Set new password |
| POST | `/users/:id/totp-reset` | Clear another user's TOTP (lost device recovery) |
| POST | `/users/:id/assignments` | Assign repo to user |
| DELETE | `/users/:id/assignments/:repoRef` | Unassign |
| DELETE | `/users/:id` | Soft-deactivate (row retained for audit attribution) |

### Repositories
| Method | Path | Roles | Purpose |
|---|---|---|---|
| POST | `/repositories` | DEVOPS | Onboard new repo |
| GET | `/repositories` | ANY | List (scope-filtered for NORMAL) |
| GET | `/repositories/:id` | ANY (must be assigned) | Repo detail |
| GET | `/repositories/:id/branches` | ANY | Live `git ls-remote` |
| DELETE | `/repositories/:id` | DEVOPS | Remove |

### Target databases
| Method | Path | Roles | Purpose |
|---|---|---|---|
| GET | `/databases` | ANY (scope-filtered) | List |
| GET | `/databases/:id` | ANY | Detail (404 if not attached to assigned repo) |
| POST | `/databases` | DEVOPS | Register a DB connection |
| PATCH | `/databases/:id` | DEVOPS | Edit |
| POST | `/databases/test-connection` | DEVOPS | Dry-run connectivity check |
| POST | `/databases/:id/inspect` | DEVOPS | Trigger schema snapshot |
| DELETE | `/databases/:id` | DEVOPS | Remove |
| GET | `/repositories/:repositoryId/databases` | ANY | DBs attached to a repo |
| POST | `/repositories/:repositoryId/databases/:databaseId` | DEVOPS | Attach |
| DELETE | `/repositories/:repositoryId/databases/:databaseId` | DEVOPS | Detach |

### Scans + findings
| Method | Path | Roles | Purpose |
|---|---|---|---|
| POST | `/scans` | ANY (assigned repo) | Create + enqueue scan |
| GET | `/scans` | ANY | List (scope-filtered) |
| GET | `/scans/:id` | ANY | Detail with services + models |
| GET | `/scans/:id/logs` | ANY | Last 200 ScanLog entries |
| DELETE | `/scans/:id` | DEVOPS | Remove |
| GET | `/scans/:scanId/drift-reports` | ANY | Drift reports for a scan |
| GET | `/drift-reports/:id` | ANY | Drift report detail |
| GET | `/scans/:scanId/query-analysis` | ANY | Static SQL findings |
| GET | `/scans/:scanId/optimization-reports` | ANY | Optimization reports |
| GET | `/optimization-reports/:id` | ANY | Optimization detail |

### Query Analyzer (the execute path)
| Method | Path | Roles | Rate-limit | Notes |
|---|---|---|---|---|
| GET | `/query-analyzer/target-databases` | ANY | default | Pickable DBs with latest snapshot |
| POST | `/query-analyzer/analyze` | ANY | default | NL→SQL or SQL→risk assessment |
| GET | `/query-analyzer/assessments` | ANY | default | NORMAL: own only |
| GET | `/query-analyzer/assessments/:id` | ANY | default | Assessment detail |
| POST | `/query-analyzer/assessments/:id/execute` | DEVOPS | **auth bucket** | Direct-execute; step-up TOTP for HIGH/CRITICAL |
| POST | `/query-analyzer/assessments/:id/submit-for-review` | ANY | default | Submit for DEVOPS approval |
| POST | `/query-analyzer/executions/:id/approve` | DEVOPS | **auth bucket** | Approve; step-up TOTP for HIGH/CRITICAL |
| POST | `/query-analyzer/executions/:id/reject` | DEVOPS | default | Reject with reason |
| GET | `/query-analyzer/executions` | ANY | default | NORMAL: own only |
| GET | `/query-analyzer/executions/:id` | ANY (or DEVOPS reviewing) | default | Detail with logs |
| POST | `/query-analyzer/executions/:id/cancel` | ANY (own) | default | Cancel within grace window |

### AI
| Method | Path | Purpose |
|---|---|---|
| GET | `/ai/recommendations/:kind/:findingId` | Generate or read cached enrichment |
| GET | `/ai/conversations` | List conversations for a scan |
| POST | `/ai/conversations` | Start new chat |
| GET | `/ai/conversations/:id` | Full history |
| POST | `/ai/conversations/:id/messages` | Send message — SSE-streamed reply |

### Audit + ops
| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/audit` | DEVOPS | List with action / actor filters |
| GET | `/health` | PUBLIC | Liveness |
| GET | `/health/ready` | PUBLIC | Readiness (DB ping) |
| POST | `/webhooks/github` | PUBLIC (HMAC-verified) | GitHub webhook receiver (Phase 1: acked) |

---

## Database schema

29 tables across 9 logical groups. The schema is the source of truth; this is a curated overview.

**Auth + RBAC**
- `User` — email, argon2 hash, role (`UserRole: NORMAL | DEVOPS`), `isActive`, TOTP fields (`totpEnabled`, encrypted secret).
- `AuditLogEntry` — append-only. action, actorId, subjectType, subjectId, payload JSON, ip, userAgent.
- `RepositoryAssignment` — many-to-many between User and Repository (Phase 4). Composite PK on (`repositoryId`, `userId`).

**Repositories + Credentials**
- `Repository` — fullName, cloneUrl, defaultBranch, `authProviderKind` (`PAT | GITHUB_APP`), `authCredentialRef`.
- `EncryptedCredential` — AES-256-GCM blobs keyed by `label`. Used for both GitHub PATs and MySQL passwords.

**Scans + Sequelize parse**
- `Scan` — status (`QUEUED → CLONING → SCANNING → PARSING → COMPLETED`), branch, commitSha, environment.
- `ScanLog` — per-scan structured log lines.
- `Service` — one Node service detected inside a repo.
- `SequelizeModel` / `SequelizeColumn` / `SequelizeIndex` — parsed model definitions.

**DB inspection**
- `TargetDatabase` — global DB registry (host, port, user, env). Attached to repos via `RepositoryDatabase`.
- `RepositoryDatabase` — many-to-many join.
- `DbSchemaSnapshot` — immutable point-in-time snapshot of a target DB's schema.
- `DbTable` / `DbColumn` / `DbIndex` — extracted via INFORMATION_SCHEMA.

**Drift**
- `DriftReport` — one per scan. `findingsTotal`, `bySeverity` JSON.
- `DriftFinding` — model-vs-DB diff. Severity, category (`MISSING_COLUMN_IN_DB`, `TYPE_MISMATCH`, …), recommendation.

**Query analysis (static)**
- `QueryAnalysis` — one per scan.
- `QueryFinding` — file + line + method + severity + category (`SQL_INJECTION`, `SELECT_STAR`, `MISSING_WHERE`, …).

**Optimization**
- `OptimizationReport` — health / indexing / optimization scores (0-100).
- `OptimizationFinding` — area (`INDEX | SCHEMA`), category, severity, suggestedSql.

**AI**
- `AiRecommendation` — cached AI enrichment keyed by `(kind, findingId, model)`.
- `AiConversation` — chat thread scoped to scan or repo.
- `AiMessage` — `role: user | assistant | system` + content + token counts.

**Query Analyzer (execute path)**
- `QueryAssessment` — risk-scored analysis. Mode (`NL | SQL`), generatedSql, optimizedSql, rollbackSql, riskLevel, safetyScore, estimatedImpact JSON.
- `QueryAssessmentIssue` — granular findings.
- `QueryExecution` — one per execution attempt. Status (`PENDING_APPROVAL → QUEUED → RUNNING → COMPLETED/FAILED`, or `REJECTED/CANCELLED`). Frozen SQL hash + target DB.

---

## Known limitations & roadmap

### Current limitations

- **MySQL only.** PostgreSQL and other engines aren't supported. `mysql2` is the only target driver.
- **Single worker process.** Horizontal worker scaling works, but there's no shared work-stealing logic across worker pools beyond what BullMQ provides by default.
- **No notifications.** DEVOPS must poll `/approvals` to see pending submissions. Slack / email is on the roadmap.
- **No TOTP recovery codes.** Lost-device recovery requires another DEVOPS to admin-reset. With 1-2 DEVOPS this is the bus factor risk.
- **No JWT revocation list.** Deactivating a user is caught on the NEXT request (DB lookup in `JwtStrategy.validate`), not immediately. Acceptable for our scale; revisit if compliance requires it.
- **Audit log is append-only at the app layer, not tamper-evident at the DB layer.** No `prev_hash` chaining yet.
- **GitHub App auth is stubbed.** Schema supports it; service paths only use PAT today.
- **No webhook-driven scanning yet.** `/webhooks/github` acks the request but doesn't auto-trigger a scan.
- **CREDENTIAL_ENCRYPTION_KEY rotation is manual.** Re-encrypting all rows requires writing a one-off script.

### Roadmap (post-Phase-4 hardening)

| Phase | Items |
|---|---|
| **5** | Slack / email / webhook notifications on submit / approve / reject / fail |
| **6** | TOTP recovery codes; step-up TOTP single-use replay protection |
| **7** | Hash-chained audit log (`prev_hash` column) for tamper-evidence |
| **8** | KMS-managed `CREDENTIAL_ENCRYPTION_KEY` + rotation runbook |
| **9** | Webhook-driven scans (GitHub push event → enqueue scan) |
| **10** | Per-environment approval policies (PROD requires 2-DEVOPS approval) |

---

## Contributing / extending

- **Adding a new endpoint.** Place it on the appropriate controller, apply `@Roles()` / `@Public()` / `@AllowPendingTotp()` as needed, and add a test in `*.spec.ts` exercising the auth gate. The global guards close every endpoint by default — you cannot accidentally ship an unauthenticated route.
- **Adding a new job processor.** Drop a file in `apps/worker/src/processors/`, register it in `apps/worker/src/main.ts`, add the queue name to `@scandrix/shared-types`, and create a producer method in `apps/api/src/modules/queue/queue-producer.service.ts`.
- **Adding a new AI provider.** Implement the `AiProvider` interface in `packages/ai-providers/` and wire it into the factory.
- **Modifying the schema.** Edit `packages/db/prisma/schema.prisma`, run `pnpm db:push` (dev) or `pnpm --filter @scandrix/db prisma:migrate -- --name <name>` (creates a migration). `pnpm db:generate` regenerates types; `pnpm --filter @scandrix/db build` rebuilds the dist.

---

## License

Internal project. Not licensed for external redistribution.
