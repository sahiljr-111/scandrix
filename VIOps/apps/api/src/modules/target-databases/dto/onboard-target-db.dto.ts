import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import type { DbEnvironment } from '@scandrix/shared-types';

const ENVIRONMENTS = ['STAGING', 'PRODUCTION', 'OTHER'] as const;
const RDS_RESOURCE_TYPES = ['DB_INSTANCE', 'AURORA_CLUSTER'] as const;

export class CreateDatabaseDto {
  /** Short label identifying this connection, e.g. "RC", "Vehicle". */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @Matches(/^[A-Za-z_][A-Za-z0-9_]*$/, {
    message: 'label must be alphanumeric+underscore, starting with a letter or underscore',
  })
  label!: string;

  @IsEnum(ENVIRONMENTS)
  environment!: DbEnvironment;

  @IsString()
  @MaxLength(512)
  host!: string;

  @IsInt()
  @Min(1)
  @Max(65535)
  port!: number;

  @IsString()
  @MaxLength(255)
  username!: string;

  @IsString()
  @MaxLength(255)
  databaseName!: string;

  /** Plaintext on the request. Encrypted at rest and never returned. */
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  password!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  awsRegion?: string;

  @IsOptional()
  @IsEnum(RDS_RESOURCE_TYPES)
  rdsResourceType?: 'DB_INSTANCE' | 'AURORA_CLUSTER';

  @IsOptional()
  @IsString()
  @MaxLength(255)
  rdsDbInstanceIdentifier?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  rdsDbClusterIdentifier?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  rdsInstanceIdentifierForHealth?: string;
}

export class UpdateDatabaseDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @Matches(/^[A-Za-z_][A-Za-z0-9_]*$/, {
    message: 'label must be alphanumeric+underscore, starting with a letter or underscore',
  })
  label?: string;

  @IsOptional()
  @IsEnum(ENVIRONMENTS)
  environment?: DbEnvironment;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  host?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  username?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  databaseName?: string;

  /** When present, rotates the stored password. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  password?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  awsRegion?: string | null;

  @IsOptional()
  @IsEnum(RDS_RESOURCE_TYPES)
  rdsResourceType?: 'DB_INSTANCE' | 'AURORA_CLUSTER' | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  rdsDbInstanceIdentifier?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  rdsDbClusterIdentifier?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  rdsInstanceIdentifierForHealth?: string | null;
}
