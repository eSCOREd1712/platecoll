import { Injectable } from '@nestjs/common';

/**
 * Контракт провайдера перевода (архитектура §7.3 / открытый вопрос §10.1:
 * «LibreTranslate self-host vs внешний API» — рекомендация: начать с self-host).
 *
 * Реализации подменяются через токен TRANSLATION_PROVIDER без правок сервиса.
 */
export interface TranslationProvider {
  /** enabled=false → автоперевод пропускается (с логом), очередь не блокируется. */
  readonly enabled: boolean;
  /** Перевести текст; ошибка (сеть/не-2xx/пустой ответ) → throw, вызывающий логирует. */
  translate(text: string, from: string, to: string): Promise<string>;
}

/** Токен внедрения провайдера (LibreTranslateAdapter по умолчанию в i18n.module.ts). */
export const TRANSLATION_PROVIDER = 'TRANSLATION_PROVIDER';

/**
 * Адаптер LibreTranslate (self-host, architecture §7.3). Base URL из env
 * LIBRETRANSLATE_URL (напр. http://localhost:5000); если env не задан —
 * enabled=false: автоперевод отключён, TranslationService пропускает очередь
 * с логом (задача 10 п.2). API: POST /translate (form: q/source/target/format),
 * как в документации LibreTranslate; таймаут 15с (как cbr.service.ts).
 */
@Injectable()
export class LibreTranslateProvider implements TranslationProvider {
  private readonly baseUrl: string;

  constructor() {
    this.baseUrl = (process.env.LIBRETRANSLATE_URL || '').trim().replace(/\/+$/, '');
  }

  get enabled(): boolean {
    return this.baseUrl !== '';
  }

  async translate(text: string, from: string, to: string): Promise<string> {
    if (!this.enabled) {
      throw new Error('LIBRETRANSLATE_URL не задан — провайдер отключён');
    }
    const body = new URLSearchParams({
      q: text,
      source: from,
      target: to,
      format: 'text',
    });
    const response = await fetch(`${this.baseUrl}/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(`LibreTranslate вернул HTTP ${response.status}`);
    }
    const data = (await response.json()) as { translatedText?: string };
    const result = (data.translatedText || '').trim();
    if (!result) {
      throw new Error('LibreTranslate вернул пустой перевод');
    }
    return result;
  }
}

/**
 * Бесплатный публичный эндпоинт Google Translate (28.12, решение пользователя —
 * вместо OpenRouter/LibreTranslate): ключ не нужен, доступен и с прод-сервера
 * (проверено: HTTP 200). enabled всегда — очередь сама не блокируется, при
 * сбоях элементы пропускаются с логом и дозальются при следующем старте.
 */
@Injectable()
export class GoogleTranslateProvider implements TranslationProvider {
  get enabled(): boolean {
    return true;
  }

  async translate(text: string, from: string, to: string): Promise<string> {
    const url =
      `https://translate.googleapis.com/translate_a/single?client=gtx` +
      `&sl=${encodeURIComponent(from)}&tl=${encodeURIComponent(to)}&dt=t&q=${encodeURIComponent(text)}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      throw new Error(`Google Translate вернул HTTP ${response.status}`);
    }
    // Форма ответа: [[["перевод","исходник",...], ...], ...] — склеиваем сегменты.
    const data = (await response.json()) as Array<Array<[string, string] | null>>;
    const result = (data[0] || [])
      .map((part) => part?.[0] ?? '')
      .join('')
      .trim();
    if (!result) {
      throw new Error('Google Translate вернул пустой перевод');
    }
    return result;
  }
}
