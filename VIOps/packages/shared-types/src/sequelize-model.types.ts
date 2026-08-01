import type { UUID } from './common.types.js';

/**
 * Normalized representation of a Sequelize datatype, decoupled from how it
 * appears in source (DataTypes.STRING(100), 'VARCHAR(100)', { type: ... }, etc).
 *
 * Future phases (drift detection) compare these structurally against
 * INFORMATION_SCHEMA output.
 */
export type NormalizedDataType =
  | { kind: 'STRING'; length: number | null }
  | { kind: 'CHAR'; length: number | null }
  | { kind: 'TEXT'; size: 'TINY' | 'MEDIUM' | 'LONG' | null }
  | { kind: 'INTEGER'; unsigned: boolean; length: number | null }
  | { kind: 'BIGINT'; unsigned: boolean }
  | { kind: 'TINYINT'; unsigned: boolean }
  | { kind: 'SMALLINT'; unsigned: boolean }
  | { kind: 'MEDIUMINT'; unsigned: boolean }
  | { kind: 'FLOAT'; precision: number | null; scale: number | null }
  | { kind: 'DOUBLE'; precision: number | null; scale: number | null }
  | { kind: 'DECIMAL'; precision: number | null; scale: number | null }
  | { kind: 'BOOLEAN' }
  | { kind: 'DATE'; precision: number | null }
  | { kind: 'DATEONLY' }
  | { kind: 'TIME' }
  | { kind: 'JSON' }
  | { kind: 'JSONB' }
  | { kind: 'UUID' }
  | { kind: 'UUIDV4' }
  | { kind: 'ENUM'; values: string[] }
  | { kind: 'BLOB'; size: 'TINY' | 'MEDIUM' | 'LONG' | null }
  | { kind: 'ARRAY'; inner: NormalizedDataType }
  | { kind: 'VIRTUAL' }
  | { kind: 'GEOMETRY' }
  | { kind: 'UNKNOWN'; raw: string };

export interface ParsedColumn {
  /** Field name as written in the model (camelCase typically). */
  fieldName: string;
  /** DB column name. Falls back to fieldName when `field` is not specified. */
  columnName: string;
  rawType: string;
  type: NormalizedDataType;
  allowNull: boolean;
  primaryKey: boolean;
  unique: boolean | string;
  autoIncrement: boolean;
  defaultValueRaw: string | null;
  defaultValueKind: 'literal' | 'sequelize-fn' | 'sequelize-literal' | 'now' | 'uuidv4' | null;
  comment: string | null;
  references: {
    model: string;
    key: string;
  } | null;
  validations: string[];
}

export interface ParsedIndex {
  name: string | null;
  fields: string[];
  unique: boolean;
  using: string | null;
  type: string | null;
}

export type SequelizeDefinitionStyle =
  /** sequelize.define('User', { ... }) */
  | 'DEFINE'
  /** class User extends Model { static init(...) } */
  | 'CLASS_INIT'
  /** @Table / @Column decorators (sequelize-typescript). Phase 1 detects but does not deep-parse. */
  | 'DECORATOR';

export interface ParsedSequelizeModel {
  modelName: string;
  tableName: string;
  filePath: string;
  definitionStyle: SequelizeDefinitionStyle;
  timestamps: boolean;
  paranoid: boolean;
  underscored: boolean;
  freezeTableName: boolean;
  schemaName: string | null;
  columns: ParsedColumn[];
  indexes: ParsedIndex[];
  /** Parser issues encountered when extracting this model. Non-fatal. */
  warnings: ParserWarning[];
}

export interface ParserWarning {
  code: string;
  message: string;
  loc?: { line: number; column: number };
}

export interface ParseResult {
  models: ParsedSequelizeModel[];
  /** Files that could not be parsed at all (syntax errors etc). */
  failures: Array<{ filePath: string; error: string }>;
}

// ---- Stored / API-facing variants ----

export interface SequelizeModelRecord extends Omit<ParsedSequelizeModel, 'columns' | 'indexes'> {
  id: UUID;
  serviceId: UUID;
  columns: SequelizeColumnRecord[];
  indexes: SequelizeIndexRecord[];
}

export interface SequelizeColumnRecord extends ParsedColumn {
  id: UUID;
  modelId: UUID;
}

export interface SequelizeIndexRecord extends ParsedIndex {
  id: UUID;
  modelId: UUID;
}
