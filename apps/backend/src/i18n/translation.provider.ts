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
 * Провайдер OpenRouter (28.12, решение пользователя — LibreTranslate не поднят).
 * Ключ: OPENROUTER_API_KEY; модель: TRANSLATION_MODEL (по умолчанию дешёвая
 * flash-модель). Короткие тексты (названия/описания/about) — стоимость копеечная.
 * OpenRouter доступен с прод-сервера напрямую (проверено 28.12: HTTP 200 без VPN).
 */
@Injectable()
export class OpenRouterProvider implements TranslationProvider {
  private readonly apiKey = (process.env.OPENROUTER_API_KEY || '').trim();
  private readonly model = (process.env.TRANSLATION_MODEL || 'google/gemini-2.0-flash-001').trim();

  get enabled(): boolean {
    return this.apiKey !== '';
  }

  async translate(text: string, from: string, to: string): Promise<string> {
    if (!this.enabled) {
      throw new Error('OPENROUTER_API_KEY не задан — провайдер отключён');
    }
    const langName = (code: string) => (code === 'ru' ? 'Russian' : code === 'en' ? 'English' : code);
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: this.model,
        messages: [
          {
            role: 'system',
            content: `You are a translator. Translate the user's text from ${langName(from)} to ${langName(to)}. Reply with the translation ONLY — no explanations, no quotes. Keep proper nouns and abbreviations as-is.`,
          },
          { role: 'user', content: text },
        ],
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(`OpenRouter вернул HTTP ${response.status}`);
    }
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const result = (data.choices?.[0]?.message?.content || '').trim();
    if (!result) {
      throw new Error('OpenRouter вернул пустой перевод');
    }
    return result;
  }
}