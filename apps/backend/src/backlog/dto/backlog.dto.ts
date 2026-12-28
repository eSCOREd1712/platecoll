import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** Максимальная длина записи бэклога (DTO + сервисный backstop). */
export const BACKLOG_TITLE_MAX_LENGTH = 2000;

/** POST /api/admin/backlog {title}: непустая строка ≤2000 символов. */
export class CreateBacklogItemDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(BACKLOG_TITLE_MAX_LENGTH)
  title: string;
}

/** PATCH /api/admin/backlog/:id — переключение статуса (CHECK в БД). */
export class UpdateBacklogStatusDto {
  @IsIn(['done', 'open'])
  status: 'done' | 'open';
}