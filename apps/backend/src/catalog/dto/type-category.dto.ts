import { IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateTypeCategoryDto {
  @IsString()
  @MaxLength(200)
  nameRu: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  nameEn?: string;

  /** Явный slug; иначе генерируется из nameRu/nameEn (slugify). */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  slug?: string;
}

export class UpdateTypeCategoryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  nameRu?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  nameEn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  slug?: string;
}
