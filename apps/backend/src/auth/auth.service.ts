import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, MoreThan, Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { randomBytes, randomInt } from 'crypto';
import { UsersService } from '../users/users.service';
import { UserEntity } from '../users/entities/user.entity';
import { EmailActivationEntity } from './email-activation.entity';
import { MailerService } from '../mailer/mailer.service';
import { resolveLang } from '../mailer/templates';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { emailVerificationRequired } from '../env';

/** TTL токена активации — 24 часа (задача 07). */
const ACTIVATION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Нейтральные ответы (задача 19, S4 — защита от user enumeration):
 * register при существующих email/login и resend при неизвестном/подтверждённом
 * email дают ТЕ ЖЕ ответы, что и успешный сценарий (создание дубликата/
 * письма нет; причина фиксируется только во внутреннем логе).
 */
const REGISTER_OK_MESSAGE =
  'Регистрация завершена. Подтвердите email — ссылка отправлена на ваш почтовый ящик.';
const RESEND_OK_MESSAGE = 'Письмо с ссылкой активации отправлено';

/**
 * Алфавит временных паролей: без двусмысленных символов (0/O, 1/l/I) —
 * пароль читаем, когда его продиктовали/перепечатали.
 */
const TEMP_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/**
 * Генерация одноразового временного пароля (сброс админом): длина 12,
 * криптостойкий случайный выбор из алфавита. Экспортируется для unit-тестов.
 */
export function generateTempPassword(length = 12): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += TEMP_PASSWORD_ALPHABET[randomInt(TEMP_PASSWORD_ALPHABET.length)];
  }
  return out;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    @InjectRepository(EmailActivationEntity)
    private readonly activationRepo: Repository<EmailActivationEntity>,
    private readonly mailer: MailerService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /**
   * Регистрация (задача 07): user с emailVerified=false + токен активации (24ч)
   * + письмо (шаблон RU/EN по Accept-Language). Логин по умолчанию = email.
   * Задача A2: при EMAIL_VERIFICATION_REQUIRED=false письмо НЕ отправляется —
   * createRegistered создаёт юзера сразу emailVerified=true (механизм писем
   * сохранён для флага true — вернём после снятия временного упрощения).
   * Задача 19 (S4): конфликт email/login → НЕЙТРАЛЬНЫЙ ответ БЕЗ поля user вовсе
   * (данные существующего аккаунта не раскрываются — ни id, ни логин, ни
   * emailVerified); статус и message совпадают с успехом, 23505-гонка внутри
   * обрабатывается usersService.createRegistered (те же 409→нейтральный 201).
   */
  async register(
    dto: RegisterDto,
    acceptLanguage?: string,
  ): Promise<{ message: string; user?: { id: number; login: string; email: string } }> {
    const login = dto.login?.trim() || dto.email;
    // Уникальность email/логина проверяет usersService.createRegistered (Conflict).
    let user: UserEntity;
    try {
      user = await this.usersService.createRegistered({
        login,
        email: dto.email,
        password: dto.password,
      });
    } catch (err) {
      if (err instanceof ConflictException) {
        this.logger.warn(
          `register: email/login уже заняты (${dto.email}) — выдан нейтральный ответ, письмо не отправлено`,
        );
        // Никаких данных существующего аккаунта в ответе (фикс дуальной проверки):
        // Existing user не ищется — ответ неотличим от успеха лишь по status/message.
        return { message: REGISTER_OK_MESSAGE };
      }
      throw err;
    }
    // Задача A2: activation-письмо только при включённой верификации; иначе
    // юзер уже создан verified и вход ему доступен сразу.
    if (emailVerificationRequired()) {
      await this.issueAndSendActivation(user, resolveLang(acceptLanguage));
    }

    // При успехе user оставляем (нужен фронту), но без emailVerified — минимум.
    return {
      message: REGISTER_OK_MESSAGE,
      user: { id: user.id, login: user.login, email: user.email },
    };
  }

  /**
   * Активация по токену (GET /api/auth/activate/:token):
   * одноразовый (usedAt), истечение 24ч → 410; повторное использование → 409;
   * неизвестный токен → 404.
   *
   * Задача 19 (S3 + фикс дуальной проверки): consume токена (условный атомарный
   * UPDATE ... SET usedAt WHERE token=? AND usedAt IS NULL AND expiresAt>now)
   * И emailVerified делаем в ОДНОЙ транзакции (dataSource.transaction + manager):
   * сбой помечания email → usedAt откатывается вместе (токен не «сгорает» зря),
   * сбой коммита → токен остаётся невостребованным. Параллельные двойные вызовы
   * ссылки не активируют аккаунт дважды (метод GET оставлен — ссылка из письма).
   */
  async activate(token: string): Promise<{ message: string }> {
    await this.dataSource.transaction(async (manager) => {
      const res = await manager.update(
        EmailActivationEntity,
        { token, usedAt: IsNull(), expiresAt: MoreThan(new Date()) },
        { usedAt: new Date() },
      );
      if (res.affected !== 1) {
        // affected = 0 — классифицируем причину (read-only внутри той же tx;
        // throw → rollback, писать всё равно нечего).
        const row = await manager.findOne(EmailActivationEntity, { where: { token } });
        if (!row) {
          throw new NotFoundException('Ссылка активации не найдена');
        }
        if (row.usedAt) {
          throw new ConflictException('Ссылка активации уже использована');
        }
        throw new GoneException('Срок действия ссылки активации истёк (24 часа)');
      }

      // userId для emailVerified; та же строка видна внутри транзакции.
      const row = await manager.findOne(EmailActivationEntity, { where: { token } });
      if (row) {
        // Через manager (НЕ usersService.setEmailVerified — тот пишет мимо tx):
        // атомарность «consume + verify» единым коммитом.
        await manager.update(UserEntity, row.userId, { emailVerified: true });
      }
    });
    return { message: 'Email успешно подтверждён' };
  }

  /**
   * Повторная отправка письма активации (throttled на контроллере).
   * Задача 19 (S4): неизвестный email и уже подтверждённый → тот же нейтральный
   * 200-ответ, что и при реальной отправке (письмо не слать); причины — в лог.
   */
  async resendActivation(email: string, acceptLanguage?: string): Promise<{ message: string }> {
    const user = await this.usersService.findByEmail(email);
    if (!user) {
      this.logger.warn(`resend: неизвестный email (${email}) — нейтральный ответ`);
      return { message: RESEND_OK_MESSAGE };
    }
    if (user.emailVerified) {
      this.logger.warn(`resend: email (${email}) уже подтверждён — нейтральный ответ без письма`);
      return { message: RESEND_OK_MESSAGE };
    }
    await this.issueAndSendActivation(user, resolveLang(acceptLanguage));
    return { message: RESEND_OK_MESSAGE };
  }

  /**
   * Новый токен активации + письмо. Один активный токен на пользователя:
   * предыдущие неиспользованные токены отзываются (иначе старые ссылки жили бы параллельно).
   *
   * Публичный метод (задача 12, решение оркестратора): тот же механизм используется
   * при создании юзера админом через POST /api/users (UsersController) — юзер
   * получает ссылку, emailVerified остаётся false до клика.
   */
  async issueAndSendActivation(
    user: Pick<UserEntity, 'id' | 'email'>,
    lang: 'ru' | 'en',
  ): Promise<void> {
    await this.activationRepo.delete({ userId: user.id, usedAt: IsNull() });
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + ACTIVATION_TTL_MS);
    await this.activationRepo.save(
      this.activationRepo.create({ userId: user.id, token, expiresAt }),
    );
    const base = process.env.APP_URL || 'http://localhost:3000';
    await this.mailer.sendActivation(user.email, `${base}/activate/${token}`, lang);
  }

  async validateLogin(
    dto: LoginDto,
  ): Promise<{ access_token: string; mustChangePassword: boolean; role: 'admin' | 'user' }> {
    // Вход по логину или по email (при регистрации логин по умолчанию = email).
    let user = await this.usersService.findByLogin(dto.login);
    if (!user && dto.login.includes('@')) {
      user = await this.usersService.findByEmail(dto.login);
    }
    if (!user || !(await bcrypt.compare(dto.password, user.passwordHash))) {
      throw new UnauthorizedException('Неверный логин или пароль');
    }

    // Неактивированный email → 403 с подсказкой (задача 07).
    // У каркасных пользователей (админ из seed) email = null — вход разрешён.
    if (user.email && !user.emailVerified) {
      throw new ForbiddenException(
        'Подтвердите email: перейдите по ссылке из письма или запросите повторную отправку',
      );
    }

    // tokenVersion в payload — jwt.strategy сверяет его с версией в БД:
    // смена пароля / админ-сброс инкрементируют версию, старые токены отклоняются.
    const payload = { sub: user.id, login: user.login, tokenVersion: user.tokenVersion };
    return {
      access_token: this.jwtService.sign(payload),
      // Флаг принудительной смены (после сброса админом): фронт ведёт юзера
      // на /me/force-password вместо обычной страницы.
      mustChangePassword: user.mustChangePassword,
      // Роль для клиентского гейтинга (ссылка «Админ» в хедере, middleware
      // /admin/**). В JWT роль НЕ кладём — источник истины БД (getProfile).
      role: user.role,
    };
  }

  /**
   * GET /api/auth/me — минимальный профиль текущего юзера (гейтинг админки
   * по роли). Роль — из СВЕЖЕГО чтения БД (не из токена): смена роли админом
   * действует сразу, без перелогина. Юзер удалён между выдачей токена и
   * запросом → 401 (JwtStrategy уже отфильтровал невалидный токен, здесь —
   * защита от гонки «удалили во время сессии»). id из токена может прийти
   * строкой (JWT sub) — парсим, как в changePassword.
   */
  async getProfile(
    userId: number | string,
  ): Promise<{ id: number; login: string; role: 'admin' | 'user'; emailVerified: boolean }> {
    const id = typeof userId === 'string' ? parseInt(userId, 10) : userId;
    const user = await this.usersService.findOne(id);
    if (!user) {
      throw new UnauthorizedException();
    }
    return {
      id: user.id,
      login: user.login,
      role: user.role,
      emailVerified: user.emailVerified,
    };
  }

  async validateJwtPayload(payload: { sub: number; login: string; tokenVersion?: number }) {
    const user = await this.usersService.findByLogin(payload.login);
    if (!user) return null;
    // Расхождение версии токена (пароль сменили / админ сбросил пароль) → отклонить:
    // JwtStrategy превратит null в 401. Токены, выпущенные до введения поля
    // tokenVersion, считаются версией 0 (дефолт колонки) — обратная совместимость.
    if ((payload.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
      return null;
    }
    return user;
  }

  /**
   * Сброс пароля админом (POST /users/:id/reset-password, БЕЗ тела): backend сам
   * генерирует временный пароль и отправляет его на email юзера — админ не
   * видит ни чей пароль, ни временный (требование пользователя 2026-12-27).
   *
   * Порядок: сначала письмо, потом смена пароля. При сбое отправки (SMTP лежит)
   * пароль НЕ тронут — админ повторяет сброс; обратный порядок при сбое оставил
   * бы юзера без доступа и без способа восстановить пароль. После успеха:
   * passwordHash=hash(temp), mustChangePassword=true, tokenVersion++ (все сессии
   * юзера разлогиниваются — старые JWT не проходят jwt.strategy).
   */
  async resetUserPassword(targetUserId: number, acceptLanguage?: string): Promise<void> {
    const user = await this.usersService.findOne(targetUserId);
    if (!user) {
      throw new NotFoundException(`Пользователь #${targetUserId} не найден`);
    }
    if (!user.email) {
      throw new BadRequestException(
        'У пользователя не указан email — временный пароль некуда отправить',
      );
    }
    const tempPassword = generateTempPassword();
    await this.mailer.sendPasswordReset(user.email, tempPassword, resolveLang(acceptLanguage));
    await this.usersService.applyPasswordReset(targetUserId, tempPassword);
  }

  async changePassword(userId: number | string, dto: ChangePasswordDto): Promise<void> {
    const id = typeof userId === 'string' ? parseInt(userId, 10) : userId;
    await this.usersService.changePassword(id, dto.currentPassword, dto.newPassword);
  }
}
