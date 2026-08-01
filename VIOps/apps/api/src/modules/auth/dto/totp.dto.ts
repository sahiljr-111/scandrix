import { IsString, Matches, MaxLength } from 'class-validator';

/**
 * TOTP code: exactly 6 digits. Trimmed before validation by the global pipe
 * via `transform: true`. We deliberately don't run `IsNumberString` because
 * leading zeros are common and we want to preserve them as-is.
 */
export class TotpCodeDto {
  @IsString()
  @Matches(/^[0-9]{6}$/, { message: 'Code must be a 6-digit number.' })
  @MaxLength(6)
  code!: string;
}
