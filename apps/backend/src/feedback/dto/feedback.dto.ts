import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** Максимальная длина тела обращения (DTO + сервисная проверка, архитектура §5.6). */
export const FEEDBACK_BODY_MAX_LENGTH = 4000;

/** POST /api/feedback (задача 08): авторизованные пользователи, тело ≤4000. */
export class CreateFeedbackDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(FEEDBACK_BODY_MAX_LENGTH)
  body: string;
}

/** PATCH /api/feedback/:id — единственное разрешённое значение статуса (CHECK в БД). */
export class UpdateFeedbackStatusDto {
  @IsIn(['done'])
  status: 'done';
}

/** Query-параметры admin-списка (пагинация как в catalog/types). */
export class ListFeedbackQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}