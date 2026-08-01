import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { QueryAnalyzerService } from './query-analyzer.service';

/**
 * Approval-workflow tests for the Phase 4 hardening:
 *   - approve/reject race: status-precondition UPDATE → 409 on the loser
 *   - role gating: NORMAL can't approve/reject
 *   - step-up TOTP gate: HIGH/CRITICAL approvals require a fresh code
 *   - precondition checks: only PENDING_APPROVAL can be acted on
 *
 * These are unit tests with mocked Prisma + dependencies, so the assertions
 * are about CONTROL FLOW, not actual DB behaviour. The race coverage works
 * by stubbing `updateMany` to return count=0, which is what a real
 * concurrent loser would observe.
 */

jest.mock('@scandrix/config', () => ({
  loadConfig: () => ({
    SESSION_TTL_HOURS: 8,
    SESSION_JWT_SECRET: 'test-secret-at-least-32-characters-long-okay',
    CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
    RDS_HEALTH_PROVIDER: 'DEV_STUB',
    MAINTENANCE_WINDOW_START_HOUR: 0,
    MAINTENANCE_WINDOW_END_HOUR: 4,
  }),
}));

const NORMAL_USER = {
  id: 'normal-1',
  email: 'normal@cars24.com',
  role: 'NORMAL' as const,
  totpEnabled: false,
};
const DEVOPS_USER = {
  id: 'devops-1',
  email: 'devops@cars24.com',
  role: 'DEVOPS' as const,
  totpEnabled: true,
};

interface MockExecution {
  id: string;
  assessmentId: string;
  status:
    | 'PENDING_APPROVAL'
    | 'QUEUED'
    | 'REJECTED'
    | 'RUNNING'
    | 'COMPLETED'
    | 'FAILED'
    | 'CANCELLED';
  frozenSqlHash: string | null;
  frozenTargetDbId: string | null;
  scheduledAt: Date | null;
  assessment: {
    id: string;
    targetDbId: string;
    riskLevel: 'SAFE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    generatedSql: string;
    optimizedSql: string | null;
    errorMessage: string | null;
  };
}

interface ServiceMocks {
  execution?: MockExecution | null;
  updateManyCount?: number;
  decryptedSecret?: string;
  verifyTotp?: jest.Mock;
  totpEnabledOnUser?: boolean;
}

function makeService(opts: ServiceMocks = {}) {
  const exec = opts.execution;
  const updateManyCount = opts.updateManyCount ?? 1;

  const prismaMock = {
    queryExecution: {
      findUnique: jest.fn().mockResolvedValue(exec ?? null),
      findUniqueOrThrow: jest.fn().mockResolvedValue(exec),
      updateMany: jest.fn().mockResolvedValue({ count: updateManyCount }),
      update: jest.fn().mockResolvedValue(exec),
      create: jest.fn().mockResolvedValue(exec),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({
        totpEnabled: opts.totpEnabledOnUser ?? true,
        totpSecretCiphertext: Buffer.from('c'),
        totpSecretIv: Buffer.from('i'),
        totpSecretAuthTag: Buffer.from('a'),
      }),
    },
    queryAssessment: {
      findUnique: jest.fn().mockResolvedValue(exec?.assessment ?? null),
    },
  };

  const queueMock = {
    enqueueQueryExecute: jest.fn().mockResolvedValue(undefined),
  };
  const nlMock = {};
  const liveSchemaMock = {};
  const totpMock = {
    verify: opts.verifyTotp ?? jest.fn().mockReturnValue(true),
    decryptSecret: jest.fn().mockReturnValue(opts.decryptedSecret ?? 'BASE32SECRET'),
    generateCurrent: jest.fn().mockReturnValue('111111'),
  };
  // ScheduleSlotService is consulted on every approve/schedule path. These
  // unit tests focus on the approval workflow itself, so the slot service is
  // stubbed to always permit the time — its own behaviour is covered by
  // schedule-slot.spec.ts.
  const scheduleSlotMock = {
    assertNoConflict: jest.fn().mockResolvedValue(undefined),
    suggestNextSlot: jest.fn(),
    listOccupiedSlots: jest.fn().mockResolvedValue([]),
  };
  const chunkPlannerMock = {
    planForExecution: jest.fn().mockResolvedValue(null),
    initialCheckpoint: jest.fn(),
    requiresChunking: jest.fn().mockReturnValue(false),
    normalizeChunkSize: jest.fn((value?: number | null) => value ?? 10_000),
  };

  const service = new QueryAnalyzerService(
    prismaMock as never,
    nlMock as never,
    queueMock as never,
    liveSchemaMock as never,
    totpMock as never,
    scheduleSlotMock as never,
    chunkPlannerMock as never,
  );
  return { service, prismaMock, queueMock, totpMock, scheduleSlotMock, chunkPlannerMock };
}

function executionFixture(overrides: Partial<MockExecution> = {}): MockExecution {
  const sql = 'ALTER TABLE foo ADD COLUMN bar INT';
  return {
    id: 'exec-1',
    assessmentId: 'a-1',
    status: 'PENDING_APPROVAL',
    frozenSqlHash: null,
    frozenTargetDbId: null,
    scheduledAt: null,
    assessment: {
      id: 'a-1',
      targetDbId: 'td-1',
      riskLevel: 'SAFE',
      generatedSql: sql,
      optimizedSql: null,
      errorMessage: null,
    },
    ...overrides,
  };
}

describe('approveExecution — role + precondition gates', () => {
  it('NORMAL user gets 403 (only DEVOPS can approve)', async () => {
    const { service } = makeService({ execution: executionFixture() });
    await expect(
      service.approveExecution('exec-1', NORMAL_USER as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('Returns 404 when execution does not exist', async () => {
    const { service } = makeService({ execution: null });
    await expect(
      service.approveExecution('missing-id', DEVOPS_USER as never),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('Rejects approve attempt when status is not PENDING_APPROVAL', async () => {
    const { service } = makeService({
      execution: executionFixture({ status: 'COMPLETED' }),
    });
    await expect(
      service.approveExecution('exec-1', DEVOPS_USER as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('approveExecution — race-safe state transition (Phase 4 BLOCKER fix)', () => {
  it('Issues conditional UPDATE with status=PENDING_APPROVAL precondition', async () => {
    const { service, prismaMock } = makeService({
      execution: executionFixture(),
    });
    await service.approveExecution('exec-1', DEVOPS_USER as never);
    expect(prismaMock.queryExecution.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'exec-1', status: 'PENDING_APPROVAL' },
        data: expect.objectContaining({ status: 'QUEUED' }),
      }),
    );
  });

  it('Concurrent loser (updateMany count=0) gets 409 ConflictException', async () => {
    // Simulates: read sees PENDING_APPROVAL, but between the read and the
    // updateMany another DEVOPS rejected it — count returns 0.
    const { service } = makeService({
      execution: executionFixture(),
      updateManyCount: 0,
    });
    await expect(
      service.approveExecution('exec-1', DEVOPS_USER as never),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('approveExecution — step-up TOTP gate for HIGH/CRITICAL', () => {
  it('SAFE risk: no step-up code required, approves cleanly', async () => {
    const { service, prismaMock } = makeService({
      execution: executionFixture({ assessment: { ...executionFixture().assessment, riskLevel: 'SAFE' } }),
    });
    await service.approveExecution('exec-1', DEVOPS_USER as never);
    expect(prismaMock.queryExecution.updateMany).toHaveBeenCalled();
  });

  it('HIGH risk: rejects when no step-up code supplied', async () => {
    const { service } = makeService({
      execution: executionFixture({ assessment: { ...executionFixture().assessment, riskLevel: 'HIGH' } }),
    });
    await expect(
      service.approveExecution('exec-1', DEVOPS_USER as never, undefined, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('HIGH risk: rejects when supplied step-up code is wrong (ForbiddenException)', async () => {
    // We use HIGH not CRITICAL here on purpose: CRITICAL queries are blocked
    // upstream by assertExecutableAssessment and never reach the step-up gate.
    // HIGH is the most-restrictive risk level that still exercises the
    // step-up TOTP path.
    const scheduledAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const { service } = makeService({
      execution: executionFixture({
        assessment: { ...executionFixture().assessment, riskLevel: 'HIGH' },
      }),
      verifyTotp: jest.fn().mockReturnValue(false),
    });
    await expect(
      service.approveExecution('exec-1', DEVOPS_USER as never, scheduledAt, '000000'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('HIGH risk: accepts a valid step-up code + scheduledAt and proceeds to enqueue', async () => {
    // HIGH risk also requires a scheduledAt (mirrors the policy that
    // big-table ALTERs must be planned for a window). Pass one in.
    const scheduledAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const { service, prismaMock } = makeService({
      execution: executionFixture({
        assessment: { ...executionFixture().assessment, riskLevel: 'HIGH' },
      }),
      verifyTotp: jest.fn().mockReturnValue(true),
    });
    await service.approveExecution('exec-1', DEVOPS_USER as never, scheduledAt, '123456');
    expect(prismaMock.queryExecution.updateMany).toHaveBeenCalled();
  });

  it('Refuses HIGH when actor TOTP secret was just disabled (no enrolled secret)', async () => {
    // Simulates: a fellow DEVOPS just admin-reset this user's TOTP — even
    // though the JWT says totpEnabled=true, the DB lookup catches it.
    const scheduledAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const { service } = makeService({
      execution: executionFixture({
        assessment: { ...executionFixture().assessment, riskLevel: 'HIGH' },
      }),
      totpEnabledOnUser: false,
    });
    await expect(
      service.approveExecution('exec-1', DEVOPS_USER as never, scheduledAt, '123456'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('rejectExecution — race-safe and gated', () => {
  it('NORMAL user cannot reject', async () => {
    const { service } = makeService({ execution: executionFixture() });
    await expect(
      service.rejectExecution('exec-1', NORMAL_USER as never, 'reason here'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('Rejection reason must be >= 5 chars', async () => {
    const { service } = makeService({ execution: executionFixture() });
    await expect(
      service.rejectExecution('exec-1', DEVOPS_USER as never, 'hi'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('Race loser (updateMany count=0) gets 409 + existing-row inspection for message', async () => {
    const { service } = makeService({
      execution: executionFixture({ status: 'QUEUED' }), // already approved by another DEVOPS
      updateManyCount: 0,
    });
    await expect(
      service.rejectExecution('exec-1', DEVOPS_USER as never, 'too risky for prod'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('On success, updates with REJECTED + audit fields', async () => {
    const { service, prismaMock } = makeService({
      execution: executionFixture(),
    });
    await service.rejectExecution('exec-1', DEVOPS_USER as never, 'too risky for prod');
    expect(prismaMock.queryExecution.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'exec-1', status: 'PENDING_APPROVAL' },
        data: expect.objectContaining({
          status: 'REJECTED',
          rejectionReason: 'too risky for prod',
        }),
      }),
    );
  });
});
