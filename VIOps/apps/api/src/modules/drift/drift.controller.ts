import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import type { DriftSeverity } from '@scandrix/shared-types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/decorators/current-user.decorator';
import { RepoAccessService } from '../auth/repo-access.service';
import { ScansService } from '../scans/scans.service';
import { DriftService } from './drift.service';

const VALID_SEVERITIES = new Set<DriftSeverity>(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);

@Controller()
export class DriftController {
  constructor(
    private readonly drift: DriftService,
    private readonly scans: ScansService,
    private readonly access: RepoAccessService,
  ) {}

  @Get('scans/:scanId/drift-reports')
  async listForScan(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() user: CurrentUserType,
  ) {
    // Drift findings inherit the scan's repo for access control.
    const scan = await this.scans.findById(scanId);
    await this.access.authorize(user, scan.repositoryId);
    const result = await this.drift.listForScan(scanId);
    return {
      items: result.items.map((r) => ({
        id: r.id,
        scanId: r.scanId,
        snapshotId: r.snapshotId,
        status: r.status,
        findingsTotal: r.findingsTotal,
        bySeverity: r.bySeverity,
        databasesCovered: r.databasesCovered,
        errorMessage: r.errorMessage,
        startedAt: r.startedAt?.toISOString() ?? null,
        completedAt: r.completedAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
        databases: r.databases,
      })),
      total: result.items.length,
    };
  }

  @Get('drift-reports/:id')
  async detail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: CurrentUserType,
    @Query('severity') severity?: string,
    @Query('category') category?: string,
    @Query('tableName') tableName?: string,
  ) {
    const severities = severity ? parseSeverities(severity) : undefined;
    const { report, databases, findings } = await this.drift.getReportDetail(id, {
      ...(severities ? { severities } : {}),
      ...(category ? { category } : {}),
      ...(tableName ? { tableName } : {}),
    });
    // The report ships with its scanId; resolve to the repo for access check.
    const scan = await this.scans.findById(report.scanId);
    await this.access.authorize(user, scan.repositoryId);
    return {
      id: report.id,
      scanId: report.scanId,
      snapshotId: report.snapshotId,
      status: report.status,
      findingsTotal: report.findingsTotal,
      databasesCovered: report.databasesCovered,
      bySeverity: report.bySeverity,
      errorMessage: report.errorMessage,
      startedAt: report.startedAt?.toISOString() ?? null,
      completedAt: report.completedAt?.toISOString() ?? null,
      createdAt: report.createdAt.toISOString(),
      databases,
      findings: findings.map((f) => ({
        id: f.id,
        severity: f.severity,
        category: f.category,
        modelName: f.modelName,
        tableName: f.tableName,
        columnName: f.columnName,
        indexName: f.indexName,
        modelValue: f.modelValue,
        dbValue: f.dbValue,
        message: f.message,
        recommendation: f.recommendation,
      })),
    };
  }
}

function parseSeverities(raw: string): DriftSeverity[] {
  return raw
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s): s is DriftSeverity => VALID_SEVERITIES.has(s as DriftSeverity));
}
