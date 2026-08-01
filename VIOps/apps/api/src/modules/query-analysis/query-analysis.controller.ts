import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import type { QueryFindingCategory, QueryFindingSeverity } from '@scandrix/shared-types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/decorators/current-user.decorator';
import { RepoAccessService } from '../auth/repo-access.service';
import { ScansService } from '../scans/scans.service';
import { QueryAnalysisService } from './query-analysis.service';

const VALID_SEVERITIES = new Set<QueryFindingSeverity>(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);

@Controller()
export class QueryAnalysisController {
  constructor(
    private readonly service: QueryAnalysisService,
    private readonly scans: ScansService,
    private readonly access: RepoAccessService,
  ) {}

  @Get('scans/:scanId/query-analysis')
  async forScan(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() user: CurrentUserType,
    @Query('severity') severity?: string,
    @Query('category') category?: string,
    @Query('filePath') filePath?: string,
    @Query('limit') limit?: string,
  ) {
    const scan = await this.scans.findById(scanId);
    await this.access.authorize(user, scan.repositoryId);
    const severities = severity ? parseSeverities(severity) : undefined;
    const { analysis, findings } = await this.service.getForScan(scanId, {
      ...(severities ? { severities } : {}),
      ...(category ? { category: category as QueryFindingCategory } : {}),
      ...(filePath ? { filePath } : {}),
      ...(limit ? { limit: Math.min(Number(limit) || 1000, 5000) } : {}),
    });

    return {
      id: analysis.id,
      scanId: analysis.scanId,
      status: analysis.status,
      findingsTotal: analysis.findingsTotal,
      bySeverity: analysis.bySeverity,
      byCategory: analysis.byCategory,
      filesAnalyzed: analysis.filesAnalyzed,
      filesSkipped: analysis.filesSkipped,
      errorMessage: analysis.errorMessage,
      startedAt: analysis.startedAt?.toISOString() ?? null,
      completedAt: analysis.completedAt?.toISOString() ?? null,
      createdAt: analysis.createdAt.toISOString(),
      findings: findings.map((f) => ({
        id: f.id,
        severity: f.severity,
        category: f.category,
        filePath: f.filePath,
        lineNumber: f.lineNumber,
        columnNumber: f.columnNumber,
        methodName: f.methodName,
        receiverName: f.receiverName,
        snippet: f.snippet,
        sqlText: f.sqlText,
        message: f.message,
        recommendation: f.recommendation,
      })),
    };
  }

  @Get('scans/:scanId/query-analysis/files')
  async filesForScan(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() user: CurrentUserType,
  ) {
    const scan = await this.scans.findById(scanId);
    await this.access.authorize(user, scan.repositoryId);
    const items = await this.service.listFiles(scanId);
    return { items, total: items.length };
  }
}

function parseSeverities(raw: string): QueryFindingSeverity[] {
  return raw
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s): s is QueryFindingSeverity => VALID_SEVERITIES.has(s as QueryFindingSeverity));
}
