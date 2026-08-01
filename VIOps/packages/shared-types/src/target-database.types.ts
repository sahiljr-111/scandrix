import type { ISODateString, UUID } from './common.types.js';

/** Environment a database connection belongs to. A scan targets exactly one. */
export type DbEnvironment = 'STAGING' | 'PRODUCTION' | 'OTHER';
export type RdsResourceType = 'DB_INSTANCE' | 'AURORA_CLUSTER';

export interface TargetDatabaseRecord {
  id: UUID;
  label: string;
  environment: DbEnvironment;
  host: string;
  port: number;
  username: string;
  databaseName: string;
  /** Always "[REDACTED]" on the API surface. */
  passwordRef: string;
  notes: string | null;
  awsRegion: string | null;
  rdsResourceType: RdsResourceType | null;
  rdsDbInstanceIdentifier: string | null;
  rdsDbClusterIdentifier: string | null;
  rdsInstanceIdentifierForHealth: string | null;
  lastInspectedAt: ISODateString | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface OnboardTargetDatabaseInput {
  /** Friendly label, e.g. "VEHICLE", "SOCIAL", "default". */
  label: string;
  host: string;
  port: number;
  username: string;
  databaseName: string;
  /** Sent on create; never returned by the API. */
  password: string;
  notes?: string;
  awsRegion?: string;
  rdsResourceType?: RdsResourceType;
  rdsDbInstanceIdentifier?: string;
  rdsDbClusterIdentifier?: string;
  rdsInstanceIdentifierForHealth?: string;
}

export interface TestConnectionInput {
  host: string;
  port: number;
  username: string;
  password: string;
  databaseName: string;
}

export interface TestConnectionResult {
  ok: boolean;
  serverVersion?: string;
  message?: string;
}
