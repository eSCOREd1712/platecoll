import {
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { UsersService } from '../users/users.service';
import { UserEntity } from '../users/entities/user.entity';
import { EmailActivationEntity } from './email-activation.entity';
import { MailerService } from '../mailer/mailer.service';
import { resolveLang } from '../mailer/templates';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ChangePasswordDto } from './dto/change-password.dto';

/** TTL токена активации — 24 часа (задача 07). */
const ACTIVATION_TTL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    @InjectRepository(EmailActivationEntity)
    private readonly activationRepo: Repository<EmailActivationEntity>,
    private readonly mailer: MailerService,
  ) {}

  /**
   * Регистрация (задача 07): user с emailVerified=false + токен активации (24ч)
   * + письмо (шаблон RU/EN по Accept-Language). Логин по умолчанию = email.
   */
  async register(
    dto: RegisterDto,
    acceptLanguage?: string,
  ): Promise<{ message: string; user: { id: number; login: string; email: string; emailVerified: boolean } }> {
    const login = dto.login?.trim() || dto.email;
    // Уникальность email/логина проверяет usersService.createRegistered (409).
    const user = await this.usersService.createRegistered({
      login,
      email: dto.email,
      password: dto.password,
    });
    await this.issueAndSendActivation(user, resolveLang(acceptLanguage));

    return {
      message: 'Регистрация завершена. Подтвердите email — ссылка отправлена на ваш почтовый ящик.',
      user: {
        id: user.id,
        login: user.login,
        email: user.email,
        emailVerified: user.emailVerified,
      },
    };
  }

  /**
   * Активация по токену (GET /api/auth/activate/:token):
   * одноразовый (usedAt), истечение 24ч → 410; повторное использование → 409;
   * неизвестный токен → 404.
   */
  async activate(token: string): Promise<{ message: string }> {
    const row = await this.activationRepo.findOne({ where: { token } });
    if (!row) {
      throw new NotFoundException('Ссылка активации не найдена');
    }
    if (row.usedAt) {
      throw new ConflictException('Ссылка активации уже использована');
    }
    if (new Date(row.expiresAt).getTime() <= Date.now()) {
      throw new GoneException('Срок действия ссылки активации истёк (24 часа)');
    }

    row.usedAt = new Date();
    await this.activationRepo.save(row);
    await this.usersService.setEmailVerified(row.userId);
    return { message: 'Email успешно подтверждён' };
  }

  /** Повторная отправка письма активации (throttled на контроллере). */
  async resendActivation(email: string, acceptLanguage?: string): Promise<{ message: string }> {
    const user = await this.usersService.findByEmail(email);
    if (!user) {
      throw new NotFoundException('Пользователь с таким email не найден');
    }
    if (user.emailVerified) {
      throw new ConflictException('Email уже подтверждён');
    }
    await this.issueAndSendActivation(user, resolveLang(acceptLanguage));
    return { message: 'Письмо с ссылкой активации отправлено' };
  }

  /**
   * Новый токен активации + письмо. Один активный токен на пользователя:
   * предыдущие неиспользованные токены отзываются (иначе старые ссылки жили бы параллельно).
   */
  private async issueAndSendActivation(user: UserEntity, lang: 'ru' | 'en'): Promise<void> {
    await this.activationRepo.delete({ userId: user.id, usedAt: IsNull() });
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + ACTIVATION_TTL_MS);
    await this.activationRepo.save(
      this.activationRepo.create({ userId: user.id, token, expiresAt }),
    );
    const base = process.env.APP_URL || 'http://localhost:3000';
    await this.mailer.sendActivation(user.email, `${base}/activate/${token}`, lang);
  }

  async validateLogin(dto: LoginDto): Promise<{ access_token: string }> {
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

    const payload = { sub: user.id, login: user.login };
    return {
      access_token: this.jwtService.sign(payload),
    };
  }

  async validateJwtPayload(payload: { sub: number; login: string }) {
    return this.usersService.findByLogin(payload.login);
  }

  async changePassword(userId: number | string, dto: ChangePasswordDto): Promise<void> {
    const id = typeof userId === 'string' ? parseInt(userId, 10) : userId;
    await this.usersService.changePassword(id, dto.currentPassword, dto.newPassword);
  }
}
