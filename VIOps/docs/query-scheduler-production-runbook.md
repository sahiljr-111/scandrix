# Query Scheduler Production Runbook

## Scope

This runbook covers the production query scheduler health gate. It does not cover Performance Insights, Enhanced Monitoring, RDS reboot, RDS recovery orchestration, or dashboards.

## Rollout Order

1. Deploy the schema migration in `packages/db/prisma/migrations/20260611130000_add_target_database_rds_mapping/migration.sql`.
2. Deploy the API, web, shared-types, and worker changes together.
3. Configure RDS mapping on every `PRODUCTION` and `OTHER` target database before setting `RDS_HEALTH_PROVIDER=CLOUDWATCH`.
4. Leave `STAGING` targets unmapped unless operators want the metadata for visibility. STAGING bypasses production scheduler restrictions and never calls CloudWatch health checks.
5. Start the worker with AWS credentials available through the default AWS credential provider chain.
6. Run a smoke test with one mapped production target:
   - SAFE or LOW query completes through the normal path.
   - MEDIUM or HIGH query receives a chunk plan.
   - A forced CRITICAL health response pauses at a chunk boundary and moves the execution to `RESCHEDULED`.

## Required Target Database Fields

For normal RDS instances:

- `awsRegion`
- `rdsResourceType=DB_INSTANCE`
- `rdsDbInstanceIdentifier`

For Aurora clusters:

- `awsRegion`
- `rdsResourceType=AURORA_CLUSTER`
- `rdsDbClusterIdentifier`
- `rdsInstanceIdentifierForHealth` only when instance-level health should be evaluated for a specific writer or reader instance.

The scheduler does not use any global `RDS_DB_INSTANCE_IDENTIFIER` fallback. Missing mapping on PROD or OTHER targets in CLOUDWATCH mode fails before queueing or approval.

## Environment

Set these in production worker and API environments:

```sh
RDS_HEALTH_PROVIDER=CLOUDWATCH
RDS_CLOUDWATCH_LOOKBACK_MINUTES=5
MAINTENANCE_WINDOW_START_HOUR=0
MAINTENANCE_WINDOW_END_HOUR=4
RDS_CPU_WARNING_PERCENT=70
RDS_CPU_CRITICAL_PERCENT=85
RDS_FREEABLE_MEMORY_WARNING_BYTES=536870912
RDS_FREEABLE_MEMORY_CRITICAL_BYTES=268435456
RDS_CONNECTIONS_WARNING=150
RDS_CONNECTIONS_CRITICAL=200
RDS_READ_IOPS_WARNING=800
RDS_READ_IOPS_CRITICAL=1000
RDS_WRITE_IOPS_WARNING=800
RDS_WRITE_IOPS_CRITICAL=1000
RDS_DISK_QUEUE_DEPTH_WARNING=5
RDS_DISK_QUEUE_DEPTH_CRITICAL=10
RDS_LOCK_WAITS_WARNING=1
RDS_LOCK_WAITS_CRITICAL=5
RDS_LOCK_WAIT_HIGH_WATERMARK_MS=5000
```

`AWS_REGION` may be set for SDK defaults, but health checks use the per-target `awsRegion` mapping.

## IAM

Attach this permission to the worker role or credentials:

```json
{
  "Effect": "Allow",
  "Action": ["cloudwatch:GetMetricData"],
  "Resource": "*"
}
```

CloudWatch metrics do not support resource-level ARNs for `GetMetricData`, so `Resource` must be `*`. Restrict by account, region, role trust policy, and deployment boundary where possible.

## Scheduler Behavior

- STAGING uses the existing direct execution path. It keeps validator blocks and basic audit logs, but skips chunking requirements, RDS mapping checks, CloudWatch calls, step-up scheduling gates, and production slot restrictions.
- PROD and OTHER keep production scheduling:
  - MEDIUM and HIGH require a chunk plan.
  - CRITICAL remains blocked.
  - CLOUDWATCH mode requires per-target RDS mapping before queueing or approval.
  - At each chunk boundary, the worker saves the checkpoint, captures health metrics, and pauses to `RESCHEDULED` when health is CRITICAL or another scheduler pause condition applies.
  - Rescheduled executions count retries per maintenance window. A later maintenance window resets the auto-retry count for that execution.

## Audit Visibility

Audit records include:

- `stagingSchedulerBypass` and `schedulerBypassReason=TARGET_DB_STAGING` for STAGING bypasses.
- `queryId`, original schedule time, retry count, runtime, pause reason, and health metrics snapshot for reschedules.
- CloudWatch resource metadata in health snapshots: region, resource type, DB instance identifier, cluster identifier, and optional health instance identifier.

## Rollback

To roll back the CloudWatch gate without reverting schema:

1. Set `RDS_HEALTH_PROVIDER=DEV_STUB` in API and worker environments.
2. Restart API and worker.
3. Leave the RDS mapping columns populated. They are ignored in DEV_STUB mode and are safe to keep.
