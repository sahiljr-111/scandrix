import { Injectable, Logger } from '@nestjs/common';
import { fetchColumnNullability, fetchColumnSamples } from '@scandrix/mysql-inspector';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CredentialStoreService } from '../credentials/credential-store.service';

const ORDER_BY_CANDIDATES = ['id', 'created_at', 'updated_at', 'createdAt', 'updatedAt'];

/** Categories that need live value sampling (type/length analysis). */
const VALUE_SAMPLE_CATEGORIES = new Set(['LENGTH_MISMATCH', 'TYPE_MISMATCH']);

/** Categories that need a full-table NULL count. */
const NULLABILITY_CATEGORIES = new Set(['NULLABLE_MISMATCH']);

export interface ColumnNullabilityStats {
  hasNullValues: boolean;
  nullCount: number;
  totalRows: number;
}

export interface DriftColumnMetadata {
  modelPrimaryKey: boolean;
  modelAutoIncrement: boolean;
  dbPrimaryKey: boolean;
  dbAutoIncrement: boolean;
}

export interface DriftColumnSampleContext {
  values: string[];
  allValues: string[];
  distinctCount: number;
  sampleSize: number;
  orderByColumn: string | null;
  maxSampleLength: number;
  minSampleLength: number;
  meaningfulRowCount: number;
  nullStats: ColumnNullabilityStats | null;
  columnMeta: DriftColumnMetadata | null;
}

/**
 * Runs the live DB analysis appropriate for the drift finding's category.
 */
@Injectable()
export class ColumnSampleService {
  private readonly logger = new Logger(ColumnSampleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly credentials: CredentialStoreService,
  ) {}

  async fetchForDriftFinding(findingId: string): Promise<DriftColumnSampleContext | null> {
    const finding = await this.prisma.driftFinding.findUnique({
      where: { id: findingId },
      include: {
        report: { select: { scanId: true } },
      },
    });
    if (!finding?.tableName || !finding.columnName) return null;

    const columnMeta = await this.loadColumnMetadata(
      finding.report.scanId,
      finding.tableName,
      finding.columnName,
      finding.modelName,
    );

    const tableCtx = await this.resolveTableContext(finding.report.scanId, finding.tableName);
    if (!tableCtx) return null;

    let password: string;
    try {
      password = await this.credentials.reveal(tableCtx.passwordRef);
    } catch (err) {
      this.logger.warn({ err, findingId }, 'Column analysis: credential reveal failed.');
      return null;
    }

    const conn = {
      host: tableCtx.host,
      port: tableCtx.port,
      user: tableCtx.username,
      password,
      database: tableCtx.databaseName,
      connectTimeout: 8_000,
    };

    const empty: DriftColumnSampleContext = {
      values: [],
      allValues: [],
      distinctCount: 0,
      sampleSize: 0,
      orderByColumn: tableCtx.orderByColumn,
      maxSampleLength: 0,
      minSampleLength: 0,
      meaningfulRowCount: 0,
      nullStats: null,
      columnMeta,
    };

    try {
      let nullStats: ColumnNullabilityStats | null = null;
      if (NULLABILITY_CATEGORIES.has(finding.category)) {
        const stats = await fetchColumnNullability(conn, {
          tableName: tableCtx.actualTableName,
          columnName: finding.columnName,
        });
        nullStats = stats;
      }

      if (!VALUE_SAMPLE_CATEGORIES.has(finding.category)) {
        return { ...empty, nullStats };
      }

      const result = await fetchColumnSamples(conn, {
        tableName: tableCtx.actualTableName,
        columnName: finding.columnName,
        orderByColumn: tableCtx.orderByColumn,
        limit: 15,
      });

      return {
        values: result.values,
        allValues: result.allValues,
        distinctCount: result.distinctCount,
        sampleSize: result.values.length,
        orderByColumn: result.orderByUsed,
        maxSampleLength: result.maxSampleLength,
        minSampleLength: result.minSampleLength,
        meaningfulRowCount: result.meaningfulRowCount,
        nullStats,
        columnMeta,
      };
    } catch (err) {
      this.logger.warn(
        { err, findingId, table: tableCtx.actualTableName, column: finding.columnName },
        'Column analysis failed.',
      );
      return null;
    }
  }

  private async loadColumnMetadata(
    scanId: string,
    tableName: string,
    columnName: string,
    modelName: string | null,
  ): Promise<DriftColumnMetadata | null> {
    const modelCol = await this.prisma.sequelizeColumn.findFirst({
      where: {
        OR: [{ columnName }, { fieldName: columnName }],
        model: {
          OR: [{ tableName }, ...(modelName ? [{ modelName }] : [])],
          service: { scanId },
        },
      },
    });

    const snapshots = await this.prisma.dbSchemaSnapshot.findMany({
      where: { scanId, status: 'COMPLETED' },
      orderBy: { completedAt: 'desc' },
      include: {
        tables: {
          include: {
            columns: { where: { columnName } },
          },
        },
      },
    });

    const needle = tableName.toLowerCase();
    let dbCol: (typeof snapshots)[0]['tables'][0]['columns'][0] | undefined;
    for (const snap of snapshots) {
      const table = snap.tables.find((t) => t.tableName.toLowerCase() === needle);
      dbCol = table?.columns.find((c) => c.columnName === columnName);
      if (dbCol) break;
    }
    if (!modelCol && !dbCol) return null;

    return {
      modelPrimaryKey: modelCol?.primaryKey ?? false,
      modelAutoIncrement: modelCol?.autoIncrement ?? false,
      dbPrimaryKey: dbCol?.isPrimaryKey ?? false,
      dbAutoIncrement: /auto_increment/i.test(dbCol?.extra ?? ''),
    };
  }

  private async resolveTableContext(scanId: string, tableName: string) {
    const snapshots = await this.prisma.dbSchemaSnapshot.findMany({
      where: { scanId, status: 'COMPLETED' },
      include: {
        targetDb: true,
        tables: {
          where: { tableName: { equals: tableName } },
          include: {
            columns: { select: { columnName: true, isPrimaryKey: true } },
          },
        },
      },
      orderBy: { completedAt: 'desc' },
    });

    for (const snap of snapshots) {
      const table = snap.tables[0];
      if (!table) continue;
      const td = snap.targetDb;
      return {
        host: td.host,
        port: td.port,
        username: td.username,
        passwordRef: td.passwordRef,
        databaseName: td.databaseName,
        actualTableName: table.tableName,
        orderByColumn: pickOrderByColumn(table.columns),
      };
    }

    const looseSnapshots = await this.prisma.dbSchemaSnapshot.findMany({
      where: { scanId, status: 'COMPLETED' },
      include: {
        targetDb: true,
        tables: { include: { columns: { select: { columnName: true, isPrimaryKey: true } } } },
      },
      orderBy: { completedAt: 'desc' },
    });
    const needle = tableName.toLowerCase();
    for (const snap of looseSnapshots) {
      const table = snap.tables.find((t) => t.tableName.toLowerCase() === needle);
      if (!table) continue;
      const td = snap.targetDb;
      return {
        host: td.host,
        port: td.port,
        username: td.username,
        passwordRef: td.passwordRef,
        databaseName: td.databaseName,
        actualTableName: table.tableName,
        orderByColumn: pickOrderByColumn(table.columns),
      };
    }

    return null;
  }
}

function pickOrderByColumn(
  columns: Array<{ columnName: string; isPrimaryKey: boolean }>,
): string | null {
  const pks = columns.filter((c) => c.isPrimaryKey).map((c) => c.columnName);
  if (pks.length === 1) return pks[0] ?? null;
  const names = columns.map((c) => c.columnName);
  for (const candidate of ORDER_BY_CANDIDATES) {
    const hit = names.find((c) => c.toLowerCase() === candidate.toLowerCase());
    if (hit) return hit;
  }
  return null;
}
