import { IsString, MinLength, MaxLength, IsEnum, IsOptional, IsInt } from 'class-validator';

export class UpdateUserDto {
  @IsString()
  @IsOptional()
  login?: string;

  /** Максимум 72 символа — граница bcrypt (задача 19 §4); пароль админа хешируется. */
  @IsString()
  @MinLength(4)
  @MaxLength(72, { message: 'Пароль должен быть не длиннее 72 символов' })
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