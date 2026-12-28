import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { UserEntity } from './entities/user.entity';
import { UpdateUserDto } from './dto/update-user.dto';
import { emailVerificationRequired } from '../env';
import { TranslationService } from '../i18n/translation.service';

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(UserEntity)
    private readonly usersRepo: Repository<UserEntity>,
    private readonly translations: TranslationService,
  ) {}

  async findAll(): Promise<Omit<UserEntity, 'passwordHash'>[]> {
    const users = await this.usersRepo.find({ order: { id: 'ASC' } });
    return users.map(({ passwordHash: _, ...user }) => user);
  }

  async findOne(id: number): Promise<Omit<UserEntity, 'passwordHash'> | null> {
    const user = await this.usersRepo.findOne({ where: { id } });
    if (!user) return null;
    const { passwordHash: _, ...result } = user;
    return result;
  }

  async findByLogin(login: string): Promise<UserEntity | null> {
    return this.usersRepo.findOne({ where: { login } });
  }

  /** Поиск по e-mail (регистрация/вход/resend — задача 07). */
  async findByEmail(email: string): Promise<UserEntity | null> {
    return this.usersRepo.findOne({ where: { email } });
  }

  /**
   * Регистрация с email (задача 07): user создаётся с emailVerified=false;
   * при EMAIL_VERIFICATION_REQUIRED=false (задача A2) — сразу emailVerified=true
   * (auth.register в этом случае не шлёт activation-письмо).
   * Уникальность логина и email проверяется до записи (как в create()).
   * Возвращает полную сущность (нужна auth для токена активации).
   */
  async createRegistered(input: {
    login: string;
    email: string;
    password: string;
  }): Promise<UserEntity> {
    const byLogin = await this.usersRepo.findOne({ where: { login: input.login } });
    if (byLogin) {
      throw new ConflictException(`Пользователь "${input.login}" уже существует`);
    }
    const byEmail = await this.usersRepo.findOne({ where: { email: input.email } });
    if (byEmail) {
      throw new ConflictException('Пользователь с таким email уже зарегистрирован');
    }

    const passwordHash = await bcrypt.hash(input.password, 10);
    const user = this.usersRepo.create({
      login: input.login,
      email: input.email,
      passwordHash,
      role: 'user',
      emailVerified: !emailVerificationRequired(),
    });
    try {
      return await this.usersRepo.save(user);
    } catch (err: any) {
      // Задача 19 (S2): гонка двух параллельных регистраций — pre-check выше
      // пропустил обоих, UNIQUE-констрейнт БД отклонил второго (pg 23505 /
      // sqlite SQLITE_CONSTRAINT «UNIQUE constraint failed») → тот же 409,
      //что и при предпроверке (раньше сюда приходил 500).
      if (err?.code === '23505' || /UNIQUE constraint/i.test(String(err?.message ?? ''))) {
        throw new ConflictException('Пользователь с таким email уже зарегистрирован');
      }
      throw err;
    }
  }

  /** Отметить email подтверждённым (после успешной активации). */
  async setEmailVerified(userId: number): Promise<void> {
    await this.usersRepo.update(userId, { emailVerified: true });
  }

  /**
   * Публичный профиль (задача 07, GET /api/users/:id): БЕЗ email и пароля.
   * Фикс task07: при регистрации login по умолчанию = email — при login===email
   * поле не возвращаем (иначе email утекает через ник).
   * null, если пользователь не найден.
   */
  async findPublicProfile(
    id: number,
  ): Promise<{
    id: number;
    login?: string;
    avatarFileId: number | null;
    about: string | null;
    createdAt: Date;
  } | null> {
    const user = await this.usersRepo.findOne({ where: { id } });
    if (!user) return null;
    const hideLogin = user.login === user.email;
    return {
      id: user.id,
      ...(hideLogin ? {} : { login: user.login }),
      avatarFileId: user.avatarFileId,
      about: user.about,
      createdAt: user.createdAt,
    };
  }

  /**
   * Создание пользователя (каркас админки). Email обязателен в CreateUserDto
   * для POST /users (фикс task07: юзер без email обходит проверку активации);
   * сервисный уровень email опционален — каркасный seed/CLI его не передают.
   */
  async create(input: {
    login: string;
    password: string;
    role?: 'admin' | 'user';
    email?: string;
  }): Promise<Omit<UserEntity, 'passwordHash'>> {
    const exists = await this.usersRepo.findOne({ where: { login: input.login } });
    if (exists) {
      throw new ConflictException(`Пользователь "${input.login}" уже существует`);
    }
    if (input.email) {
      const byEmail = await this.usersRepo.findOne({ where: { email: input.email } });
      if (byEmail) {
        throw new ConflictException('Пользователь с таким email уже зарегистрирован');
      }
    }

    const passwordHash = await bcrypt.hash(input.password, 10);
    const user = this.usersRepo.create({
      login: input.login,
      passwordHash,
      role: input.role ?? 'user',
      email: input.email ?? null,
      // Задача A2: админ-создание с email при отключённой верификации → сразу verified
      // (контроллер в этом случае не шлёт activation-письмо). Без email — false, как раньше.
      emailVerified: Boolean(input.email) && !emailVerificationRequired(),
    });
    await this.usersRepo.save(user);

    const { passwordHash: _, ...result } = user;
    return result;
  }

  /**
   * Обновление пользователя (фикс task07): полный доступ — только admin;
   * владелец (caller.id === id) — ТОЛЬКО profile-поля (about/avatarFileId),
   * role/password/login в теле для владельца игнорируются (эскалация привилегий).
   * Ни admin, ни владелец → 403.
   */
  async update(
    id: number,
    dto: UpdateUserDto,
    caller: { id: number; role: string },
  ): Promise<Omit<UserEntity, 'passwordHash'> | null> {
    const user = await this.usersRepo.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException(`Пользователь #${id} не найден`);
    }

    if (caller.role === 'admin') {
      if (dto.role && dto.role !== user.role) {
        user.role = dto.role;
      }
      if (dto.login) {
        const alreadyExists = await this.usersRepo.findOne({ where: { login: dto.login } });
        if (alreadyExists && alreadyExists.id !== id) {
          throw new ConflictException(`Пользователь "${dto.login}" уже существует`);
        }
        user.login = dto.login;
      }
      // Смена email админом: тот же адрес — no-op (verified не трогаем); новый —
      // проверка занятости (409) + сброс подтверждения: адрес ещё не подтверждён,
      // письмо активации отправляет контроллер (как при POST /users).
      if (dto.email && dto.email !== user.email) {
        await this.changeEmail(user, dto.email);
      }
      if (dto.password) {
        user.passwordHash = await bcrypt.hash(dto.password, 10);
      }
    } else {
      if (caller.id !== id) {
        throw new ForbiddenException('Редактировать можно только свой профиль');
      }
      if (dto.about !== undefined) {
        user.about = dto.about;
        // «О себе» в очередь автоперевода ru→en (28.12: EN-интерфейс показывал
        // RU-текст). Ошибки очереди не валят сохранение профиля.
        this.translations.scheduleTranslate('user', id, 'about', dto.about);
      }
      if (dto.avatarFileId !== undefined) user.avatarFileId = dto.avatarFileId;
    }

    await this.usersRepo.save(user);
    const { passwordHash: _, ...result } = user;
    return result;
  }

  /**
   * Занятый email → 409; при включённой верификации новый адрес считается
   * неподтверждённым (ссылка из письма активации). При EMAIL_VERIFICATION_REQUIRED=false
   * (задача A2) адрес остаётся подтверждённым — иначе юзер заблокировал бы вход
   * до клика по ссылке, которой не было (письмо контроллер не шлёт).
   */
  private async changeEmail(user: UserEntity, email: string): Promise<void> {
    const busy = await this.usersRepo.findOne({ where: { email } });
    if (busy && busy.id !== user.id) {
      throw new ConflictException('Пользователь с таким email уже зарегистрирован');
    }
    user.email = email;
    user.emailVerified = !emailVerificationRequired();
  }

  async remove(id: number): Promise<void> {
    const result = await this.usersRepo.delete(id);
    if (result.affected === 0) {
      throw new NotFoundException(`Пользователь #${id} не найден`);
    }
  }

  async count(): Promise<{ total: number; adminCount: number }> {
    const total = await this.usersRepo.count();
    const adminCount = await this.usersRepo.count({ where: { role: 'admin' } });
    return { total, adminCount };
  }

  /** Find user by login for JWT validation */
  async validateByLogin(login: string): Promise<UserEntity | null> {
    return this.usersRepo.findOne({ where: { login } });
  }

  /**
   * Смена пароля владельцем (PATCH /auth/password). При принудительной смене
   * (mustChangePassword после админ-сброса) дополнительно сбрасывает флаг и
   * инкрементит tokenVersion — инвалидируются ВСЕ токены, включая текущий:
   * юзер логинится заново уже новым паролем (осознанное решение оркестратора).
   */
  async changePassword(id: number, currentPassword: string, newPassword: string): Promise<void> {
    const user = await this.usersRepo.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException(`Пользователь #${id} не найден`);
    }
    const isValid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isValid) {
      throw new UnauthorizedException('Неверный текущий пароль');
    }
    const patch: Partial<UserEntity> = { passwordHash: await bcrypt.hash(newPassword, 10) };
    if (user.mustChangePassword) {
      patch.mustChangePassword = false;
      patch.tokenVersion = (user.tokenVersion ?? 0) + 1;
    }
    await this.usersRepo.update(id, patch);
  }

  /**
   * Применение сброса пароля админом (фича «сброс пароля админом»): хэш от
   * сгенерированного временного пароля + mustChangePassword=true + tokenVersion++
   * (все сессии юзера разлогиниваются — старый JWT больше не проходит jwt.strategy).
   * Вызывается AuthService.resetUserPassword ПОСЛЕ успешной отправки письма.
   */
  async applyPasswordReset(id: number, tempPassword: string): Promise<void> {
    const user = await this.usersRepo.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException(`Пользователь #${id} не найден`);
    }
    user.passwordHash = await bcrypt.hash(tempPassword, 10);
    user.mustChangePassword = true;
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    await this.usersRepo.save(user);
  }
}
