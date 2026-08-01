# Scandrix

Scandrix is a self-hosted, AI-assisted database governance platform for engineering teams that want to connect a GitHub repository to one or more MySQL target databases, scan application code, inspect live schemas, and detect drift, risky SQL, missing indexes, and query patterns before they reach production.

It is designed for teams who want a practical safety layer between application code and production databases without relying on a fully manual review process.

## What Scandrix does

- Connects a repository and a target database to the platform.
- Scans application code for Sequelize/ORM models and SQL usage.
- Inspects the live MySQL schema and compares it to the code-defined schema.
- Detects drift, column mismatches, missing indexes, weak query patterns, and slow-query risks.
- Provides a Query Analyzer that can translate natural language into SQL and validate it against the current schema.
- Supports a review-and-approval workflow for production-impacting SQL.
- Uses AI only for enrichment and natural-language assistance, so the core checks remain rule-based and efficient.

## Architecture at a glance

Scandrix is a monorepo built with pnpm + Turbo.

- Web: Next.js app for the UI
- API: NestJS service for auth, RBAC, scans, approvals, and audit logging
- Worker: BullMQ-based background processor for scans, parsing, drift detection, and execution
- Metadata DB: MySQL + Prisma for users, repos, scans, findings, and approvals
- Redis: BullMQ queue coordination
- Target DBs: the production or staging databases being analyzed and optionally executed against

## Main capabilities

- Repository onboarding and DB attachment
- Drift detection between code schema and live database schema
- Static SQL analysis for risky patterns such as missing WHERE clauses and wide scans
- Optimization recommendations for indexes and schema structure
- Natural-language query analysis with schema-aware validation
- Scheduling support for off-peak execution windows
- Approval workflow with step-up authentication for high-risk changes
- Audit logging for governance and traceability

## Prerequisites

- Node.js 20.11+
- pnpm 9+
- Docker Desktop (for Redis)
- A MySQL 8+ metadata database and a target database to attach

## Quick start

### 1) Clone and install dependencies

```bash
git clone https://github.com/sahiljr-111/scandrix.git
cd scandrix
pnpm install
```

### 2) Configure environment variables

Copy the example env file and fill in the required values.

```bash
cp .env.example .env
```

At minimum, set:

- DATABASE_URL for the metadata database
- REDIS_URL for Redis
- CREDENTIAL_ENCRYPTION_KEY
- SESSION_JWT_SECRET
- BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD
- AI provider keys if you want AI enrichment enabled

### 3) Start Redis

```bash
pnpm db:up
```

### 4) Prepare the metadata database

```bash
pnpm db:generate
pnpm db:migrate
```

### 5) Start the app locally

```bash
pnpm dev
```

This starts the full development stack for the web app, API, and worker.

### 6) Create the first admin user

If you are running against a fresh metadata database, bootstrap the initial DEVOPS account:

```bash
pnpm --filter @scandrix/api scandrix:bootstrap-admin
```

After that, open the web UI at http://localhost:3000 and sign in.

## Useful commands

```bash
# Start Redis only
pnpm db:up

# Stop Redis
pnpm db:down

# Build all packages/apps
pnpm build

# Run type checks
pnpm typecheck

# Run tests
pnpm test

# Format the repo
pnpm format
```

## Project structure

```text
apps/
  api/        NestJS API
  web/        Next.js UI
  worker/     BullMQ worker
packages/
  ai-providers/
  config/
  crypto/
  db/
  drift-engine/
  logger/
  mysql-inspector/
  optimization-engine/
  query-analyzer/
  query-validator/
  repo-scanner/
  sequelize-parser/
  shared-types/
```

## Security and operations notes

- The metadata database is separate from the target databases you attach for analysis.
- Repository tokens and target database credentials are encrypted at rest.
- The platform supports TOTP-based step-up approval for higher-risk changes.
- AI provider usage is optional and can be disabled by leaving the provider environment variables empty.

## Notes for contributors

This repository is intentionally structured as a monorepo so the core analysis packages can be reused by the API, worker, and web app. For deeper implementation details, the most relevant places are:

- API and governance flow in apps/api
- Background processors in apps/worker
- Core analysis libraries in packages/*
- Database schema and Prisma models in packages/db

If you want to contribute, start by understanding the workflow from repository onboarding -> scan -> drift/query analysis -> approval -> execution.
