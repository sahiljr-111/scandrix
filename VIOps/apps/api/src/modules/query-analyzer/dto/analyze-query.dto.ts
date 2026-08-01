import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { QUERY_SCHEDULER_POLICY } from '@scandrix/shared-types';

export class AnalyzeQueryDto {
  @IsUUID()
  targetDbId!: string;

  @IsEnum(['NL', 'SQL'])
  mode!: 'NL' | 'SQL';

  @IsString()
  @MinLength(1)
  @MaxLength(8000)
  input!: string;
}

export class ExecuteAssessmentDto {
  /** ISO 8601. If absent or in the past, execute immediately. */
  @IsOptional()
  @IsString()
  scheduledAt?: string;

  /** Required when riskLevel >= MEDIUM. Free-text acknowledgement. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  approvalNote?: string;

  /**
   * Step-up TOTP code. Required server-side when riskLevel is HIGH or
   * CRITICAL and the actor is using the DEVOPS direct-execute path. The
   * value is verified against the actor's current TOTP secret and is NOT
   * stored anywhere.
   */
  @IsOptional()
  @IsString()
  @Matches(/^[0-9]{6}$/, { message: 'stepUpTotpCode must be a 6-digit number.' })
  stepUpTotpCode?: string;

  /** MEDIUM/HIGH chunk size. Defaults to 10,000; range 1,000–50,000. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(QUERY_SCHEDULER_POLICY.minChunkSize)
  @Max(QUERY_SCHEDULER_POLICY.maxChunkSize)
  chunkSize?: number;
}

/**
 * Body for `POST /executions/:id/approve`. The approver can optionally
 * push the run window further out at approval time; HIGH/CRITICAL risk
 * also forces them to re-prove TOTP (`stepUpTotpCode`).
 */
export class ApproveExecutionDto {
  @IsOptional()
  @IsString()
  scheduledAt?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[0-9]{6}$/, { message: 'stepUpTotpCode must be a 6-digit number.' })
  stepUpTotpCode?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(QUERY_SCHEDULER_POLICY.minChunkSize)
  @Max(QUERY_SCHEDULER_POLICY.maxChunkSize)
  chunkSize?: number;
}

export class RejectExecutionDto {
  /** Why the submission was rejected. Surfaced to the submitter. */
  @IsString()
  @MinLength(5)
  @MaxLength(2000)
  reason!: string;
}
