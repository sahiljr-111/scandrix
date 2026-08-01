import { QueryAnalyzerService } from './query-analyzer.service';

let mockRdsHealthProvider: 'DEV_STUB' | 'CLOUDWATCH' = 'DEV_STUB';

jest.mock('@scandrix/config', () => ({
  loadConfig: () => ({
    SESSION_TTL_HOURS: 8,
    SESSION_JWT_SECRET: 'test-secret-at-least-32-characters-long-okay',
    CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
    RDS_HEALTH_PROVIDER: mockRdsHealthProvider,
    MAINTENANCE_WINDOW_START_HOUR: 0,
    MAINTENANCE_WINDOW_END_HOUR: 4,
  }),
}));

const DEVOPS_USER = {
  id: 'devops-1',
  email: 'devops@cars24.com',
  role: 'DEVOPS' as const,
  totpEnabled: true,
};

function assessment(
  environment: 'STAGING' | 'PRODUCTION',
  riskLevel: 'MEDIUM' | 'HIGH',
  targetDbOverrides: Record<string, unknown> = {},
) {
  return {
    id: 'assessment-1',
    targetDbId: 'target-1',
    riskLevel,
    generatedSql: 'UPDATE orders SET status = status WHERE id > 0',
    optimizedSql: null,
    errorMessage: null,
    targetDb: {
      environment,
      label: 'orders-prod',
      awsRegion: null,
      rdsResourceType: null,
      rdsDbInstanceIdentifier: null,
      rdsDbClusterIdentifier: null,
      rdsInstanceIdentifierForHealth: null,
      ...targetDbOverrides,
    },
  };
}

function chunkPlan() {
  return {
    kind: 'primary-key-cursor',
    operation: 'UPDATE',
    tableName: 'orders',
    tableAlias: null,
    primaryKeyColumn: 'id',
    chunkSize: 10_000,
    estimatedTotalRows: null,
    selectIdsSql: 'SELECT id AS __scandrix_pk FROM orders WHERE id > ? ORDER BY id LIMIT ?',
    selectRowsSql: null,
    applySqlTemplate: 'UPDATE orders SET status = status WHERE id IN (__SCANDRIX_PK_LIST__)',
    pkListToken: '__SCANDRIX_PK_LIST__',
  };
}

function makeService(input: {
  assessment: ReturnType<typeof assessment>;
  plannedChunk?: ReturnType<typeof chunkPlan> | null;
  pendingExecution?: Record<string, unknown> | null;
}) {
  const createdExecution = { id: 'execution-1' };
  const prismaMock = {
    queryAssessment: {
      findUnique: jest.fn().mockResolvedValue(input.assessment),
    },
    queryExecution: {
      create: jest.fn().mockResolvedValue(createdExecution),
      update: jest.fn(),
      findUnique: jest.fn().mockResolvedValue(input.pendingExecution ?? null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'execution-1' }),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({
        totpEnabled: true,
        totpSecretCiphertext: Buffer.from('c'),
        totpSecretIv: Buffer.from('i'),
        totpSecretAuthTag: Buffer.from('a'),
      }),
    },
  };
  const queueMock = { enqueueQueryExecute: jest.fn().mockResolvedValue(undefined) };
  const chunkPlannerMock = {
    planForExecution: jest.fn().mockResolvedValue(input.plannedChunk ?? null),
    initialCheckpoint: jest.fn().mockReturnValue({ kind: 'primary-key-cursor' }),
  };
  const service = new QueryAnalyzerService(
    prismaMock as never,
    {} as never,
    queueMock as never,
    {} as never,
    {
      verify: jest.fn().mockReturnValue(true),
      decryptSecret: jest.fn().mockReturnValue('BASE32SECRET'),
      generateCurrent: jest.fn().mockReturnValue('111111'),
    } as never,
    {
      assertNoConflict: jest.fn().mockResolvedValue(undefined),
    } as never,
    chunkPlannerMock as never,
  );
  return { service, prismaMock, queueMock, chunkPlannerMock };
}

describe('QueryAnalyzerService STAGING scheduler bypass', () => {
  beforeEach(() => {
    mockRdsHealthProvider = 'DEV_STUB';
  });

  it('STAGING direct execution bypasses production scheduling and chunking', async () => {
    const { service, prismaMock, chunkPlannerMock } = makeService({
      assessment: assessment('STAGING', 'HIGH'),
    });

    await service.schedule(
      'assessment-1',
      { approvalNote: 'safe staging validation run' } as never,
      DEVOPS_USER as never,
    );

    expect(chunkPlannerMock.planForExecution).not.toHaveBeenCalled();
    expect(prismaMock.queryExecution.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          chunkingRequired: false,
          chunkPlan: undefined,
          batchSize: null,
          maxExecutionDurationMs: null,
          windowEndsAt: null,
        }),
      }),
    );
  });

  it('PRODUCTION still requires chunk planning for MEDIUM/HIGH', async () => {
    const plan = chunkPlan();
    const { service, prismaMock, chunkPlannerMock } = makeService({
      assessment: assessment('PRODUCTION', 'MEDIUM', {
        awsRegion: 'ap-south-1',
        rdsResourceType: 'DB_INSTANCE',
        rdsDbInstanceIdentifier: 'orders-prod-1',
      }),
      plannedChunk: plan,
    });

    await service.schedule(
      'assessment-1',
      { approvalNote: 'production change is approved', chunkSize: 10_000 } as never,
      DEVOPS_USER as never,
    );

    expect(chunkPlannerMock.planForExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        targetDbId: 'target-1',
        riskLevel: 'MEDIUM',
      }),
    );
    expect(prismaMock.queryExecution.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          chunkingRequired: true,
          chunkPlan: plan,
          batchSize: 10_000,
        }),
      }),
    );
  });

  it('PRODUCTION missing RDS mapping in CLOUDWATCH mode fails before queueing', async () => {
    mockRdsHealthProvider = 'CLOUDWATCH';
    const { service, prismaMock, queueMock, chunkPlannerMock } = makeService({
      assessment: assessment('PRODUCTION', 'MEDIUM'),
    });

    await expect(
      service.schedule(
        'assessment-1',
        { approvalNote: 'production change is approved' } as never,
        DEVOPS_USER as never,
      ),
    ).rejects.toThrow(/awsRegion is required/);

    expect(chunkPlannerMock.planForExecution).not.toHaveBeenCalled();
    expect(prismaMock.queryExecution.create).not.toHaveBeenCalled();
    expect(queueMock.enqueueQueryExecute).not.toHaveBeenCalled();
  });

  it('PRODUCTION missing RDS mapping in CLOUDWATCH mode fails before approval', async () => {
    mockRdsHealthProvider = 'CLOUDWATCH';
    const prodAssessment = assessment('PRODUCTION', 'MEDIUM');
    const { service, prismaMock, queueMock } = makeService({
      assessment: prodAssessment,
      pendingExecution: {
        id: 'execution-1',
        status: 'PENDING_APPROVAL',
        assessmentId: 'assessment-1',
        scheduledAt: null,
        batchSize: null,
        frozenSqlHash: null,
        frozenTargetDbId: 'target-1',
        assessment: prodAssessment,
      },
    });

    await expect(
      service.approveExecution('execution-1', DEVOPS_USER as never),
    ).rejects.toThrow(/awsRegion is required/);

    expect(prismaMock.queryExecution.updateMany).not.toHaveBeenCalled();
    expect(queueMock.enqueueQueryExecute).not.toHaveBeenCalled();
  });
});
