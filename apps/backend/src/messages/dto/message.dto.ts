import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/** Максимальная длина тела сообщения (DTO + сервисная проверка, архитектура §5.6). */
export const MESSAGE_BODY_MAX_LENGTH = 2000;

/**
 * POST /api/messages (задача 08). Поля `from` НЕТ — отправитель берётся
 * ТОЛЬКО из JWT (req.user.id передаётся сервису отдельно); whitelist-валидация
 * отбрасывает любые лишние поля тела запроса.
 */
export class CreateMessageDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  toUserId: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(MESSAGE_BODY_MAX_LENGTH)
  body: string;

  /** Контекст типа каталога — софт-ссылка без FK (архитектура §3), nullable. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  plateTypeId?: number;

  /** Контекст экземпляра коллекции — софт-ссылка без FK, nullable. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  instanceId?: number;
}

/** Query-параметры списков входящих/исходящих (пагинация как в catalog/types). */
export class ListMessagesQueryDto {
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