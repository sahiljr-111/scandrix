import {
  CloudWatchClient,
  GetMetricDataCommand,
  type MetricDataQuery,
} from '@aws-sdk/client-cloudwatch';
import type { Connection } from 'mysql2/promise';
import type { RdsHealthSnapshot, RdsHealthStatus, RdsResourceType } from '@scandrix/shared-types';

export interface RdsHealthService {
  checkBeforeStart(input: {
    targetDb: RdsHealthTargetDatabase;
  }): Promise<RdsHealthSnapshot>;
}

export interface RdsHealthTargetDatabase {
  id: string;
  label: string;
  awsRegion: string | null;
  rdsResourceType: RdsResourceType | null;
  rdsDbInstanceIdentifier: string | null;
  rdsDbClusterIdentifier: string | null;
  rdsInstanceIdentifierForHealth: string | null;
}

export interface CloudWatchRdsResource {
  region: string;
  resourceType: RdsResourceType;
  dbInstanceIdentifier: string | null;
  dbClusterIdentifier: string | null;
  instanceIdentifierForHealth: string | null;
}

interface RdsHealthResourceMetadata {
  region?: string | null;
  resourceType?: RdsResourceType | null;
  dbInstanceIdentifier?: string | null;
  dbClusterIdentifier?: string | null;
  instanceIdentifierForHealth?: string | null;
}

type CloudWatchMetricClient = Pick<CloudWatchClient, 'send'>;
type CloudWatchMetricsResult = Partial<RdsHealthSnapshot> & {
  notes?: string[];
  datapointsPresent: boolean;
};

export type CloudWatchRdsResourceResolution =
  | { ok: true; resource: CloudWatchRdsResource }
  | { ok: false; reason: string };

export interface RdsHealthThresholds {
  cpuWarningPercent: number;
  cpuCriticalPercent: number;
  freeableMemoryWarningBytes: number;
  freeableMemoryCriticalBytes: number;
  connectionsWarning: number;
  connectionsCritical: number;
  readIopsWarning: number;
  readIopsCritical: number;
  writeIopsWarning: number;
  writeIopsCritical: number;
  diskQueueDepthWarning: number;
  diskQueueDepthCritical: number;
  lockWaitsWarning: number;
  lockWaitsCritical: number;
}

export function createDevRdsHealthService(): RdsHealthService {
  return {
    async checkBeforeStart() {
      return baseSnapshot('dev-stub', ['Development health provider: assuming HEALTHY.']);
    },
  };
}

export function createCloudWatchRdsHealthService(input: {
  lookbackMinutes: number;
  thresholds: RdsHealthThresholds;
  clientFactory?: (region: string) => CloudWatchMetricClient;
}): RdsHealthService {
  const clients = new Map<string, CloudWatchMetricClient>();
  return {
    async checkBeforeStart({ targetDb }) {
      const now = new Date();
      const resolved = resolveCloudWatchRdsResource(targetDb);
      if (!resolved.ok) {
        return {
          ...baseSnapshot('cloudwatch', [resolved.reason], metadataFromTargetDb(targetDb)),
          status: 'CRITICAL',
          checkedAt: now.toISOString(),
        };
      }

      const resource = resolved.resource;
      const start = new Date(now.getTime() - input.lookbackMinutes * 60_000);
      try {
        const client = getCloudWatchClient(clients, resource.region, input.clientFactory);
        const metrics = await fetchRdsCloudWatchMetrics({
          client,
          resource,
          start,
          end: now,
        });
        if (!metrics.datapointsPresent) {
          return {
            ...baseSnapshot('cloudwatch', missingDatapointsNotes(resource), resource),
            status: 'CRITICAL',
            checkedAt: now.toISOString(),
          };
        }
        const { datapointsPresent: _datapointsPresent, ...snapshotMetrics } = metrics;
        return scoreRdsHealth(
          {
            ...baseSnapshot('cloudwatch', snapshotMetrics.notes ?? [], resource),
            checkedAt: now.toISOString(),
            ...snapshotMetrics,
            notes: snapshotMetrics.notes ?? [],
          },
          input.thresholds,
        );
      } catch (err) {
        return {
          ...baseSnapshot('cloudwatch', [
            `CloudWatch health check failed: ${err instanceof Error ? err.message : err}`,
          ], resource),
          status: 'WARNING',
          checkedAt: now.toISOString(),
        };
      }
    },
  };
}

export function resolveCloudWatchRdsResource(
  targetDb: RdsHealthTargetDatabase,
): CloudWatchRdsResourceResolution {
  const region = normalizeNullableText(targetDb.awsRegion);
  if (!region) {
    return {
      ok: false,
      reason: `Missing RDS CloudWatch mapping for target database ${targetDb.label}: awsRegion is required.`,
    };
  }

  if (!targetDb.rdsResourceType) {
    return {
      ok: false,
      reason: `Missing RDS CloudWatch mapping for target database ${targetDb.label}: rdsResourceType is required.`,
    };
  }

  if (targetDb.rdsResourceType === 'DB_INSTANCE') {
    const identifier = normalizeNullableText(targetDb.rdsDbInstanceIdentifier);
    if (!identifier) {
      return {
        ok: false,
        reason: `Missing RDS CloudWatch mapping for target database ${targetDb.label}: rdsDbInstanceIdentifier is required for DB_INSTANCE.`,
      };
    }
    return {
      ok: true,
      resource: {
        region,
        resourceType: 'DB_INSTANCE',
        dbInstanceIdentifier: identifier,
        dbClusterIdentifier: null,
        instanceIdentifierForHealth: null,
      },
    };
  }

  const clusterIdentifier = normalizeNullableText(targetDb.rdsDbClusterIdentifier);
  if (!clusterIdentifier) {
    return {
      ok: false,
      reason: `Missing RDS CloudWatch mapping for target database ${targetDb.label}: rdsDbClusterIdentifier is required for AURORA_CLUSTER.`,
    };
  }

  return {
    ok: true,
    resource: {
      region,
      resourceType: 'AURORA_CLUSTER',
      dbInstanceIdentifier: null,
      dbClusterIdentifier: clusterIdentifier,
      instanceIdentifierForHealth:
        normalizeNullableText(targetDb.rdsInstanceIdentifierForHealth) ?? null,
    },
  };
}

export async function checkDirectMysqlHealth(
  client: Connection,
  thresholds: {
    connectionsCritical: number;
    connectionsWarning: number;
    lockWaitHighWatermarkMs: number;
    lockWaitsWarning: number;
    lockWaitsCritical: number;
  },
): Promise<RdsHealthSnapshot> {
  const notes: string[] = [];
  let databaseConnections: number | null = null;
  let lockWaits: number | null = null;

  try {
    const [rows] = await client.query(
      "SHOW GLOBAL STATUS WHERE Variable_name IN ('Threads_connected')",
    );
    const statusRows = Array.isArray(rows) ? rows : [];
    const match = statusRows.find(
      (row) =>
        typeof row === 'object' &&
        row !== null &&
        'Variable_name' in row &&
        String((row as { Variable_name: unknown }).Variable_name) === 'Threads_connected',
    ) as { Value?: unknown } | undefined;
    const parsed = Number(match?.Value);
    databaseConnections = Number.isFinite(parsed) ? parsed : null;
  } catch (err) {
    notes.push(`Could not read Threads_connected: ${err instanceof Error ? err.message : err}`);
  }

  try {
    const [rows] = await client.query(
      "SELECT COUNT(*) AS waiting FROM information_schema.INNODB_TRX WHERE trx_wait_started IS NOT NULL AND TIMESTAMPDIFF(MICROSECOND, trx_wait_started, NOW(6)) / 1000 >= ?",
      [thresholds.lockWaitHighWatermarkMs],
    );
    const first = Array.isArray(rows) ? rows[0] : null;
    const parsed =
      first && typeof first === 'object' && 'waiting' in first
        ? Number((first as { waiting: unknown }).waiting)
        : null;
    lockWaits = parsed !== null && Number.isFinite(parsed) ? parsed : null;
  } catch (err) {
    notes.push(`Could not read InnoDB lock waits: ${err instanceof Error ? err.message : err}`);
  }

  return scoreRdsHealth(
    {
      ...baseSnapshot('mysql-direct', notes),
      databaseConnections,
      lockWaits,
    },
    {
      cpuWarningPercent: Number.POSITIVE_INFINITY,
      cpuCriticalPercent: Number.POSITIVE_INFINITY,
      freeableMemoryWarningBytes: 0,
      freeableMemoryCriticalBytes: 0,
      connectionsWarning: thresholds.connectionsWarning,
      connectionsCritical: thresholds.connectionsCritical,
      readIopsWarning: Number.POSITIVE_INFINITY,
      readIopsCritical: Number.POSITIVE_INFINITY,
      writeIopsWarning: Number.POSITIVE_INFINITY,
      writeIopsCritical: Number.POSITIVE_INFINITY,
      diskQueueDepthWarning: Number.POSITIVE_INFINITY,
      diskQueueDepthCritical: Number.POSITIVE_INFINITY,
      lockWaitsWarning: thresholds.lockWaitsWarning,
      lockWaitsCritical: thresholds.lockWaitsCritical,
    },
  );
}

export function mergeHealthSnapshots(
  snapshots: RdsHealthSnapshot[],
  provider = 'combined',
): RdsHealthSnapshot {
  const notes = snapshots.flatMap((s) => s.notes);
  const status = snapshots.some((s) => s.status === 'CRITICAL')
    ? 'CRITICAL'
    : snapshots.some((s) => s.status === 'WARNING')
      ? 'WARNING'
      : 'HEALTHY';
  const latest = snapshots[snapshots.length - 1];
  return {
    status,
    provider,
    checkedAt: new Date().toISOString(),
    region: firstMetric(snapshots, 'region'),
    resourceType: firstMetric(snapshots, 'resourceType'),
    dbInstanceIdentifier: firstMetric(snapshots, 'dbInstanceIdentifier'),
    dbClusterIdentifier: firstMetric(snapshots, 'dbClusterIdentifier'),
    instanceIdentifierForHealth: firstMetric(snapshots, 'instanceIdentifierForHealth'),
    cpuUtilizationPct: firstMetric(snapshots, 'cpuUtilizationPct'),
    freeableMemoryBytes: firstMetric(snapshots, 'freeableMemoryBytes'),
    readIops: firstMetric(snapshots, 'readIops'),
    writeIops: firstMetric(snapshots, 'writeIops'),
    diskQueueDepth: firstMetric(snapshots, 'diskQueueDepth'),
    databaseConnections: firstMetric(snapshots, 'databaseConnections'),
    dbLoadAvg: firstMetric(snapshots, 'dbLoadAvg'),
    lockWaits: firstMetric(snapshots, 'lockWaits'),
    replicaLagSeconds: firstMetric(snapshots, 'replicaLagSeconds'),
    notes: notes.length > 0 ? notes : latest?.notes ?? [],
  };
}

export function scoreRdsHealth(
  snapshot: RdsHealthSnapshot,
  thresholds: RdsHealthThresholds,
): RdsHealthSnapshot {
  const notes = [...snapshot.notes];
  let status: RdsHealthStatus = snapshot.status;

  const mark = (next: RdsHealthStatus, message: string) => {
    notes.push(message);
    if (next === 'CRITICAL' || status === 'HEALTHY') status = next;
  };

  scoreHighMetric(
    snapshot.cpuUtilizationPct,
    thresholds.cpuWarningPercent,
    thresholds.cpuCriticalPercent,
    'CPUUtilization',
    '%',
    mark,
  );
  scoreLowMetric(
    snapshot.freeableMemoryBytes,
    thresholds.freeableMemoryWarningBytes,
    thresholds.freeableMemoryCriticalBytes,
    'FreeableMemory',
    'bytes',
    mark,
  );
  scoreHighMetric(
    snapshot.databaseConnections,
    thresholds.connectionsWarning,
    thresholds.connectionsCritical,
    'DatabaseConnections',
    '',
    mark,
  );
  scoreHighMetric(
    snapshot.readIops,
    thresholds.readIopsWarning,
    thresholds.readIopsCritical,
    'ReadIOPS',
    '',
    mark,
  );
  scoreHighMetric(
    snapshot.writeIops,
    thresholds.writeIopsWarning,
    thresholds.writeIopsCritical,
    'WriteIOPS',
    '',
    mark,
  );
  scoreHighMetric(
    snapshot.diskQueueDepth,
    thresholds.diskQueueDepthWarning,
    thresholds.diskQueueDepthCritical,
    'DiskQueueDepth',
    '',
    mark,
  );
  scoreHighMetric(
    snapshot.lockWaits,
    thresholds.lockWaitsWarning,
    thresholds.lockWaitsCritical,
    'Lock waits',
    '',
    mark,
  );

  return { ...snapshot, status, notes };
}

async function fetchRdsCloudWatchMetrics(input: {
  client: CloudWatchMetricClient;
  resource: CloudWatchRdsResource;
  start: Date;
  end: Date;
}): Promise<CloudWatchMetricsResult> {
  if (input.resource.resourceType === 'DB_INSTANCE') {
    if (!input.resource.dbInstanceIdentifier) {
      throw new Error('DB_INSTANCE resource is missing dbInstanceIdentifier.');
    }
    return fetchRdsCloudWatchMetricsForDimension({
      client: input.client,
      dimensionName: 'DBInstanceIdentifier',
      identifier: input.resource.dbInstanceIdentifier,
      start: input.start,
      end: input.end,
    });
  }

  if (!input.resource.dbClusterIdentifier) {
    throw new Error('AURORA_CLUSTER resource is missing dbClusterIdentifier.');
  }

  const clusterMetrics = await fetchRdsCloudWatchMetricsForDimension({
    client: input.client,
    dimensionName: 'DBClusterIdentifier',
    identifier: input.resource.dbClusterIdentifier,
    start: input.start,
    end: input.end,
  });

  if (!input.resource.instanceIdentifierForHealth) return clusterMetrics;

  try {
    const instanceMetrics = await fetchRdsCloudWatchMetricsForDimension({
      client: input.client,
      dimensionName: 'DBInstanceIdentifier',
      identifier: input.resource.instanceIdentifierForHealth,
      start: input.start,
      end: input.end,
    });
    return {
      cpuUtilizationPct:
        instanceMetrics.cpuUtilizationPct ?? clusterMetrics.cpuUtilizationPct ?? null,
      freeableMemoryBytes:
        instanceMetrics.freeableMemoryBytes ?? clusterMetrics.freeableMemoryBytes ?? null,
      databaseConnections:
        instanceMetrics.databaseConnections ?? clusterMetrics.databaseConnections ?? null,
      readIops: instanceMetrics.readIops ?? clusterMetrics.readIops ?? null,
      writeIops: instanceMetrics.writeIops ?? clusterMetrics.writeIops ?? null,
      diskQueueDepth: instanceMetrics.diskQueueDepth ?? clusterMetrics.diskQueueDepth ?? null,
      datapointsPresent: clusterMetrics.datapointsPresent,
      notes: ['Merged Aurora cluster metrics with optional instance-level health metrics.'],
    };
  } catch (err) {
    return {
      ...clusterMetrics,
      notes: [
        `Aurora instance health metrics unavailable: ${err instanceof Error ? err.message : err}`,
      ],
    };
  }
}

async function fetchRdsCloudWatchMetricsForDimension(input: {
  client: CloudWatchMetricClient;
  dimensionName: 'DBInstanceIdentifier' | 'DBClusterIdentifier';
  identifier: string;
  start: Date;
  end: Date;
}): Promise<CloudWatchMetricsResult> {
  const queries = [
    metricQuery('cpu', 'CPUUtilization', input.dimensionName, input.identifier),
    metricQuery('memory', 'FreeableMemory', input.dimensionName, input.identifier),
    metricQuery('connections', 'DatabaseConnections', input.dimensionName, input.identifier),
    metricQuery('readiops', 'ReadIOPS', input.dimensionName, input.identifier),
    metricQuery('writeiops', 'WriteIOPS', input.dimensionName, input.identifier),
    metricQuery('queue', 'DiskQueueDepth', input.dimensionName, input.identifier),
  ];
  const out = await input.client.send(
    new GetMetricDataCommand({
      StartTime: input.start,
      EndTime: input.end,
      MetricDataQueries: queries,
      ScanBy: 'TimestampDescending',
    }),
  );
  const valueById = new Map<string, number | null>();
  let datapointsPresent = false;
  for (const result of out.MetricDataResults ?? []) {
    const latest = result.Values?.find((v) => Number.isFinite(v));
    if (latest !== undefined) datapointsPresent = true;
    valueById.set(result.Id ?? '', latest ?? null);
  }
  return {
    cpuUtilizationPct: valueById.get('cpu') ?? null,
    freeableMemoryBytes: valueById.get('memory') ?? null,
    databaseConnections: valueById.get('connections') ?? null,
    readIops: valueById.get('readiops') ?? null,
    writeIops: valueById.get('writeiops') ?? null,
    diskQueueDepth: valueById.get('queue') ?? null,
    datapointsPresent,
  };
}

function metricQuery(
  id: string,
  metricName: string,
  dimensionName: 'DBInstanceIdentifier' | 'DBClusterIdentifier',
  identifier: string,
): MetricDataQuery {
  return {
    Id: id,
    MetricStat: {
      Metric: {
        Namespace: 'AWS/RDS',
        MetricName: metricName,
        Dimensions: [{ Name: dimensionName, Value: identifier }],
      },
      Period: 60,
      Stat: 'Average',
    },
    ReturnData: true,
  };
}

function getCloudWatchClient(
  clients: Map<string, CloudWatchMetricClient>,
  region: string,
  clientFactory?: (region: string) => CloudWatchMetricClient,
): CloudWatchMetricClient {
  const existing = clients.get(region);
  if (existing) return existing;
  const client = clientFactory ? clientFactory(region) : new CloudWatchClient({ region });
  clients.set(region, client);
  return client;
}

function missingDatapointsNotes(resource: CloudWatchRdsResource): string[] {
  const dimensionName =
    resource.resourceType === 'DB_INSTANCE' ? 'DBInstanceIdentifier' : 'DBClusterIdentifier';
  const identifier =
    resource.resourceType === 'DB_INSTANCE'
      ? resource.dbInstanceIdentifier
      : resource.dbClusterIdentifier;
  return [
    `CloudWatch returned no datapoints for AWS/RDS ${dimensionName} '${identifier}' in region '${resource.region}'. Verify the target database RDS mapping and that the resource emits CloudWatch metrics.`,
  ];
}

function scoreHighMetric(
  value: number | null,
  warning: number,
  critical: number,
  label: string,
  unit: string,
  mark: (status: RdsHealthStatus, message: string) => void,
) {
  if (value === null) return;
  const suffix = unit ? ` ${unit}` : '';
  if (value >= critical) {
    mark('CRITICAL', `${label} ${value}${suffix} >= critical ${critical}${suffix}`);
  } else if (value >= warning) {
    mark('WARNING', `${label} ${value}${suffix} >= warning ${warning}${suffix}`);
  }
}

function scoreLowMetric(
  value: number | null,
  warning: number,
  critical: number,
  label: string,
  unit: string,
  mark: (status: RdsHealthStatus, message: string) => void,
) {
  if (value === null) return;
  const suffix = unit ? ` ${unit}` : '';
  if (value <= critical) {
    mark('CRITICAL', `${label} ${value}${suffix} <= critical ${critical}${suffix}`);
  } else if (value <= warning) {
    mark('WARNING', `${label} ${value}${suffix} <= warning ${warning}${suffix}`);
  }
}

function firstMetric<K extends keyof RdsHealthSnapshot>(
  snapshots: RdsHealthSnapshot[],
  key: K,
): RdsHealthSnapshot[K] {
  for (let i = snapshots.length - 1; i >= 0; i -= 1) {
    const value = snapshots[i]?.[key];
    if (value !== null && value !== undefined) return value;
  }
  return null as RdsHealthSnapshot[K];
}

function normalizeNullableText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function metadataFromTargetDb(targetDb: RdsHealthTargetDatabase): RdsHealthResourceMetadata {
  return {
    region: normalizeNullableText(targetDb.awsRegion),
    resourceType: targetDb.rdsResourceType,
    dbInstanceIdentifier: normalizeNullableText(targetDb.rdsDbInstanceIdentifier),
    dbClusterIdentifier: normalizeNullableText(targetDb.rdsDbClusterIdentifier),
    instanceIdentifierForHealth: normalizeNullableText(targetDb.rdsInstanceIdentifierForHealth),
  };
}

function baseSnapshot(
  provider: string,
  notes: string[],
  resource?: RdsHealthResourceMetadata,
): RdsHealthSnapshot {
  return {
    status: 'HEALTHY',
    provider,
    checkedAt: new Date().toISOString(),
    region: resource?.region ?? null,
    resourceType: resource?.resourceType ?? null,
    dbInstanceIdentifier: resource?.dbInstanceIdentifier ?? null,
    dbClusterIdentifier: resource?.dbClusterIdentifier ?? null,
    instanceIdentifierForHealth: resource?.instanceIdentifierForHealth ?? null,
    cpuUtilizationPct: null,
    freeableMemoryBytes: null,
    readIops: null,
    writeIops: null,
    diskQueueDepth: null,
    databaseConnections: null,
    dbLoadAvg: null,
    lockWaits: null,
    replicaLagSeconds: null,
    notes,
  };
}
