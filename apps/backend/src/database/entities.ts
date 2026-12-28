import { UserEntity } from '../users/entities/user.entity';
import { FileEntity } from '../files/entities/file.entity';
import { EmailActivationEntity } from '../auth/email-activation.entity';
import { CountryEntity } from '../catalog/entities/country.entity';
import { PeriodEntity } from '../catalog/entities/period.entity';
import { TypeCategoryEntity } from '../catalog/entities/type-category.entity';
import { PlateTypeEntity } from '../catalog/entities/plate-type.entity';
import { PlateTypeAttributeDefEntity } from '../catalog/entities/plate-type-attribute-def.entity';
import { CountryGroupEntity } from '../catalog/entities/country-group.entity';
import { CountryGroupMemberEntity } from '../catalog/entities/country-group-member.entity';
import { CollectionInstanceEntity } from '../collections/entities/collection-instance.entity';
import { InstancePhotoEntity } from '../collections/entities/instance-photo.entity';
import { MessageEntity } from '../messages/entities/message.entity';
import { FeedbackMessageEntity } from '../feedback/entities/feedback-message.entity';
import { TranslationEntity } from '../i18n/entities/translation.entity';
import { ImportSourceEntity } from '../import/entities/import-source.entity';
import { ImportJobEntity } from '../import/entities/import-job.entity';
import { AppSettingEntity } from '../settings/entities/app-setting.entity';
import { AuditLogEntity } from '../audit/entities/audit-log.entity';
import { TaskBacklogEntity } from '../backlog/entities/task-backlog.entity';

/**
 * Единый список сущностей — используется в DatabaseModule (Nest),
 * standalone DataSource (TypeORM CLI) и в reset-db.ts.
 * Добавляйте новые сущности сюда, а не в отдельных модулях.
 */
export const ENTITIES = [
  UserEntity,
  FileEntity,
  EmailActivationEntity,
  CountryEntity,
  PeriodEntity,
  TypeCategoryEntity,
  PlateTypeEntity,
  PlateTypeAttributeDefEntity,
  CountryGroupEntity,
  CountryGroupMemberEntity,
  CollectionInstanceEntity,
  InstancePhotoEntity,
  MessageEntity,
  FeedbackMessageEntity,
  TranslationEntity,
  ImportSourceEntity,
  ImportJobEntity,
  AppSettingEntity,
  AuditLogEntity,
  TaskBacklogEntity,
];