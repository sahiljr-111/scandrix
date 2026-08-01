import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import type { OptimizationArea, OptimizationSeverity } from '@scandrix/shared-types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/decorators/current-user.decorator';
import { RepoAccessService } from '../auth/repo-access.service';
import { ScansService } from '../scans/scans.service';
import { OptimizationService } from './optimization.service';

const VALID_SEVERITIES = new Set<OptimizationSeverity>(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);
const VALID_AREAS = new Set<OptimizationArea>(['INDEX', 'SCHEMA']);

@Controller()
export class OptimizationController {
  constructor(
    private readonly service: OptimizationService,
    private readonly scans: ScansService,
    private readonly access: RepoAccessService,
  ) {}

  @Get('scans/:scanId/optimization-reports')
  async listForScan(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() user: CurrentUserType,
  ) {
    const scan = await this.scans.findById(scanId);
    await this.access.authorize(user, scan.repositoryId);
    const reports = await this.service.listForScan(scanId);
    return {
      items: reports.map((r) => ({
        id: r.id,
        scanId: r.scanId,
        snapshotId: r.snapshotId,
        status: r.status,
        healthScore: r.healthScore,
        indexingScore: r.indexingScore,
        optimizationScore: r.optimizationScore,
        findingsTotal: r.findingsTotal,
        bySeverity: r.bySeverity,
        byCategory: r.byCategory,
        byArea: r.byArea,
        queryCallSites: r.queryCallSites,
        errorMessage: r.errorMessage,
        startedAt: r.startedAt?.toISOString() ?? null,
        completedAt: r.completedAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
        targetDb: {
          id: r.snapshot.targetDb.id,
          label: r.snapshot.targetDb.label,
          host: r.snapshot.targetDb.host,
          databaseName: r.snapshot.targetDb.databaseName,
        },
      })),
      total: reports.length,
    };
  }

  @Get('optimization-reports/:id')
  async detail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: CurrentUserType,
    @Query('severity') severity?: string,
    @Query('area') area?: string,
    @Query('category') category?: string,
    @Query('tableName') tableName?: string,
  ) {
    const severities = severity ? parseSeverities(severity) : undefined;
    const parsedArea = area && VALID_AREAS.has(area as OptimizationArea) ? (area as OptimizationArea) : undefined;
    const { report, findings } = await this.service.getDetail(id, {
      ...(severities ? { severities } : {}),
      ...(parsedArea ? { area: parsedArea } : {}),
      ...(category ? { category } : {}),
      ...(tableName ? { tableName } : {}),
    });
    const scan = await this.scans.findById(report.scanId);
    await this.access.authorize(user, scan.repositoryId);
    return {
      id: report.id,
      scanId: report.scanId,
      snapshotId: report.snapshotId,
      status: report.status,
      healthScore: report.healthScore,
      indexingScore: report.indexingScore,
      optimizationScore: report.optimizationScore,
      findingsTotal: report.findingsTotal,
      bySeverity: report.bySeverity,
      byCategory: report.byCategory,
      byArea: report.byArea,
      queryCallSites: report.queryCallSites,
      errorMessage: report.errorMessage,
      startedAt: report.startedAt?.toISOString() ?? null,
      completedAt: report.completedAt?.toISOString() ?? null,
      createdAt: report.createdAt.toISOString(),
      targetDb: {
        id: report.snapshot.targetDb.id,
        label: report.snapshot.targetDb.label,
        host: report.snapshot.targetDb.host,
        databaseName: report.snapshot.targetDb.databaseName,
      },
      findings: findings.map((f) => ({
        id: f.id,
        severity: f.severity,
        area: f.area,
        category: f.category,
        tableName: f.tableName,
        columnName: f.columnName,
        indexName: f.indexName,
        columns: f.columns,
        details: f.details,
        impactEstimate: f.impactEstimate,
        message: f.message,
        recommendation: f.recommendation,
        suggestedSql: f.suggestedSql,
      })),
    };
  }
}

function parseSeverities(raw: string): OptimizationSeverity[] {
  return raw
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s): s is OptimizationSeverity => VALID_SEVERITIES.has(s as OptimizationSeverity));
}
