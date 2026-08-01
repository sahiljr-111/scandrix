import { decrypt, loadKeyFromBase64 } from '@scandrix/crypto';
import { loadConfig } from '@scandrix/config';
import type { Prisma, PrismaClient } from '@scandrix/db';
import type { Logger } from '@scandrix/logger';
import { inspectDatabase } from '@scandrix/mysql-inspector';

type JsonIn = Prisma.InputJsonValue;

const encryptionKey = loadKeyFromBase64(loadConfig().CREDENTIAL_ENCRYPTION_KEY);

/**
 * Updates the latest COMPLETED snapshot for a target DB by re-reading
 * INFORMATION_SCHEMA for a small set of tables (typically the tables touched
 * by a Scandrix-executed DDL) and replacing those rows in the snapshot.
 *
 * Why: the Query Analyzer now always validates against live INFORMATION_SCHEMA,
 * so the stored snapshot is no longer the source of truth for analysis. But
 * the snapshot is still surfaced in the UI ("snapshot of X tables, Y columns")
 * and used by NL→SQL translation context. Keeping it close to reality after
 * each DDL prevents misleading UI counts and keeps AI suggestions grounded.
 *
 * Non-fatal: any error here is logged and swallowed — the execution itself
 * already completed successfully, and the live-validation path keeps working
 * regardless of snapshot freshness.
 */
export async function refreshSnapshotForTables(args: {
  prisma: PrismaClient;
  log: Logger;
  targetDbId: string;
  tableNames: string[];
}): Promise<void> {
  const { prisma, log, targetDbId, tableNames } = args;
  if (tableNames.length === 0) return;

  try {
    const td = await prisma.targetDatabase.findUnique({ where: { id: targetDbId } });
    if (!td) return;

    const snapshot = await prisma.dbSchemaSnapshot.findFirst({
      where: { targetDbId, status: 'COMPLETED' },
      orderBy: { completedAt: 'desc' },
    });
    // If no snapshot has ever completed for this target DB there is nothing to
    // patch. A future scan will produce one from scratch.
    if (!snapshot) {
      log.info(
        { targetDbId, tables: tableNames.length },
        'Post-DDL refresh: no completed snapshot exists yet; skipping.',
      );
      return;
    }

    const credential = await prisma.encryptedCredential.findUnique({
      where: { label: td.passwordRef },
    });
    if (!credential) {
      log.warn({ targetDbId, ref: td.passwordRef }, 'Post-DDL refresh: credential missing.');
      return;
    }
    const password = decrypt(
      {
        ciphertext: Buffer.from(credential.ciphertext),
        iv: Buffer.from(credential.iv),
        authTag: Buffer.from(credential.authTag),
      },
      encryptionKey,
    );

    const result = await inspectDatabase({
      host: td.host,
      port: td.port,
      user: td.username,
      password,
      database: td.databaseName,
      tableFilter: tableNames,
      connectTimeout: 8_000,
    });

    // For each requested table: drop any existing snapshot row (cascade clears
    // columns + indexes), then create the fresh one if the table still exists
    // in the DB. A DROP TABLE results in `result.tables` having no entry for
    // that name, so the row stays deleted — which is exactly what we want.
    await prisma.dbTable.deleteMany({
      where: { snapshotId: snapshot.id, tableName: { in: tableNames } },
    });

    const liveByLowerName = new Map<string, (typeof result.tables)[number]>();
    for (const t of result.tables) liveByLowerName.set(t.tableName.toLowerCase(), t);

    for (const table of result.tables) {
      await prisma.dbTable.create({
        data: {
          snapshotId: snapshot.id,
          schemaName: table.schemaName,
          tableName: table.tableName,
          engine: table.engine,
          charset: table.charset,
          collation: table.collation,
          rowCount: table.rowCount !== null ? BigInt(table.rowCount) : null,
          dataSizeBytes: table.dataSizeBytes !== null ? BigInt(table.dataSizeBytes) : null,
          comment: table.comment,
          columns: {
            create: table.columns.map((c) => ({
              columnName: c.columnName,
              ordinalPosition: c.ordinalPosition,
              dataType: c.dataType,
              columnType: c.columnType,
              normalizedType: c.normalizedType as unknown as JsonIn,
              isNullable: c.isNullable,
              columnDefault: c.columnDefault,
              charset: c.charset,
              collation: c.collation,
              isPrimaryKey: c.isPrimaryKey,
              isUnique: c.isUnique,
              extra: c.extra,
              comment: c.comment,
            })),
          },
          indexes: {
            create: table.indexes.map((i) => ({
              indexName: i.indexName,
              isUnique: i.isUnique,
              isPrimary: i.isPrimary,
              indexType: i.indexType,
              columns: i.columns as unknown as JsonIn,
            })),
          },
        },
      });
    }

    // Recompute aggregate counts so the UI's "snapshot of X tables, Y columns"
    // label stays accurate after DROP TABLE / CREATE TABLE etc.
    const tableCount = await prisma.dbTable.count({ where: { snapshotId: snapshot.id } });
    const columnAgg = await prisma.dbColumn.count({
      where: { table: { snapshotId: snapshot.id } },
    });
    await prisma.dbSchemaSnapshot.update({
      where: { id: snapshot.id },
      data: { tableCount, columnCount: columnAgg },
    });
    await prisma.targetDatabase.update({
      where: { id: targetDbId },
      data: { lastInspectedAt: new Date() },
    });

    log.info(
      {
        targetDbId,
        snapshotId: snapshot.id,
        refreshed: tableNames.length,
        liveFound: liveByLowerName.size,
        droppedFromSnapshot: tableNames.length - liveByLowerName.size,
      },
      'Post-DDL snapshot refresh complete.',
    );
  } catch (err) {
    log.warn(
      { err, targetDbId, tables: tableNames.length },
      'Post-DDL snapshot refresh failed; snapshot stays stale (live validation unaffected).',
    );
  }
}
