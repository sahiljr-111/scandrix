import type { ISODateString, UUID } from './common.types.js';

export interface ServiceRecord {
  id: UUID;
  scanId: UUID;
  name: string;
  /** Path relative to repo root (e.g. "" for root, "services/orders" for nested). */
  relativePath: string;
  packageJsonName: string | null;
  packageJsonVersion: string | null;
  nodeEngine: string | null;
  hasSequelize: boolean;
  sequelizeVersion: string | null;
  modelsDirPath: string | null;
  migrationsDirPath: string | null;
  dbConfigPaths: string[];
  detectedAt: ISODateString;
}
