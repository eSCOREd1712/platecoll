import { describe, expect, it } from 'vitest';
import { renderBacklogMd } from '../../src/backlog/backlog-md';

/**
 * Рендер backlog.md: сортировка по num, разбивка на «Открытые»/«Выполненные»,
 * автономер B-<num>, однострочность записей (переводы строк схлопываются),
 * устойчивость к некорректным датам.
 */
describe('renderBacklogMd', () => {
  const items = [
    { num: 3, title: 'третья', status: 'done', createdAt: '2026-12-27T10:00:00Z' },
    { num: 1, title: 'первая\nс переносом', status: 'open', createdAt: '2026-12-26T10:00:00Z' },
    { num: 2, title: 'вторая', status: 'open', createdAt: 'не-дата' },
  ];

  it('сортирует по num, разделяет секции, нумерует B-<num>', () => {
    const md = renderBacklogMd(items, new Date('2026-12-28T12:00:00Z'));
    expect(md).toContain('# Бэклог задач — переделки и улучшения');
    expect(md.indexOf('B-1')).toBeLessThan(md.indexOf('B-2'));
    expect(md.indexOf('B-2')).toBeLessThan(md.indexOf('## Выполненные'));
    expect(md).toContain('- **B-1** — первая с переносом (создано 2026-12-26)');
    expect(md).toContain('- **B-2** — вторая (создано —)');
    expect(md).toContain('- **B-3** — третья (создано 2026-12-27)');
  });

  it('выполненные уходят в свою секцию, пустая секция — плейсхолдер', () => {
    const md = renderBacklogMd([{ num: 1, title: 'сделано', status: 'done', createdAt: '2026-12-27' }]);
    expect(md).toContain('## Открытые\n\n_Пусто_');
    expect(md).toContain('- **B-1** — сделано');
  });
});
