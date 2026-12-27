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
  Logger,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { Public } from '../auth/public.decorator';
import { AuthService } from '../auth/auth.service';

@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly authService: AuthService,
  ) {}

  /** Public: get current user count */
  @Public()
  @Get('count')
  count() {
    return this.usersService.count();
  }

  @UseGuards(JwtAuthGuard)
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
   */
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Post()
  async create(@Body() dto: CreateUserDto) {
    const user = await this.usersService.create(dto);
    if (dto.email) {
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

  @UseGuards(JwtAuthGuard)
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateUserDto,
    @Request() req: { user: { id: number; role: string } },
  ) {
    return this.usersService.update(parseInt(id, 10), dto, req.user);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.usersService.remove(parseInt(id, 10));
  }
}
