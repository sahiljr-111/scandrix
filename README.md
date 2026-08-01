# Scandrix

Scandrix is a self-hosted, AI-assisted database governance platform for engineering teams that want to connect a GitHub repository to one or more MySQL target databases, scan application code, inspect live schemas, and detect drift, risky SQL, missing indexes, and query patterns before they reach production.

This repository contains the Scandrix project under the [VIOps](VIOps) directory. The project-level README for the actual application lives in [VIOps/README.md](VIOps/README.md).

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

## Quick start

### 1) Clone and install dependencies

```bash
git clone https://github.com/sahiljr-111/scandrix.git
cd scandrix
pnpm install
```

### 2) Configure environment variables

```bash
cp .env.example .env
```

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

## Project structure

```text
VIOps/
  apps/
  packages/
  scripts/
```

## Notes

For the full product overview, setup instructions, and contributor guidance, see [VIOps/README.md](VIOps/README.md).
