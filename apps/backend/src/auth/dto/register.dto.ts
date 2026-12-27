import { IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Регистрация по email (задача 07). Пароль — минимум 8 символов
 * (публичная регистрация; каркасные эндпоинты сохраняют своё MinLength(4)).
 * Задача 19: максимум 72 символа — граница bcrypt (длиннее обрезается молча).
 */
export class RegisterDto {
  @IsEmail()
  email: string;

  @IsString()
  @MinLength(8, { message: 'Пароль должен содержать минимум 8 символов' })
  @MaxLength(72, { message: 'Пароль должен быть не длиннее 72 символов' })
  password: string;

  /** Никнейм; по умолчанию — email. */
  @IsString()
  @IsOptional()
  login?: string;
}