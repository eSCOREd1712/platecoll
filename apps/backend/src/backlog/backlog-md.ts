/**
 * Рендер backlog.md — файловой проекции бэклога задач (таблица task_backlog).
 *
 * Формат: заголовок + две секции («Открытые» и «Выполненные»), внутри —
 * нумерованный список с автономером B-<num> (стабильный идентификатор задачи:
 * не меняется при удалении других записей, можно ссылаться в чате/задачах).
 * Файл перегенерируется целиком при каждой мутации бэклога — ручные правки
 * файла не поддерживаются (источник истины — таблица).
 */
export interface BacklogMdItem {
  num: number;
  title: string;
  status: string;
  createdAt: Date | string;
}

/** Дату приводим к YYYY-MM-DD; некорректные даты — без даты, не падаем. */
function fmtDate(value: Date | string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toISOString().slice(0, 10);
}

/** Однострочный текст: переводы строк схлопываем (одна запись = один буллет). */
function flat(text: string): string {
  return text.replace(/\s*\n+\s*/g, ' ').trim();
}

export function renderBacklogMd(items: BacklogMdItem[], now: Date = new Date()): string {
  const sorted = [...items].sort((a, b) => a.num - b.num);
  const open = sorted.filter((i) => i.status !== 'done');
  const done = sorted.filter((i) => i.status === 'done');

  const lines: string[] = [
    '# Бэклог задач — переделки и улучшения',
    '',
    '> Автогенерируется из таблицы `task_backlog` (админка → «Бэклог»).',
    '> Не редактировать вручную: любые правки файла будут перезаписаны при следующей мутации.',
    `> Обновлено: ${fmtDate(now)}`,
    '',
    '## Открытые',
    '',
  ];

  if (open.length === 0) lines.push('_Пусто_');
  else for (const i of open) lines.push(`- **B-${i.num}** — ${flat(i.title)} (создано ${fmtDate(i.createdAt)})`);

  lines.push('', '## Выполненные', '');
  if (done.length === 0) lines.push('_Пусто_');
  else for (const i of done) lines.push(`- **B-${i.num}** — ${flat(i.title)} (создано ${fmtDate(i.createdAt)})`);

  lines.push('');
  return lines.join('\n');
}
