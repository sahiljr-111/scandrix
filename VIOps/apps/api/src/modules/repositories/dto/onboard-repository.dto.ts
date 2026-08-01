import { IsEnum, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { GitHubAuthProviderKind } from '@scandrix/shared-types';

export class OnboardRepositoryDto {
  /** GitHub URL or `owner/name`. */
  @IsString()
  @MinLength(3)
  @MaxLength(255)
  url!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  defaultBranch?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsEnum(['PAT', 'GITHUB_APP'])
  authProviderKind?: GitHubAuthProviderKind;

  /** Required when authProviderKind === 'PAT'. Never returned in any response. */
  @IsOptional()
  @IsString()
  @MinLength(20)
  @MaxLength(255)
  patToken?: string;
}
