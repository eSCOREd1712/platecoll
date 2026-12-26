import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';

/**
 * Проверка роли admin поверх JWT (JwtAuthGuard должен идти ПЕРЕД ним):
 *   @UseGuards(JwtAuthGuard, AdminGuard)
 * Роль кладёт в req.user JwtStrategy.validate.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ user?: { role?: string } }>();
    if (!request.user || request.user.role !== 'admin') {
      throw new ForbiddenException('Требуется роль admin');
    }
    return true;
  }
}
