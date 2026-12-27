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
} from '@nestjs/common';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { Public } from '../auth/public.decorator';

@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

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
   */
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Post()
  create(@Body() dto: CreateUserDto) {
    return this.usersService.create(dto);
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
