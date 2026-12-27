import { IsString, MinLength, MaxLength, IsEnum, IsEmail } from 'class-validator';

export class CreateUserDto {
  @IsString()
  login: string;

  /** Максимум 72 символа — граница bcrypt (задача 19 §4). */
  @IsString()
  @MinLength(4)
  @MaxLength(72, { message: 'Пароль должен быть не длиннее 72 символов' })
  password: string;

  /**
   * обязателен (фикс task07): юзер без email обходит проверку активации.
   * Каркасные seed/CLI создают админа напрямую через UsersService.create —
   * требование действует только на HTTP POST /users (AdminGuard).
   */
  @IsEmail()
  email: string;

  @IsEnum(['admin', 'user'])
  role?: 'admin' | 'user';
}