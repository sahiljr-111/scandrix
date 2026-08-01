import type { Scan, Service, SequelizeModel, SequelizeColumn, SequelizeIndex } from '@scandrix/db';

export function toScanResponse(row: Scan) {
  return {
    id: row.id,
    repositoryId: row.repositoryId,
    branch: row.branch,
    commitSha: row.commitSha,
    status: row.status,
    trigger: row.trigger,
    environment: row.environment,
    workspacePath: row.workspacePath,
    errorMessage: row.errorMessage,
    stats: row.stats,
    startedAt: row.startedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface ScanDetail extends ReturnType<typeof toScanResponse> {
  services: Array<
    ReturnType<typeof toServiceResponse> & {
      models: ReturnType<typeof toModelResponse>[];
    }
  >;
}

export function toServiceResponse(row: Service) {
  return {
    id: row.id,
    name: row.name,
    relativePath: row.relativePath,
    packageJsonName: row.packageJsonName,
    packageJsonVersion: row.packageJsonVersion,
    nodeEngine: row.nodeEngine,
    hasSequelize: row.hasSequelize,
    sequelizeVersion: row.sequelizeVersion,
    modelsDirPath: row.modelsDirPath,
    migrationsDirPath: row.migrationsDirPath,
    // Stored as Json in MySQL because MySQL has no array type. Coerce back to string[].
    dbConfigPaths: toStringArray(row.dbConfigPaths),
  };
}

export function toModelResponse(
  row: SequelizeModel & { columns: SequelizeColumn[]; indexes: SequelizeIndex[] },
) {
  return {
    id: row.id,
    modelName: row.modelName,
    tableName: row.tableName,
    filePath: row.filePath,
    definitionStyle: row.definitionStyle,
    timestamps: row.timestamps,
    paranoid: row.paranoid,
    underscored: row.underscored,
    freezeTableName: row.freezeTableName,
    schemaName: row.schemaName,
    warnings: row.warnings,
    columns: row.columns.map((c) => ({
      id: c.id,
      fieldName: c.fieldName,
      columnName: c.columnName,
      rawType: c.rawType,
      normalizedType: c.normalizedType,
      allowNull: c.allowNull,
      primaryKey: c.primaryKey,
      unique: c.unique,
      autoIncrement: c.autoIncrement,
      defaultValueRaw: c.defaultValueRaw,
      defaultValueKind: c.defaultValueKind,
      comment: c.comment,
      references: c.references,
      validations: c.validations,
    })),
    indexes: row.indexes.map((i) => ({
      id: i.id,
      name: i.name,
      fields: toStringArray(i.fields),
      unique: i.unique,
      using: i.using,
      type: i.type,
    })),
  };
}

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((v): v is string => typeof v === 'string');
  }
  return [];
}
