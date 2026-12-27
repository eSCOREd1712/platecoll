import { IsEmail, IsOptional, IsString, MinLength } from 'class-validator';

/**
 * Регистрация по email (задача 07). Пароль — минимум 8 символов
 * (публичная регистрация; каркасные эндпоинты сохраняют своё MinLength(4)).
 */
export class RegisterDto {
  @IsEmail()
  email: string;

  @IsString()
  @MinLength(8, { message: 'Пароль должен содержать минимум 8 символов' })
  password: string;

  /** Никнейм; по умолчанию — email. */
  @IsString()
  @IsOptional()
  login?: string;
}