import { BadRequestException, Injectable } from '@nestjs/common';
import { planChunkedExecution } from '@scandrix/query-validator';
import type {
  InspectedTable,
  NormalizedDataType,
  QueryChunkCheckpoint,
  QueryChunkPlan,
  QueryRiskLevel,
} from '@scandrix/shared-types';
import { QUERY_SCHEDULER_POLICY } from '@scandrix/shared-types';
import { PrismaService } from '../../common/prisma/prisma.service';

@Injectable()
export class ChunkPlannerService {
  constructor(private readonly prisma: PrismaService) {}

  requiresChunking(riskLevel: QueryRiskLevel): boolean {
    return QUERY_SCHEDULER_POLICY.chunkedRiskLevels.includes(riskLevel);
  }

  normalizeChunkSize(raw?: number | null): number {
    const value = raw ?? QUERY_SCHEDULER_POLICY.defaultChunkSize;
    if (!Number.isInteger(value)) {
      throw new BadRequestException('chunkSize must be an integer.');
    }
    if (
      value < QUERY_SCHEDULER_POLICY.minChunkSize ||
      value > QUERY_SCHEDULER_POLICY.maxChunkSize
    ) {
      throw new BadRequestException(
        `chunkSize must be between ${QUERY_SCHEDULER_POLICY.minChunkSize} and ${QUERY_SCHEDULER_POLICY.maxChunkSize}.`,
      );
    }
    return value;
  }

  async planForExecution(input: {
    targetDbId: string;
    sql: string;
    riskLevel: QueryRiskLevel;
    chunkSize?: number | null;
  }): Promise<QueryChunkPlan | null> {
    if (!this.requiresChunking(input.riskLevel)) return null;

    const chunkSize = this.normalizeChunkSize(input.chunkSize);
    const snapshot = await this.prisma.dbSchemaSnapshot.findFirst({
      where: { targetDbId: input.targetDbId, status: 'COMPLETED' },
      orderBy: { completedAt: 'desc' },
      include: { tables: { include: { columns: true, indexes: true } } },
    });
    if (!snapshot) {
      throw new BadRequestException(
        'Chunk planning requires a completed schema snapshot for the target database.',
      );
    }

    const result = planChunkedExecution({
      sql: input.sql,
      riskLevel: input.riskLevel,
      chunkSize,
      tables: snapshot.tables.map((table) => ({
        schemaName: table.schemaName,
        tableName: table.tableName,
        engine: table.engine,
        charset: table.charset,
        collation: table.collation,
        rowCount: table.rowCount === null ? null : Number(table.rowCount),
        dataSizeBytes: table.dataSizeBytes === null ? null : Number(table.dataSizeBytes),
        comment: table.comment,
        columns: table.columns.map((column) => ({
          columnName: column.columnName,
          ordinalPosition: column.ordinalPosition,
          dataType: column.dataType,
          columnType: column.columnType,
          normalizedType: column.normalizedType as NormalizedDataType,
          isNullable: column.isNullable,
          columnDefault: column.columnDefault,
          charset: column.charset,
          collation: column.collation,
          isPrimaryKey: column.isPrimaryKey,
          isUnique: column.isUnique,
          extra: column.extra,
          comment: column.comment,
        })),
        indexes: table.indexes.map((index) => ({
          indexName: index.indexName,
          isUnique: index.isUnique,
          isPrimary: index.isPrimary,
          indexType: index.indexType,
          columns: index.columns as unknown as InspectedTable['indexes'][number]['columns'],
        })),
      })),
    });

    if (!result.chunkable) {
      throw new BadRequestException(
        `Risk level ${input.riskLevel} requires chunked execution, but this SQL is not chunkable: ${result.reason}`,
      );
    }
    return result.plan;
  }

  initialCheckpoint(plan: QueryChunkPlan): QueryChunkCheckpoint {
    return {
      kind: 'primary-key-cursor',
      tableName: plan.tableName,
      primaryKeyColumn: plan.primaryKeyColumn,
      lastCompletedCursor: null,
      chunkSize: plan.chunkSize,
      chunksCompleted: 0,
      totalRowsProcessed: 0,
      totalExecutionSeconds: 0,
    };
  }
}
