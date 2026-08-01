import { Injectable, NotFoundException } from '@nestjs/common';
import type { OptimizationArea, OptimizationSeverity } from '@scandrix/shared-types';
import { PrismaService } from '../../common/prisma/prisma.service';

const ALL_SEVERITIES: OptimizationSeverity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];

@Injectable()
export class OptimizationService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Returns every optimization report for a scan. There's one per target DB
   * snapshot, so a multi-DB repo gets multiple reports per scan.
   */
  async listForScan(scanId: string) {
    return this.prisma.optimizationReport.findMany({
      where: { scanId },
      include: {
        snapshot: { include: { targetDb: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getDetail(
    reportId: string,
    options: {
      severities?: OptimizationSeverity[];
      area?: OptimizationArea;
      category?: string;
      tableName?: string;
    } = {},
  ) {
    const report = await this.prisma.optimizationReport.findUnique({
      where: { id: reportId },
      include: { snapshot: { include: { targetDb: true } } },
    });
    if (!report) throw new NotFoundException(`Optimization report ${reportId} not found.`);

    const severities = options.severities ?? ALL_SEVERITIES;
    const findings = await this.prisma.optimizationFinding.findMany({
      where: {
        reportId,
        severity: { in: severities },
        ...(options.area ? { area: options.area } : {}),
        ...(options.category ? { category: options.category } : {}),
        ...(options.tableName ? { tableName: options.tableName } : {}),
      },
      orderBy: [
        { severity: 'asc' },
        { area: 'asc' },
        { tableName: 'asc' },
        { columnName: 'asc' },
      ],
    });

    return { report, findings };
  }
}
