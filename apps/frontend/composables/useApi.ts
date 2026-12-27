/**
 * useApi — SSR-aware обёртка над $fetch для запросов к backend (Nest, /api).
 *
 * - Клиент: baseURL = public.apiBase ('/api') — браузер идёт на свой же origin,
 *   Nitro проксирует /api/** → backend (routeRules).
 * - Сервер (SSR): baseURL = apiBase ('http://localhost:3001/api' / 'http://backend:3001/api')
 *   — прямой server-to-server fetch, мимо CORS.
 * - При SSR пробрасываем cookie из входящего запроса к backend (чтобы
 *   защищённые роуты работали под SSR — middleware/auth и useAsyncData видели юзера).
 *
 * Путь передаётся БЕЗ /api (baseURL уже его содержит): request('/users/count').
 *
 * Перехват 401 (фича «сброс пароля админом»): сессия отозвана (tokenVersion++
 * после смены пароля/админ-сброса) → на клиенте чистим visible-флаг и user-state
 * и уводим на /login (middleware/auth добьёт редирект). Запрос логина исключён:
 * его 401 = неверные креды, страницу не бросаем.
 */

/** Cookie флага «залогинен» — дубль из composables/useAuth.ts (без импорта: иначе цикл useApi↔useAuth). */
const LOGGED_IN_COOKIE = 'auth_logged_in';

export function useApi() {
  const config = useRuntimeConfig();
  const baseURL = import.meta.server ? config.apiBase : config.public.apiBase;

  // При SSR — проксируем cookie входящего запроса на backend.
  const serverHeaders = import.meta.server
    ? useRequestHeaders(['cookie'])
    : ({} as Record<string, string>);

  function request<T = unknown>(url: string, opts: any = {}): Promise<T> {
    return $fetch<T>(url, {
      baseURL,
      ...opts,
      headers: {
        ...serverHeaders,
        ...opts.headers,
      },
    }).catch((e: any) => {
      const status = e?.statusCode ?? e?.response?.status;
      if (status === 401 && import.meta.client && !url.includes('/auth/login')) {
        // Сессия невалидна: чистим флаг и состояние юзера (те же ключи, что в useAuth)
        // и редиректим на /login. На SSR навигацию не делаем — там ответ обрабатывает вызывающий код.
        useCookie<string | null>(LOGGED_IN_COOKIE, { decode: (val) => val }).value = null;
        useState<unknown>('auth:user', () => null).value = null;
        navigateTo('/login');
      }
      throw e;
    });
  }

  return { request };
}