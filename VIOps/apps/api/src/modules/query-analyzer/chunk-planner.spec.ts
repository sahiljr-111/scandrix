import { planChunkedExecution } from '@scandrix/query-validator';
import type { InspectedTable } from '@scandrix/shared-types';

const usersTable: InspectedTable = {
  schemaName: 'app',
  tableName: 'users',
  engine: 'InnoDB',
  charset: 'utf8mb4',
  collation: 'utf8mb4_0900_ai_ci',
  rowCount: 4_000_000,
  dataSizeBytes: null,
  comment: null,
  columns: [
    {
      columnName: 'id',
      ordinalPosition: 1,
      dataType: 'bigint',
      columnType: 'bigint unsigned',
      normalizedType: { kind: 'BIGINT', unsigned: true },
      isNullable: false,
      columnDefault: null,
      charset: null,
      collation: null,
      isPrimaryKey: true,
      isUnique: true,
      extra: 'auto_increment',
      comment: null,
    },
    {
      columnName: 'status',
      ordinalPosition: 2,
      dataType: 'varchar',
      columnType: 'varchar(32)',
      normalizedType: { kind: 'STRING', length: 32 },
      isNullable: false,
      columnDefault: null,
      charset: 'utf8mb4',
      collation: 'utf8mb4_0900_ai_ci',
      isPrimaryKey: false,
      isUnique: false,
      extra: null,
      comment: null,
    },
  ],
  indexes: [
    {
      indexName: 'PRIMARY',
      isUnique: true,
      isPrimary: true,
      indexType: 'BTREE',
      columns: [{ columnName: 'id', seqInIndex: 1, subPart: null, collation: 'A' }],
    },
  ],
};

describe('chunk planner gate', () => {
  it('builds a primary-key cursor plan for an idempotent single-table UPDATE', () => {
    const result = planChunkedExecution({
      riskLevel: 'HIGH',
      sql: "UPDATE users SET status = 'inactive' WHERE status = 'pending'",
      tables: [usersTable],
      chunkSize: 5_000,
    });

    expect(result.chunkable).toBe(true);
    if (!result.chunkable) return;
    expect(result.plan.chunkSize).toBe(5_000);
    expect(result.plan.primaryKeyColumn).toBe('id');
    expect(result.plan.applySqlTemplate).toContain('__SCANDRIX_PK_LIST__');
    expect(result.plan.selectIdsSql).toContain('FOR UPDATE SKIP LOCKED');
  });

  it('blocks non-idempotent UPDATE expressions', () => {
    const result = planChunkedExecution({
      riskLevel: 'MEDIUM',
      sql: 'UPDATE users SET status = NOW() WHERE status = \'pending\'',
      tables: [usersTable],
    });

    expect(result.chunkable).toBe(false);
    if (result.chunkable) return;
    expect(result.reason).toContain('idempotent literals');
  });

  it('blocks DDL from chunked scheduled execution', () => {
    const result = planChunkedExecution({
      riskLevel: 'HIGH',
      sql: 'ALTER TABLE users ADD COLUMN deleted_at datetime',
      tables: [usersTable],
    });

    expect(result.chunkable).toBe(false);
  });
});
