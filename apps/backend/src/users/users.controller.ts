import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseGuards,
  Request,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { Public } from '../auth/public.decorator';
import { AuthService } from '../auth/auth.service';
import { AuditService } from '../audit/audit.service';
import { emailVerificationRequired } from '../env';

@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly authService: AuthService,
    private readonly audit: AuditService,
  ) {}

  /** Public: get current user count */
  @Public()
  @Get('count')
  count() {
    return this.usersService.count();
  }

  // Аудит 28.12: findAll — админ-список (email/role/tokenVersion всех юзеров);
  // AdminGuard был забыт — любой залогиненный получал email всех аккаунтов.
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get()
  findAll() {
    return this.usersService.findAll();
  }

  /**
   * Публичный профиль (задача 07): ник, аватар, about — БЕЗ email.
   * Полный объект (с email) не отдаётся никому; админ-список — GET /users.
   */
  @Public()
  @Get(':id')
  async profile(@Param('id') id: string) {
    const profile = await this.usersService.findPublicProfile(parseInt(id, 10));
    if (!profile) {
      throw new NotFoundException(`Пользователь #${id} не найден`);
    }
    return profile;
  }

  /**
   * Фикс task07: создание юзеров и удаление — только admin (AdminGuard).
   * PATCH :id — admin ЛИБО владелец; права внутри UsersService.update.
   *
   * Задача 12 (решение оркестратора): юзер, созданный админом с email, получает
   * письмо активации тем же механизмом, что и register (issueAndSendActivation);
   * emailVerified остаётся false до клика по ссылке — иначе такой юзер не мог
   * войти вовсе (заметка чеkера задачи 09 → задача 12).
   * Задача A2: при EMAIL_VERIFICATION_REQUIRED=false юзер создаётся сразу
   * emailVerified=true (UsersService.create) и письмо НЕ отправляется.
   * Мутация пишется в audit_log (фикс дуальной проверки 12): упавший аудит
   * создание не откатывает (как в catalog-admin).
   */
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Post()
  async create(@Body() dto: CreateUserDto, @Request() req: { user: { id: number } }) {
    const user = await this.usersService.create(dto);
    await this.audit.log(req.user.id, 'create_user', 'user', user.id, {
      login: dto.login,
      role: user.role,
    });
    // Задача A2: при отключённой верификации письма нет — юзер уже verified.
    if (dto.email && emailVerificationRequired()) {
      try {
        await this.authService.issueAndSendActivation(user, 'ru');
      } catch (e) {
        // Юзер создан — сбой почты не откатывает создание (как feedback→письмо
        // админу): флаг активации можно перевыпустить POST /auth/resend-activation.
        Logger.warn(
          `Не отправлено письмо активации юзеру #${user.id} (${dto.email}): ${e instanceof Error ? e.message : e}`,
        );
      }
    }
    return user;
  }

  /**
   * PATCH: admin — любые поля; владелец — profile-поля (права в UsersService).
   * Смена email админом (страница пользователей): новый адрес считается
   * неподтверждённым — отправляется activation-письмо тем же механизмом,
   * что и при POST /users (сбой почты мутацию не откатывает).
   */
  @UseGuards(JwtAuthGuard)
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateUserDto,
    @Request() req: { user: { id: number; role: string } },
  ) {
    const userId = parseInt(id, 10);
    // До обновления фиксируем старый email (только когда admin меняет email):
    // письмо шлём лишь при фактической смене адреса.
    const before =
      req.user.role === 'admin' && dto.email
        ? await this.usersService.findOne(userId)
        : null;
    const updated = await this.usersService.update(userId, dto, req.user);
    await this.audit.log(req.user.id, 'update_user', 'user', userId, {
      fields: Object.keys(dto),
      byAdmin: req.user.role === 'admin',
    });
    // Задача A2: смена email при отключённой верификации — без письма
    // (адрес остаётся подтверждённым, см. UsersService.changeEmail).
    if (
      emailVerificationRequired() &&
      before &&
      updated &&
      dto.email !== undefined &&
      dto.email !== before.email
    ) {
      try {
        await this.authService.issueAndSendActivation(updated, 'ru');
      } catch (e) {
        Logger.warn(
          `Не отправлено письмо активации юзеру #${userId} (${dto.email}): ${e instanceof Error ? e.message : e}`,
        );
      }
    }
    return updated;
  }

  /**
   * Сброс пароля админом (фича «сброс пароля админом + принудительная смена»):
   * БЕЗ тела — backend сам генерирует временный пароль и отправляет его на email
   * юзера (письмо шлётся ПЕРЕД сменой хеша: при сбое почты пароль не тронут),
   * ставит mustChangePassword=true и tokenVersion++ (юзер разлогинен во всех
   * сессиях, при входе попадёт на принудительную смену). Админ ни чей пароль
   * не видит и не вводит. Аудит: update_user_password_reset.
   */
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Post(':id/reset-password')
  async resetPassword(
    @Param('id') id: string,
    @Request() req: { user: { id: number }; headers: Record<string, string | undefined> },
  ) {
    const userId = parseInt(id, 10);
    await this.authService.resetUserPassword(userId, req.headers?.['accept-language']);
    await this.audit.log(req.user.id, 'update_user_password_reset', 'user', userId);
    return { message: 'Пароль сброшен: временный пароль отправлен на email пользователя' };
  }

  /**
   * Удаление юзера админом. Самоудаление запрещено (400): иначе админ может
   * лишиться собственного доступа к админке. Отказ — до удаления и до audit-записи.
   */
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Delete(':id')
  async remove(
    @Param('id') id: string,
    @Request() req: { user: { id: number } },
  ) {
    const userId = parseInt(id, 10);
    if (userId === req.user.id) {
      throw new BadRequestException('Нельзя удалить собственную учётную запись');
    }
    await this.usersService.remove(userId);
    await this.audit.log(req.user.id, 'delete_user', 'user', userId);
  }
}
