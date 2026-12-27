import { IsString, MinLength, MaxLength, IsEnum, IsEmail, IsOptional, IsInt } from 'class-validator';

export class UpdateUserDto {
  @IsString()
  @IsOptional()
  login?: string;

  /** Смена email админом (страница пользователей): занятость проверяет сервис → 409;
   * смена = новый неподтверждённый адрес (emailVerified=false + activation-письмо из контроллера). */
  @IsEmail()
  @IsOptional()
  email?: string;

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