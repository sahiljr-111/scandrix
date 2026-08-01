import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { ThrottlerModule } from '@nestjs/throttler';
import { PerUserThrottlerGuard } from './common/throttler/per-user-throttler.guard';
import { APP_GUARD } from '@nestjs/core';
import { loadConfig } from '@scandrix/config';
import { PrismaModule } from './common/prisma/prisma.module';
import { QueueModule } from './modules/queue/queue.module';
import { GithubModule } from './modules/github/github.module';
import { CredentialsModule } from './modules/credentials/credentials.module';
import { RepositoriesModule } from './modules/repositories/repositories.module';
import { ScansModule } from './modules/scans/scans.module';
import { WebhooksModule } from './modules/webhooks/webhooks.module';
import { HealthModule } from './modules/health/health.module';
import { TargetDatabasesModule } from './modules/target-databases/target-databases.module';
import { DriftModule } from './modules/drift/drift.module';
import { QueryAnalysisModule } from './modules/query-analysis/query-analysis.module';
import { OptimizationModule } from './modules/optimization/optimization.module';
import { AiModule } from './modules/ai/ai.module';
import { QueryAnalyzerModule } from './modules/query-analyzer/query-analyzer.module';
import { AuthModule } from './modules/auth/auth.module';
import { JwtAuthGuard } from './modules/auth/guards/jwt-auth.guard';
import { RolesGuard } from './modules/auth/guards/roles.guard';
import { TotpEnrollmentGuard } from './modules/auth/guards/totp-enrollment.guard';
import { AuditModule } from './modules/audit/audit.module';
import { UsersModule } from './modules/users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [() => loadConfig()],
    }),
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? 'info',
        transport:
          process.env.NODE_ENV !== 'production'
            ? {
                target: 'pino-pretty',
                options: { colorize: true, translateTime: 'SYS:HH:MM:ss.l' },
              }
            : undefined,
        redact: {
          paths: [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.body.patToken',
            'req.body.password',
          ],
          censor: '[REDACTED]',
        },
      },
    }),
    // Two throttler buckets. The default bucket is loose because in dev a
    // single machine often runs several browser sessions (DEVOPS in one
    // window, NORMAL incognito in another, plus the layout's /auth/me
    // heartbeat on every render). 600/min/IP = 10 req/sec — enough headroom
    // for that without losing useful runaway-loop protection. The tight
    // 'auth' bucket guards the credential-checking routes (login + TOTP
    // verify) against brute-force; 20/min is comfortable for a human who
    // fat-fingers a code.
    ThrottlerModule.forRoot([
      { name: 'default', ttl: 60_000, limit: 600 },
      { name: 'auth', ttl: 60_000, limit: 20 },
    ]),
    PrismaModule,
    AuthModule,
    AuditModule,
    UsersModule,
    QueueModule,
    CredentialsModule,
    GithubModule,
    RepositoriesModule,
    TargetDatabasesModule,
    ScansModule,
    DriftModule,
    QueryAnalysisModule,
    OptimizationModule,
    AiModule,
    QueryAnalyzerModule,
    WebhooksModule,
    HealthModule,
  ],
  // Guard order matters and runs in registration order:
  //   1. Throttler — cheap, doesn't need DB.
  //   2. JwtAuthGuard — populates req.user (skipped for @Public routes).
  //   3. TotpEnrollmentGuard — closes the "DEVOPS without TOTP can still
  //      curl the API" hole. Routes the enrollment page legitimately needs
  //      opt in via @AllowPendingTotp().
  //   4. RolesGuard — final @Roles(...) check.
  providers: [
    // PerUserThrottlerGuard keys the bucket by user id (post-auth) so 25 devs
    // behind a shared NAT don't starve each other.
    { provide: APP_GUARD, useClass: PerUserThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: TotpEnrollmentGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
