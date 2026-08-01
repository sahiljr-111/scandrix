import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateUserDto {
  @IsEmail()
  @MaxLength(255)
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(255)
  password!: string;

  @IsIn(['NORMAL', 'DEVOPS'])
  role!: 'NORMAL' | 'DEVOPS';

  @IsOptional()
  @IsString()
  @MaxLength(255)
  displayName?: string;
}

export class UpdateUserDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  displayName?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ChangeRoleDto {
  @IsIn(['NORMAL', 'DEVOPS'])
  role!: 'NORMAL' | 'DEVOPS';
}

export class ResetPasswordDto {
  @IsString()
  @MinLength(8)
  @MaxLength(255)
  password!: string;
}

// Matches a repo by either UUID or `owner/name`. The CLI uses the same shape
// so the same code-path serves both surfaces.
export class AssignRepoDto {
  @IsString()
  @Matches(/^[a-z0-9-]{8,}|.+\/.+$/i, {
    message: 'repoRef must be a UUID or "owner/name".',
  })
  @MaxLength(511)
  repoRef!: string;
}
