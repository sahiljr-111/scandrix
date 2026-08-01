import { Injectable, NotFoundException } from '@nestjs/common';
import type {
  QueryFindingCategory,
  QueryFindingSeverity,
} from '@scandrix/shared-types';
import { PrismaService } from '../../common/prisma/prisma.service';

const ALL_SEVERITIES: QueryFindingSeverity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];

@Injectable()
export class QueryAnalysisService {
  constructor(private readonly prisma: PrismaService) {}

  async getForScan(scanId: string, options: {
    severities?: QueryFindingSeverity[];
    category?: QueryFindingCategory;
    filePath?: string;
    limit?: number;
  } = {}) {
    const analysis = await this.prisma.queryAnalysis.findUnique({
      where: { scanId },
    });
    if (!analysis) {
      throw new NotFoundException(`No query analysis exists for scan ${scanId} yet.`);
    }

    const severities = options.severities ?? ALL_SEVERITIES;
    const findings = await this.prisma.queryFinding.findMany({
      where: {
        analysisId: analysis.id,
        severity: { in: severities },
        ...(options.category ? { category: options.category } : {}),
        ...(options.filePath ? { filePath: options.filePath } : {}),
      },
      orderBy: [{ severity: 'asc' }, { filePath: 'asc' }, { lineNumber: 'asc' }],
      take: options.limit ?? 1000,
    });

    return { analysis, findings };
  }

  /**
   * Distinct file paths surfaced by the analysis — used by the UI for the
   * per-file grouping dropdown.
   */
  async listFiles(scanId: string) {
    const analysis = await this.prisma.queryAnalysis.findUnique({
      where: { scanId },
      select: { id: true },
    });
    if (!analysis) return [];
    const rows = await this.prisma.queryFinding.findMany({
      where: { analysisId: analysis.id },
      select: { filePath: true },
      distinct: ['filePath'],
      orderBy: { filePath: 'asc' },
    });
    return rows.map((r) => r.filePath);
  }
}
