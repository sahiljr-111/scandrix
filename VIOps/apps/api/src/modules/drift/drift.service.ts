import { Injectable, NotFoundException } from '@nestjs/common';
import type { DbEnvironment, DriftSeverity } from '@scandrix/shared-types';
import { PrismaService } from '../../common/prisma/prisma.service';

const ALL_SEVERITIES: DriftSeverity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];

export interface CoveredDatabase {
  id: string;
  label: string;
  environment: DbEnvironment;
  host: string;
  databaseName: string;
  tableCount: number;
  columnCount: number;
}

@Injectable()
export class DriftService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Returns the (single) drift report for a scan plus metadata about every
   * database its presence-based comparison covered. Drift is now per-scan
   * (presence-based across the environment's attached DBs), so the response
   * is at most one report — wrapped in `items` to keep the API list-shaped
   * for frontend compatibility.
   */
  async listForScan(scanId: string) {
    const report = await this.prisma.driftReport.findUnique({
      where: { scanId },
    });
    if (!report) return { items: [], scanId };
    const databases = await this.loadCoveredDatabases(scanId);
    return { items: [{ ...report, databases }], scanId };
  }

  async getReportDetail(
    reportId: string,
    options: { severities?: DriftSeverity[]; category?: string; tableName?: string } = {},
  ) {
    const report = await this.prisma.driftReport.findUnique({
      where: { id: reportId },
    });
    if (!report) throw new NotFoundException(`Drift report ${reportId} not found.`);

    const databases = await this.loadCoveredDatabases(report.scanId);

    const severities = options.severities ?? ALL_SEVERITIES;
    const findings = await this.prisma.driftFinding.findMany({
      where: {
        reportId,
        severity: { in: severities },
        ...(options.category ? { category: options.category } : {}),
        ...(options.tableName ? { tableName: options.tableName } : {}),
      },
      orderBy: [{ severity: 'asc' }, { tableName: 'asc' }, { columnName: 'asc' }],
    });

    return { report, databases, findings };
  }

  /**
   * Loads the set of databases the drift comparison covered for a scan —
   * one row per completed snapshot, expanded with the target DB metadata.
   * The presence-based drift unions these on the worker side.
   */
  private async loadCoveredDatabases(scanId: string): Promise<CoveredDatabase[]> {
    const snapshots = await this.prisma.dbSchemaSnapshot.findMany({
      where: { scanId, status: 'COMPLETED' },
      include: { targetDb: true },
      orderBy: { completedAt: 'asc' },
    });
    return snapshots.map((s) => ({
      id: s.targetDb.id,
      label: s.targetDb.label,
      environment: s.targetDb.environment,
      host: s.targetDb.host,
      databaseName: s.targetDb.databaseName,
      tableCount: s.tableCount,
      columnCount: s.columnCount,
    }));
  }
}
