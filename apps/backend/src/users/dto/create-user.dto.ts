import { IsString, MinLength, IsEnum, IsEmail } from 'class-validator';

export class CreateUserDto {
  @IsString()
  login: string;

  @IsString()
  @MinLength(4)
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