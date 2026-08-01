/**
 * Known application schema entities (Sequelize models / DB tables) for a scan.
 * Query findings are only emitted when a call site targets one of these —
 * not AWS SDKs, config objects, or other third-party receivers.
 */

export interface SchemaEntityInput {
  modelName: string;
  tableName: string;
}

/** Receivers that share Sequelize-like method names but are never DB models. */
const RECEIVER_DENYLIST = new Set(
  [
    'aws',
    'axios',
    'config',
    'configuration',
    'logger',
    'console',
    'process',
    'redis',
    'cache',
    's3',
    'sqs',
    'sns',
    'lambda',
    'crypto',
    'fs',
    'path',
    'util',
    'events',
    'stream',
    'buffer',
    'http',
    'https',
    'express',
    'router',
    'stripe',
    'twilio',
    'firebase',
    'mongoose',
    'bull',
    'bullmq',
    'ioredis',
    'array',
    'object',
    'json',
    'math',
    'date',
    'promise',
    'map',
    'set',
  ].map((s) => s.toLowerCase()),
);

const DB_QUERY_RECEIVER = /(^|\.)(sequelize|db|connection|pool|knex|mysql|queryInterface)(\.|$)/i;

export class SchemaRegistry {
  private readonly identifiers = new Set<string>();
  private readonly tableNames: string[] = [];

  constructor(entities: SchemaEntityInput[]) {
    for (const entity of entities) {
      this.register(entity.modelName);
      this.register(entity.tableName);
      if (entity.tableName) this.tableNames.push(entity.tableName);
    }
  }

  get size(): number {
    return this.identifiers.size;
  }

  /** True when `<Receiver>.findAll()` / `.update()` targets a known app model. */
  isKnownModelReceiver(call: {
    receiverName: string | null;
    receiverChain: string;
  }): boolean {
    if (this.identifiers.size === 0) return false;
    if (call.receiverChain === '<dynamic>') return false;

    const parts = call.receiverChain.split('.').filter(Boolean);
    for (const part of parts) {
      if (isDenied(part)) continue;
      if (this.matchesIdentifier(part)) return true;
    }

    if (call.receiverName && !isDenied(call.receiverName) && this.matchesIdentifier(call.receiverName)) {
      return true;
    }

    return false;
  }

  /**
   * True for `sequelize.query()` / `db.execute()` on a DB connection AND the
   * SQL text references at least one known application table/model name.
   */
  isKnownSchemaQueryCall(call: { receiverChain: string }, sqlText: string | null): boolean {
    if (this.identifiers.size === 0) return false;
    if (!DB_QUERY_RECEIVER.test(call.receiverChain)) return false;
    if (!sqlText || sqlText.trim().length === 0) return false;
    return this.sqlReferencesKnownSchema(sqlText);
  }

  sqlReferencesKnownSchema(sql: string): boolean {
    if (this.tableNames.length === 0 && this.identifiers.size === 0) return false;
    const haystack = sql;

    for (const table of this.tableNames) {
      if (table.length > 0 && containsSqlIdentifier(haystack, table)) return true;
    }

    for (const id of this.identifiers) {
      if (id.length < 2) continue;
      if (containsSqlIdentifier(haystack, id)) return true;
    }

    return false;
  }

  private register(name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    this.identifiers.add(trimmed);
    this.identifiers.add(trimmed.toLowerCase());
  }

  private matchesIdentifier(name: string): boolean {
    return this.identifiers.has(name) || this.identifiers.has(name.toLowerCase());
  }
}

function isDenied(name: string): boolean {
  return RECEIVER_DENYLIST.has(name.toLowerCase());
}

function containsSqlIdentifier(sql: string, identifier: string): boolean {
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}\\b`, 'i').test(sql);
}
