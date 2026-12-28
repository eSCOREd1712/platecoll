import {
  Controller,
  Post,
  Body,
  UseGuards,
  Get,
  Param,
  Request,
  Patch,
  Res,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ResendActivationDto } from './dto/resend-activation.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { JwtAuthGuard } from './jwt-auth.guard';
import { ThrottleGuard, ThrottleIpOnly } from './throttle';
import { Public } from './public.decorator';

/**
 * Cookie-auth.
 *
 * Два cookie на /api/auth/login:
 *   - `auth_token`      — httpOnly, сам JWT (защищён от кражи через XSS/JS).
 *     Читается JwtAuthGuard (cookie-extractor) и отправляется браузером
 *     автоматически на все /api-запросы (same-origin). На сервере (SSR)
 *     Nuxt читает его через useCookie (из заголовков запроса).
 *   - `auth_logged_in`  — НЕ httpOnly, значение "1" (только флаг присутствия,
 *     без секрета). Нужен клиенту, чтобы UI знал «я залогинен?» без сетевого
 *     запроса (httpOnly auth_token клиент прочитать не может). JWT в нём НЕТ.
 *
 * Bearer-auth обратно совместим — старые клиенты/e2e работают через заголовок.
 */
const AUTH_COOKIE_NAME = 'auth_token';
const LOGGED_IN_FLAG_NAME = 'auth_logged_in';
const COOKIE_MAX_AGE_SECONDS = 24 * 60 * 60; // 24h — синхрон с JWT expiresIn

function isSecureCookie(): boolean {
  const explicit = process.env.COOKIE_SECURE;
  if (explicit !== undefined) return explicit === 'true';
  // Аудит 28.12: дефолт по окружению, а не безусловно false — забытая переменная
  // в проде больше не даёт httpOnly-JWT без Secure.
  return process.env.NODE_ENV === 'production';
}

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  /**
   * Регистрация по email (задача 07): создаёт user с emailVerified=false,
   * токен активации на 24ч и письмо (RU/EN по Accept-Language).
   */
  @Public()
  @UseGuards(ThrottleGuard)
  @Post('register')
  async register(@Body() registerDto: RegisterDto, @Request() req) {
    return this.authService.register(registerDto, req.headers['accept-language']);
  }

  /** Активация email по токену из письма (одноразовый; повтор → 409, просрочен → 410). */
  @Public()
  @Get('activate/:token')
  async activate(@Param('token') token: string) {
    return this.authService.activate(token);
  }

  /** Повторная отправка письма активации (5/мин, см. ThrottleGuard). */
  @Public()
  @UseGuards(ThrottleGuard)
  @Post('resend-activation')
  @HttpCode(HttpStatus.OK)
  async resendActivation(
    @Body() resendDto: ResendActivationDto,
    @Request() req,
  ) {
    return this.authService.resendActivation(resendDto.email, req.headers['accept-language']);
  }

  /**
   * Логин. Возвращает { access_token, mustChangePassword, role } (обратно-
   * совместимо: поля добавлены сверх прежнего access_token) И ставит httpOnly
   * cookie auth_token + visible-флаг auth_logged_in. mustChangePassword=true —
   * после сброса админом: фронт ведёт юзера на принудительную смену пароля.
   * role — для клиентского гейтинга «Админ»-ссылки (источник истины — БД,
   * GET /auth/me).
   */
  @Public()
  @UseGuards(ThrottleGuard)
  @ThrottleIpOnly() // задача 19: отдельный бакет login 5/мин/IP (анти-spray)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() loginDto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { access_token, mustChangePassword, role } =
      await this.authService.validateLogin(loginDto);
    res.cookie(AUTH_COOKIE_NAME, access_token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isSecureCookie(),
      maxAge: COOKIE_MAX_AGE_SECONDS * 1000,
      path: '/',
    });
    // Visible-флаг (без секрета) — чтобы клиентский UI знал о залогиненности.
    res.cookie(LOGGED_IN_FLAG_NAME, '1', {
      httpOnly: false,
      sameSite: 'lax',
      secure: isSecureCookie(),
      maxAge: COOKIE_MAX_AGE_SECONDS * 1000,
      path: '/',
    });
    return { access_token, mustChangePassword, role };
  }

  /**
   * Текущий пользователь (JWT из cookie или Bearer): минимальный профиль
   * { id, login, role, emailVerified }. Роль — из свежего чтения БД (не из
   * токена): гейтинг админ-панели по роли на фронте.
   */
  @UseGuards(JwtAuthGuard)
  @Get('me')
  async getMe(@Request() req) {
    return this.authService.getProfile(req.user.id);
  }

  /** Смена пароля. */
  @UseGuards(JwtAuthGuard)
  @Patch('password')
  async changePassword(
    @Request() req,
    @Body() changePasswordDto: ChangePasswordDto,
  ) {
    await this.authService.changePassword(req.user.id, changePasswordDto);
    return { message: 'Пароль успешно изменён' };
  }

  /**
   * Логаут — чистит оба cookie. Bearer-токен остаётся валидным на сервере
   * (stateless JWT), но браузер его больше не отправляет.
   */
  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(AUTH_COOKIE_NAME, { path: '/' });
    res.clearCookie(LOGGED_IN_FLAG_NAME, { path: '/' });
    return { message: 'Вы вышли из системы' };
  }
}