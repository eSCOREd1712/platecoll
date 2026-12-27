import { IsString, MinLength, MaxLength } from 'class-validator';

export class ChangePasswordDto {
  @IsString()
  currentPassword: string;

  /** Максимум 72 символа — граница bcrypt (задача 19 §4): длиннее обрезается молча. */
  @IsString()
  @MinLength(4, { message: 'Новый пароль должен содержать минимум 4 символа' })
  @MaxLength(72, { message: 'Пароль должен быть не длиннее 72 символов' })
  newPassword: string;
}
