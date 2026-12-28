import { useAuth } from '~/composables/useAuth';

/**
 * middleware/admin — гейтинг /admin/** по роли (фикс: юзер не должен видеть
 * админ-панель). Как auth.ts (проверка логина), но дополнительно роль:
 * /api/auth/me (роль из БД на backend, не из токена). Результат кэшируется
 * в useState-состоянии useAuth (auth:user) на сессию навигации — повторных
 * запросов /auth/me при переходах между /admin/** нет.
 * Не admin → редирект на / (главная). Работает и на сервере (SSR), и на клиенте.
 */
export default defineNuxtRouteMiddleware(async () => {
  const { loggedInFlag, token, user, fetchUser } = useAuth();

  // Быстрая проверка: нет флага (клиент) и нет токена (сервер) → редирект.
  const hasSignal = import.meta.server
    ? !!token.value
    : loggedInFlag.value === '1';

  if (!hasSignal && !user.value) {
    return navigateTo('/login');
  }

  // Если user ещё не загружен — валидируем через backend (кэш в useState).
  if (!user.value) {
    await fetchUser();
    if (!user.value) {
      return navigateTo('/login');
    }
  }

  // Роль не admin — панель не показываем (юзер уходит на главную).
  if (user.value.role !== 'admin') {
    return navigateTo('/');
  }
});