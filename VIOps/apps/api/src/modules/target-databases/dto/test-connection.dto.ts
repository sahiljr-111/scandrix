import { IsInt, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export class TestConnectionDto {
  @IsString() @MaxLength(512) host!: string;
  @IsInt() @Min(1) @Max(65535) port!: number;
  @IsString() @MaxLength(255) username!: string;
  @IsString() @MaxLength(255) databaseName!: string;
  @IsString() @MinLength(1) @MaxLength(1024) password!: string;
}
