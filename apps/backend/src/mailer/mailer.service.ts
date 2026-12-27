import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as nodemailer from 'nodemailer';
import { activationTemplate, passwordResetTemplate, MailLang } from './templates';

/**
 * Отправка писем (задача 07).
 *
 * Два транспорта (MAIL_TRANSPORT):
 *   - `smtp`    — реальная отправка через nodemailer. Креды ТОЛЬКО из env:
 *                 SMTP_HOST (прод: sm48.hosting.reg.ru), SMTP_PORT (default 465),
 *                 SMTP_USER, SMTP_PASS; From — MAIL_FROM (default noreply@platecoll.ru).
 *   - `console` — письмо НЕ отправляется в сеть: пишется JSON-файл в outbox
 *                 (apps/backend/data/outbox/*.json) + строка в data/mail.log + консоль.
 *                 Используется в dev/test/e2e, где SMTP недоступен: e2e читает
 *                 ссылку активации прямо из файла письма.
 *
 * Выбор: MAIL_TRANSPORT=console|smtp явно; если не задан — smtp при наличии
 * SMTP_HOST+SMTP_USER+SMTP_PASS, иначе console. Если запрошен smtp без кредов —
 * fallback на console с предупреждением (письмо не теряется).
 */

export type MailMode = 'smtp' | 'console';

export interface SendResult {
  mode: MailMode;
  /** Путь JSON-файла письма — только в режиме console (для e2e/dev). */
  file?: string;
}

export interface SendOptions {
  to: string;
  subject: string;
  text: string;
  html: string;
}

const DEFAULT_MAIL_FROM = 'noreply@platecoll.ru';

@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  private readonly mode: MailMode;
  private readonly outboxDir: string;
  private transporter: nodemailer.Transporter | null = null;

  constructor() {
    this.mode = this.resolveMode();
    // По умолчанию — apps/backend/data/outbox (из dist и из src __dirname один путь).
    this.outboxDir =
      process.env.MAIL_OUTBOX_DIR || path.resolve(__dirname, '..', '..', 'data', 'outbox');
    if (this.mode === 'smtp') {
      this.transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 465),
        secure: Number(process.env.SMTP_PORT || 465) === 465,
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      });
    }
  }

  /** Режим транспорта: явный MAIL_TRANSPORT или автоопределение по кредам. */
  private resolveMode(): MailMode {
    const explicit = (process.env.MAIL_TRANSPORT || '').toLowerCase();
    const hasCreds = Boolean(
      process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS,
    );
    if (explicit === 'smtp') {
      if (!hasCreds) {
        this.logger.warn(
          'MAIL_TRANSPORT=smtp, но SMTP_HOST/SMTP_USER/SMTP_PASS не заданы — used console transport',
        );
        return 'console';
      }
      return 'smtp';
    }
    if (explicit === 'console') return 'console';
    return hasCreds ? 'smtp' : 'console';
  }

  get currentMode(): MailMode {
    return this.mode;
  }

  /** Письмо активации email (шаблон RU/EN). */
  async sendActivation(to: string, activateUrl: string, lang: MailLang): Promise<SendResult> {
    const tpl = activationTemplate(lang, activateUrl);
    return this.send({ to, subject: tpl.subject, text: tpl.text, html: tpl.html });
  }

  /** Письмо с временным паролем после сброса админом (шаблон RU/EN). */
  async sendPasswordReset(to: string, tempPassword: string, lang: MailLang): Promise<SendResult> {
    const tpl = passwordResetTemplate(lang, tempPassword);
    return this.send({ to, subject: tpl.subject, text: tpl.text, html: tpl.html });
  }

  async send(opts: SendOptions): Promise<SendResult> {
    if (this.mode === 'smtp' && this.transporter) {
      await this.transporter.sendMail({
        from: process.env.MAIL_FROM || DEFAULT_MAIL_FROM,
        to: opts.to,
        subject: opts.subject,
        text: opts.text,
        html: opts.html,
      });
      return { mode: 'smtp' };
    }
    return this.writeToLocalOutbox(opts);
  }

  /** Console-режим: JSON в outbox + строка в mail.log (читается e2e/dev). */
  private writeToLocalOutbox(opts: SendOptions): SendResult {
    fs.mkdirSync(this.outboxDir, { recursive: true });
    const now = new Date();
    const stamp = `${now.getTime()}-${Math.random().toString(16).slice(2, 8)}`;
    const file = path.join(this.outboxDir, `${stamp}.json`);
    const record = { sentAt: now.toISOString(), ...opts };
    fs.writeFileSync(file, JSON.stringify(record, null, 2), 'utf8');

    const logLine = `[${record.sentAt}] ${opts.to} | ${opts.subject}\n`;
    try {
      fs.appendFileSync(path.join(this.outboxDir, '..', 'mail.log'), logLine, 'utf8');
    } catch {
      // mail.log — best-effort; основной артефакт — JSON-файл в outbox.
    }
    this.logger.log(`[console transport] письмо для ${opts.to}: ${file}`);
    return { mode: 'console', file };
  }
}