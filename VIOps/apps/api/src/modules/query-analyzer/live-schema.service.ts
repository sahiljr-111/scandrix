import { Injectable, Logger } from '@nestjs/common';
import { inspectDatabase } from '@scandrix/mysql-inspector';
import type { InspectedTable } from '@scandrix/shared-types';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CredentialStoreService } from '../credentials/credential-store.service';

/**
 * Fetches a *live* INFORMATION_SCHEMA view scoped to a small set of tables.
 *
 * This exists so the Query Analyzer validates against current schema rather
 * than the stored snapshot — which goes stale the moment any DDL runs (via
 * Scandrix or directly against the DB by a human). The snapshot is still kept
 * as a fallback and for drift/optimization, which need a coherent
 * point-in-time view to operate on.
 *
 * Scope is limited to the tables referenced by the submitted SQL (typically
 * 1–3), so the additional DB load is bounded.
 */
@Injectable()
export class LiveSchemaService {
  private readonly logger = new Logger(LiveSchemaService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly credentials: CredentialStoreService,
  ) {}

  /**
   * Returns the live INFORMATION_SCHEMA view of the given tables on the
   * target DB. Returns null when the read fails — caller is expected to
   * fall back to the stored snapshot in that case so the analyze flow
   * never hard-fails on a transient DB hiccup.
   */
  async fetchTables(
    targetDbId: string,
    tableNames: string[],
  ): Promise<InspectedTable[] | null> {
    if (tableNames.length === 0) return [];
    const td = await this.prisma.targetDatabase.findUnique({ where: { id: targetDbId } });
    if (!td) return null;

    let password: string;
    try {
      password = await this.credentials.reveal(td.passwordRef);
    } catch (err) {
      this.logger.warn(
        { err, targetDbId, ref: td.passwordRef },
        'Live schema fetch: credential reveal failed — falling back to snapshot.',
      );
      return null;
    }

    try {
      const result = await inspectDatabase({
        host: td.host,
        port: td.port,
        user: td.username,
        password,
        database: td.databaseName,
        tableFilter: tableNames,
        connectTimeout: 8_000,
      });
      return result.tables;
    } catch (err) {
      this.logger.warn(
        { err, targetDbId, tableCount: tableNames.length },
        'Live schema fetch failed — falling back to snapshot.',
      );
      return null;
    }
  }
}
