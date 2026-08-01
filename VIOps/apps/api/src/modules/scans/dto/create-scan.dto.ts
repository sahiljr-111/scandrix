import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import type { ScanTrigger } from '@scandrix/shared-types';

export class CreateScanDto {
  @IsUUID()
  repositoryId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  branch?: string;

  @IsOptional()
  @IsEnum(['MANUAL', 'WEBHOOK', 'SCHEDULED'])
  trigger?: ScanTrigger;
}
