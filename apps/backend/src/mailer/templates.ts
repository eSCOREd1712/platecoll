/**
 * Шаблоны писем (задача 07). Язык письма выбирается по Accept-Language
 * запроса; умолчанию — русский.
 */

export type MailLang = 'ru' | 'en';

/**
 * Язык из заголовка Accept-Language: первый тег без q-параметров определяет
 * язык ('en...' → en, иначе ru). Пустой заголовок → ru.
 */
export function resolveLang(acceptLanguage?: string): MailLang {
  if (!acceptLanguage) return 'ru';
  const first = acceptLanguage.split(',')[0].split(';')[0].trim().toLowerCase();
  return first.startsWith('en') ? 'en' : 'ru';
}

export interface ActivationMail {
  subject: string;
  text: string;
  html: string;
}

/** Письмо активации email: ссылка действует 24 часа. */
export function activationTemplate(lang: MailLang, activateUrl: string): ActivationMail {
  if (lang === 'en') {
    return {
      subject: 'Confirm your email — PlateColl',
      text: [
        'Hello!',
        '',
        'Confirm your email address to finish registration:',
        activateUrl,
        '',
        'The link is valid for 24 hours.',
        '',
        '— PlateColl',
      ].join('\n'),
      html: `<p>Hello!</p><p>Confirm your email address to finish registration:</p><p><a href="${activateUrl}">${activateUrl}</a></p><p>The link is valid for 24 hours.</p><p>— PlateColl</p>`,
    };
  }
  return {
    subject: 'Подтверждение email — PlateColl',
    text: [
      'Здравствуйте!',
      '',
      'Для завершения регистрации подтвердите адрес электронной почты:',
      activateUrl,
      '',
      'Ссылка действительна 24 часа.',
      '',
      '— PlateColl',
    ].join('\n'),
    html: `<p>Здравствуйте!</p><p>Для завершения регистрации подтвердите адрес электронной почты:</p><p><a href="${activateUrl}">${activateUrl}</a></p><p>Ссылка действительна 24 часа.</p><p>— PlateColl</p>`,
  };
}

/**
 * Письмо с временным паролем после сброса админом (фича «сброс пароля
 * админом + принудительная смена»). Временный пароль — одной строкой
 * «Временный пароль: X» (e2e извлекает его из текста письма в outbox).
 */
export function passwordResetTemplate(lang: MailLang, tempPassword: string): ActivationMail {
  if (lang === 'en') {
    return {
      subject: 'Your password has been reset — PlateColl',
      text: [
        'Hello!',
        '',
        'An administrator has reset your password.',
        `Temporary password: ${tempPassword}`,
        '',
        'Sign in with it and set a new one — you will be asked to do so right after login.',
        '',
        '— PlateColl',
      ].join('\n'),
      html: `<p>Hello!</p><p>An administrator has reset your password.</p><p>Temporary password: <strong>${tempPassword}</strong></p><p>Sign in with it and set a new one — you will be asked to do so right after login.</p><p>— PlateColl</p>`,
    };
  }
  return {
    subject: 'Сброс пароля администратором — PlateColl',
    text: [
      'Здравствуйте!',
      '',
      'Администратор сбросил ваш пароль.',
      `Временный пароль: ${tempPassword}`,
      '',
      'Войдите с ним и задайте новый — система предложит это сразу после входа.',
      '',
      '— PlateColl',
    ].join('\n'),
    html: `<p>Здравствуйте!</p><p>Администратор сбросил ваш пароль.</p><p>Временный пароль: <strong>${tempPassword}</strong></p><p>Войдите с ним и задайте новый — система предложит это сразу после входа.</p><p>— PlateColl</p>`,
  };
}