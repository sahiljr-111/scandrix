import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@scandrix/db';
import { loadConfig } from '@scandrix/config';

/**
 * Default Prisma connection pool is `num_physical_cpus * 2 + 1` — fine for a
 * developer laptop, undersized for an API serving 25 developers. We size
 * explicitly so behaviour under load is predictable and doesn't depend on
 * the deploy box's CPU count.
 *
 * 25 dev sessions × ~2 in-flight queries per page render = ~50 concurrent
 * queries at burst; Prisma serialises within its pool so 25 connections is
 * enough headroom while still being polite to RDS (its default
 * `max_connections` is 90-150 depending on instance class — leave room for
 * the worker pool + other apps).
 *
 * Overridable via `DATABASE_POOL_LIMIT` env if a future deployment needs to
 * tune it without a code change.
 */
const DEFAULT_API_POOL_LIMIT = 25;
const MAX_API_POOL_LIMIT = 25;

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    const cfg = loadConfig();
    const baseUrl = cfg.DATABASE_URL;
    const desiredLimit = Math.min(cfg.DATABASE_POOL_LIMIT ?? DEFAULT_API_POOL_LIMIT, MAX_API_POOL_LIMIT);
    super({
      datasources: {
        db: { url: ensurePoolLimit(baseUrl, desiredLimit) },
      },
      log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Prisma connected.');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}

/**
 * Appends `connection_limit=N` to a Prisma DATABASE_URL if it isn't already
 * set. Prisma reads this query-string parameter when opening the pool, so we
 * don't need a separate config knob in the schema. Idempotent — the user can
 * still set it manually in `.env` and we won't override.
 */
function ensurePoolLimit(rawUrl: string, limit: number): string {
  try {
    const url = new URL(rawUrl);
    if (!url.searchParams.has('connection_limit')) {
      url.searchParams.set('connection_limit', String(limit));
    }
    return url.toString();
  } catch {
    // Bad URL — let Prisma fail loudly during $connect rather than masking it.
    return rawUrl;
  }
}
