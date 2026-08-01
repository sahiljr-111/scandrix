import { PrismaClient } from '@prisma/client';

export { PrismaClient };
export type {
  Prisma,
  User,
  UserRole,
  AuditLogEntry,
  Repository,
  RepositoryAssignment,
  Scan,
  ScanLog,
  Service,
  SequelizeModel,
  SequelizeColumn,
  SequelizeIndex,
  TargetDatabase,
  RepositoryDatabase,
  DbEnvironment,
  RdsResourceType,
  DbSchemaSnapshot,
  DbTable,
  DbColumn,
  DbIndex,
  DriftReport,
  DriftFinding,
  QueryAnalysis,
  QueryFinding,
  OptimizationReport,
  OptimizationFinding,
  AiRecommendation,
  AiConversation,
  AiMessage,
  QueryAssessment,
  QueryAssessmentIssue,
  QueryExecution,
  QueryExecutionChunkLog,
} from '@prisma/client';

let cached: PrismaClient | null = null;

/**
 * Returns a process-wide singleton PrismaClient. Apps that need a fresh client
 * (tests, scripts) should construct `new PrismaClient()` directly.
 */
export function getPrismaClient(): PrismaClient {
  if (!cached) {
    cached = new PrismaClient({
      log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    });
  }
  return cached;
}
