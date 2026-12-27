import { IsString, MinLength, IsEnum, IsOptional, IsInt } from 'class-validator';

export class UpdateUserDto {
  @IsString()
  @IsOptional()
  login?: string;

  @IsString()
  @MinLength(4)
  @IsOptional()
  password?: string;

  @IsEnum(['admin', 'user'])
  @IsOptional()
  role?: 'admin' | 'user';

  /** Profile-поля: доступны владельцу (фикс task07); role/password — только admin. */
  @IsString()
  @IsOptional()
  about?: string;

  @IsInt()
  @IsOptional()
  avatarFileId?: number;
}