import { IsEmail } from 'class-validator';

/** Повторная отправка письма активации (задача 07, throttled). */
export class ResendActivationDto {
  @IsEmail()
  email: string;
}