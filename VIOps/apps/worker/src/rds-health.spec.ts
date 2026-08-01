import assert from 'node:assert/strict';
import type { QueryChunkPlan, RdsHealthSnapshot } from '@scandrix/shared-types';
import {
  createCloudWatchRdsHealthService,
  resolveCloudWatchRdsResource,
  type RdsHealthThresholds,
  type RdsHealthTargetDatabase,
} from './rds-health.js';
import { bypassesProductionScheduler, shouldUseChunkedScheduler } from './scheduler-bypass.js';
import {
  maintenanceWindowOccurrenceFor,
  nextMaintenanceWindowStart,
  retryCountAfterRescheduledClaim,
  retryCountForMaintenanceWindow,
} from './maintenance-window.js';

const thresholds: RdsHealthThresholds = {
  cpuWarningPercent: 70,
  cpuCriticalPercent: 85,
  freeableMemoryWarningBytes: 512 * 1024 * 1024,
  freeableMemoryCriticalBytes: 256 * 1024 * 1024,
  connectionsWarning: 150,
  connectionsCritical: 200,
  readIopsWarning: 800,
  readIopsCritical: 1000,
  writeIopsWarning: 800,
  writeIopsCritical: 1000,
  diskQueueDepthWarning: 5,
  diskQueueDepthCritical: 10,
  lockWaitsWarning: 1,
  lockWaitsCritical: 5,
};

function target(overrides: Partial<RdsHealthTargetDatabase>): RdsHealthTargetDatabase {
  return {
    id: 'target-1',
    label: 'orders',
    awsRegion: null,
    rdsResourceType: null,
    rdsDbInstanceIdentifier: null,
    rdsDbClusterIdentifier: null,
    rdsInstanceIdentifierForHealth: null,
    ...overrides,
  };
}

async function main() {
  const instance = resolveCloudWatchRdsResource(
    target({
      awsRegion: 'ap-south-1',
      rdsResourceType: 'DB_INSTANCE',
      rdsDbInstanceIdentifier: 'orders-prod-1',
    }),
  );
  assert.equal(instance.ok, true);
  assert.equal(instance.ok && instance.resource.region, 'ap-south-1');
  assert.equal(instance.ok && instance.resource.resourceType, 'DB_INSTANCE');
  assert.equal(instance.ok && instance.resource.dbInstanceIdentifier, 'orders-prod-1');
  assert.equal(instance.ok && instance.resource.dbClusterIdentifier, null);

  const aurora = resolveCloudWatchRdsResource(
    target({
      awsRegion: 'ap-south-1',
      rdsResourceType: 'AURORA_CLUSTER',
      rdsDbClusterIdentifier: 'orders-prod-cluster',
      rdsInstanceIdentifierForHealth: 'orders-prod-writer-1',
    }),
  );
  assert.equal(aurora.ok, true);
  assert.equal(aurora.ok && aurora.resource.resourceType, 'AURORA_CLUSTER');
  assert.equal(aurora.ok && aurora.resource.dbClusterIdentifier, 'orders-prod-cluster');
  assert.equal(aurora.ok && aurora.resource.instanceIdentifierForHealth, 'orders-prod-writer-1');

  const missing = resolveCloudWatchRdsResource(target({ awsRegion: 'ap-south-1' }));
  assert.equal(missing.ok, false);
  assert.match(!missing.ok ? missing.reason : '', /rdsResourceType is required/);

  process.env.RDS_DB_INSTANCE_IDENTIFIER = 'global-instance-must-not-be-used';
  const service = createCloudWatchRdsHealthService({ lookbackMinutes: 5, thresholds });
  const snapshot = await service.checkBeforeStart({
    targetDb: target({
      awsRegion: 'ap-south-1',
      rdsResourceType: 'DB_INSTANCE',
      rdsDbInstanceIdentifier: null,
    }),
  });
  assert.equal(snapshot.status, 'CRITICAL');
  assert.equal(snapshot.dbInstanceIdentifier, null);
  assert.match(snapshot.notes.join('\n'), /rdsDbInstanceIdentifier is required/);

  assert.equal(bypassesProductionScheduler({ environment: 'STAGING' }), true);
  assert.equal(shouldUseChunkedScheduler({ kind: 'primary-key-cursor' }, { environment: 'STAGING' }), false);
  assert.equal(shouldUseChunkedScheduler({ kind: 'primary-key-cursor' }, { environment: 'PRODUCTION' }), true);

  const defaultWindow = { startHour: 0, endHour: 4 };
  const sameWindow = new Date(2026, 5, 11, 2, 0, 0);
  assert.equal(
    retryCountForMaintenanceWindow({
      retryCount: 2,
      rescheduledAt: new Date(2026, 5, 11, 1, 0, 0),
      now: sameWindow,
      policy: defaultWindow,
    }),
    2,
  );
  assert.equal(
    retryCountForMaintenanceWindow({
      retryCount: 3,
      rescheduledAt: new Date(2026, 5, 11, 3, 30, 0),
      now: new Date(2026, 5, 12, 0, 30, 0),
      policy: defaultWindow,
    }),
    0,
  );
  assert.equal(
    retryCountAfterRescheduledClaim({
      retryCount: 3,
      rescheduledAt: new Date(2026, 5, 11, 3, 30, 0),
      now: new Date(2026, 5, 12, 0, 30, 0),
      policy: defaultWindow,
    }),
    1,
  );
  assert.equal(
    nextMaintenanceWindowStart(new Date(2026, 5, 11, 4, 1, 0), defaultWindow).getHours(),
    0,
  );

  const crossingWindow = { startHour: 22, endHour: 2 };
  const crossingOccurrence = maintenanceWindowOccurrenceFor(
    new Date(2026, 5, 12, 1, 0, 0),
    crossingWindow,
  );
  assert.equal(crossingOccurrence.start.getDate(), 11);
  assert.equal(crossingOccurrence.start.getHours(), 22);
  assert.equal(crossingOccurrence.end.getDate(), 12);
  assert.equal(crossingOccurrence.end.getHours(), 2);
  assert.equal(
    retryCountForMaintenanceWindow({
      retryCount: 2,
      rescheduledAt: new Date(2026, 5, 11, 23, 0, 0),
      now: new Date(2026, 5, 12, 1, 0, 0),
      policy: crossingWindow,
    }),
    2,
  );
  assert.equal(
    retryCountForMaintenanceWindow({
      retryCount: 2,
      rescheduledAt: new Date(2026, 5, 11, 23, 0, 0),
      now: new Date(2026, 5, 12, 22, 15, 0),
      policy: crossingWindow,
    }),
    0,
  );

  let stagingHealthCalls = 0;
  if (shouldUseChunkedScheduler({ kind: 'primary-key-cursor' }, { environment: 'STAGING' })) {
    stagingHealthCalls += 1;
  }
  assert.equal(stagingHealthCalls, 0);

  const noDatapointService = createCloudWatchRdsHealthService({
    lookbackMinutes: 5,
    thresholds,
    clientFactory: () =>
      ({
        send: async () => ({ MetricDataResults: [] }),
      }) as never,
  });
  const wrongInstance = await noDatapointService.checkBeforeStart({
    targetDb: target({
      awsRegion: 'ap-south-1',
      rdsResourceType: 'DB_INSTANCE',
      rdsDbInstanceIdentifier: 'does-not-exist',
    }),
  });
  assert.equal(wrongInstance.status, 'CRITICAL');
  assert.match(wrongInstance.notes.join('\n'), /no datapoints/i);
  assert.match(wrongInstance.notes.join('\n'), /DBInstanceIdentifier/);
  assert.equal(wrongInstance.dbInstanceIdentifier, 'does-not-exist');

  const wrongCluster = await noDatapointService.checkBeforeStart({
    targetDb: target({
      awsRegion: 'ap-south-1',
      rdsResourceType: 'AURORA_CLUSTER',
      rdsDbClusterIdentifier: 'missing-cluster',
    }),
  });
  assert.equal(wrongCluster.status, 'CRITICAL');
  assert.match(wrongCluster.notes.join('\n'), /no datapoints/i);
  assert.match(wrongCluster.notes.join('\n'), /DBClusterIdentifier/);
  assert.equal(wrongCluster.dbClusterIdentifier, 'missing-cluster');

  await testChunkedWorkerCheckpointThenReschedule();
}

async function testChunkedWorkerCheckpointThenReschedule() {
  process.env.DATABASE_URL ??= 'mysql://scandrix:scandrix@localhost:3306/scandrix';
  process.env.REDIS_URL ??= 'redis://localhost:6379';
  process.env.SESSION_JWT_SECRET ??= 'test-secret-at-least-32-characters-long-okay';
  process.env.CREDENTIAL_ENCRYPTION_KEY ??= Buffer.alloc(32).toString('base64');

  const { runChunkedExecution } = await import('./processors/execute.processor.js');
  const queryExecutionUpdates: Array<{ where: unknown; data: Record<string, unknown> }> = [];
  const chunkLogs: unknown[] = [];
  const auditLogs: unknown[] = [];
  const queueAdds: unknown[] = [];
  let providerHealthCalls = 0;
  let chunkSelectCalls = 0;

  const prisma = {
    queryExecution: {
      update: async (args: { where: unknown; data: Record<string, unknown> }) => {
        queryExecutionUpdates.push(args);
        return { id: 'execution-1' };
      },
      findFirst: async () => null,
    },
    queryExecutionChunkLog: {
      create: async (args: unknown) => {
        chunkLogs.push(args);
        return args;
      },
    },
    auditLogEntry: {
      create: async (args: unknown) => {
        auditLogs.push(args);
        return args;
      },
    },
  };
  const queue = {
    add: async (...args: unknown[]) => {
      queueAdds.push(args);
      return { id: 'job-1' };
    },
  };
  const log = {
    info: () => undefined,
    warn: () => undefined,
    debug: () => undefined,
    error: () => undefined,
  };
  const client = {
    query: async (sql: unknown) => {
      const text = String(sql);
      if (text.startsWith('SELECT id FROM orders')) {
        chunkSelectCalls += 1;
        return [[{ id: 1 }], []];
      }
      if (text.startsWith('SHOW GLOBAL STATUS')) {
        return [[{ Variable_name: 'Threads_connected', Value: '1' }], []];
      }
      if (text.includes('information_schema.INNODB_TRX')) {
        return [[{ waiting: 0 }], []];
      }
      throw new Error(`Unexpected query in worker test: ${text}`);
    },
  };
  const plan: QueryChunkPlan = {
    kind: 'primary-key-cursor',
    operation: 'SELECT',
    tableName: 'orders',
    tableAlias: null,
    primaryKeyColumn: 'id',
    chunkSize: 10_000,
    estimatedTotalRows: null,
    selectIdsSql: 'SELECT id AS __scandrix_pk FROM orders WHERE id > ? ORDER BY id LIMIT ?',
    selectRowsSql: 'SELECT id FROM orders WHERE (? IS NULL OR id > ?) ORDER BY id LIMIT ?',
    applySqlTemplate: null,
    pkListToken: '__SCANDRIX_PK_LIST__',
  };

  await runChunkedExecution({
    prisma: prisma as never,
    queue: queue as never,
    log: log as never,
    client: client as never,
    execution: {
      id: 'execution-1',
      scheduledAt: new Date('2026-06-11T00:00:00.000Z'),
      windowEndsAt: new Date(Date.now() + 60 * 60 * 1000),
      maxExecutionDurationMs: 60 * 60 * 1000,
      lastCompletedCursor: null,
      chunksCompleted: 0,
      totalExecutionSeconds: 0,
      durationMs: null,
      affectedRows: null,
      frozenTargetDbId: 'target-1',
      approvedById: 'devops-1',
      submittedById: 'submitter-1',
      retryCount: 1,
    },
    plan,
    healthService: {
      checkBeforeStart: async () => {
        providerHealthCalls += 1;
        return providerHealthCalls === 1
          ? healthSnapshot('HEALTHY')
          : healthSnapshot('CRITICAL', ['synthetic CloudWatch critical']);
      },
    },
    healthThresholds: {
      ...thresholds,
      lockWaitHighWatermarkMs: 5000,
    },
    maintenanceWindow: { startHour: 0, endHour: 4 },
    targetDb: {
      id: 'target-1',
      label: 'orders-prod',
      awsRegion: 'ap-south-1',
      rdsResourceType: 'DB_INSTANCE',
      rdsDbInstanceIdentifier: 'orders-prod-1',
      rdsDbClusterIdentifier: null,
      rdsInstanceIdentifierForHealth: null,
    },
  });

  assert.equal(chunkSelectCalls, 1);
  assert.equal(providerHealthCalls, 2);
  assert.equal(chunkLogs.length, 1);
  const checkpointUpdate = queryExecutionUpdates.find(
    (u) => (u.data.checkpointData as Record<string, unknown> | undefined)?.lastCompletedCursor === 1,
  );
  assert.ok(checkpointUpdate, 'expected checkpoint update after first chunk');
  const rescheduleUpdate = queryExecutionUpdates.find((u) => u.data.status === 'RESCHEDULED');
  assert.ok(rescheduleUpdate, 'expected RESCHEDULED update after critical health');
  assert.equal(
    (rescheduleUpdate.data.lastMetricsSnapshot as RdsHealthSnapshot).status,
    'CRITICAL',
  );
  assert.equal(queueAdds.length, 1);
  assert.equal(auditLogs.length, 1);
}

function healthSnapshot(
  status: RdsHealthSnapshot['status'],
  notes: string[] = [],
): RdsHealthSnapshot {
  return {
    status,
    provider: 'test-cloudwatch',
    checkedAt: new Date().toISOString(),
    region: 'ap-south-1',
    resourceType: 'DB_INSTANCE',
    dbInstanceIdentifier: 'orders-prod-1',
    dbClusterIdentifier: null,
    instanceIdentifierForHealth: null,
    cpuUtilizationPct: status === 'CRITICAL' ? 99 : 10,
    freeableMemoryBytes: 1024 * 1024 * 1024,
    readIops: 1,
    writeIops: 1,
    diskQueueDepth: 0,
    databaseConnections: 1,
    dbLoadAvg: null,
    lockWaits: 0,
    replicaLagSeconds: null,
    notes,
  };
}

void main();
