import { existsSync } from 'node:fs';
import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  API_PORT: z.coerce.number().int().positive().default(4000),
  API_HOST: z.string().default('0.0.0.0'),
  API_BASE_URL: z.string().url().default('http://localhost:4000'),

  WEB_PORT: z.coerce.number().int().positive().default(3000),

  DATABASE_URL: z.string().url(),
  /**
   * Prisma connection pool size. Default 25 for the API (sized for ~25
   * developers + headroom). Worker uses a smaller pool — see worker's
   * Prisma init. Set this explicitly only if you need to override the
   * code default.
   */
  DATABASE_POOL_LIMIT: z.coerce.number().int().positive().optional(),
  REDIS_URL: z.string().url(),

  MAINTENANCE_WINDOW_START_HOUR: z.coerce.number().int().min(0).max(23).default(0),
  MAINTENANCE_WINDOW_END_HOUR: z.coerce.number().int().min(1).max(24).default(4),
  QUERY_EXECUTION_MAX_DURATION_MS: z.coerce.number().int().positive().default(2 * 60 * 60 * 1000),
  RDS_HEALTH_PROVIDER: z.enum(['DEV_STUB', 'CLOUDWATCH']).default('DEV_STUB'),
  AWS_REGION: z.string().optional(),
  RDS_CLOUDWATCH_LOOKBACK_MINUTES: z.coerce.number().int().positive().default(5),
  RDS_CPU_WARNING_PERCENT: z.coerce.number().positive().max(100).default(70),
  RDS_CPU_CRITICAL_PERCENT: z.coerce.number().positive().max(100).default(85),
  RDS_FREEABLE_MEMORY_WARNING_BYTES: z.coerce.number().positive().default(512 * 1024 * 1024),
  RDS_FREEABLE_MEMORY_CRITICAL_BYTES: z.coerce.number().positive().default(256 * 1024 * 1024),
  RDS_CONNECTIONS_WARNING: z.coerce.number().int().positive().default(150),
  RDS_CONNECTIONS_CRITICAL: z.coerce.number().int().positive().default(200),
  RDS_READ_IOPS_WARNING: z.coerce.number().positive().default(800),
  RDS_READ_IOPS_CRITICAL: z.coerce.number().positive().default(1000),
  RDS_WRITE_IOPS_WARNING: z.coerce.number().positive().default(800),
  RDS_WRITE_IOPS_CRITICAL: z.coerce.number().positive().default(1000),
  RDS_DISK_QUEUE_DEPTH_WARNING: z.coerce.number().positive().default(5),
  RDS_DISK_QUEUE_DEPTH_CRITICAL: z.coerce.number().positive().default(10),
  RDS_LOCK_WAITS_WARNING: z.coerce.number().int().min(0).default(1),
  RDS_LOCK_WAITS_CRITICAL: z.coerce.number().int().min(1).default(5),
  RDS_CPU_HIGH_WATERMARK_PERCENT: z.coerce.number().positive().max(100).default(85),
  RDS_DB_LOAD_HIGH_WATERMARK: z.coerce.number().positive().default(1),
  RDS_CONNECTIONS_HIGH_WATERMARK: z.coerce.number().int().positive().default(200),
  RDS_LOCK_WAIT_HIGH_WATERMARK_MS: z.coerce.number().int().positive().default(5000),
  RDS_REPLICATION_LAG_HIGH_WATERMARK_SECONDS: z.coerce.number().int().positive().default(30),
  RDS_IOPS_HIGH_WATERMARK: z.coerce.number().positive().default(1000),

  GITHUB_PAT: z.string().optional(),
  GITHUB_WEBHOOK_SECRET: z.string().optional(),

  CREDENTIAL_ENCRYPTION_KEY: z
    .string()
    .min(1, 'CREDENTIAL_ENCRYPTION_KEY is required (32 random bytes, base64-encoded)'),

  // ---- Phase 1 RBAC: session JWT signing ----
  // 32+ random bytes (any encoding). Rotating this invalidates every active
  // session immediately. Generate with:
  //   node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"
  SESSION_JWT_SECRET: z
    .string()
    .min(32, 'SESSION_JWT_SECRET must be at least 32 chars'),
  // Session lifetime in hours. Default 8 (a working day). Short enough that
  // a stolen cookie doesn't outlast a single shift.
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(8),
  // CORS allow-list. Comma-separated absolute origins, e.g.
  //   CORS_ORIGINS=http://localhost:3000,https://scandrix.cars24.com
  // Default keeps Phase 1/2 behaviour (only the local Next.js dev server). In
  // production, set this to your actual web origin — `*` is rejected because
  // CORS with credentials forbids wildcards.
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:3000'),
  // Bootstrap credentials for the first DEVOPS user. Read by the
  // `scandrix:bootstrap-admin` script; ignored at runtime.
  BOOTSTRAP_ADMIN_EMAIL: z.string().email().optional(),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().min(8).optional(),

  SCANDRIX_WORKSPACE_DIR: z.string().default('./.scandrix-workspace'),

  // ---- Phase 5: AI providers ----
  // Default provider used for finding enrichment + conversational DBA.
  // Override per-call if needed via the AiProvider interface.
  AI_PROVIDER: z.enum(['GEMINI', 'CLAUDE', 'OPENAI']).default('GEMINI'),
  AI_DEFAULT_MODEL: z.string().default('gemini-2.0-flash'),
  // Hard cap on tokens emitted per single response. Defense against runaway streams.
  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(2048),
  // Per-conversation message cap — defense against accidental loops in the UI.
  AI_CONVERSATION_MAX_MESSAGES: z.coerce.number().int().positive().default(40),

  GEMINI_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  // Optional override for OpenAI-compatible endpoints (OpenRouter, GitHub
  // Models, Groq, local proxy, …). Leave unset to use the official OpenAI API.
  OPENAI_BASE_URL: z.string().url().optional(),
});

export type AppConfig = z.infer<typeof envSchema>;

let cached: AppConfig | null = null;

export interface LoadConfigOptions {
  /** If true, runs `dotenv.config()` before validation. Default true. */
  loadDotenv?: boolean;
  /** Force re-load (mainly for tests). */
  fresh?: boolean;
}

export function loadConfig(options: LoadConfigOptions = {}): AppConfig {
  const { loadDotenv: shouldLoad = true, fresh = false } = options;
  if (cached && !fresh) return cached;

  if (shouldLoad) {
    const envPath = findEnvFile();
    if (envPath) {
      loadDotenv({ path: envPath });
    } else {
      loadDotenv();
    }
  }

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }

  cached = parsed.data;
  return cached;
}

export { envSchema };

/**
 * Walks upward from `process.cwd()` looking for a `.env` file. Returns its
 * absolute path or null. Used so that the API, worker, and any package script
 * pick up the workspace-root `.env` regardless of which package directory
 * Node was launched from (turbo / pnpm filter both set cwd to the package).
 */
function findEnvFile(): string | null {
  const maxLevels = 6;
  let dir = process.cwd();
  for (let i = 0; i < maxLevels; i++) {
    const candidate = path.join(dir, '.env');
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
