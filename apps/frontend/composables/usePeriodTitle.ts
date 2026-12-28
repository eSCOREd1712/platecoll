/**
 * usePeriodTitle — заголовок периода для витрины.
 * Плейсхолдерные титулы («?–н.в.» — артефакт переноса псевдо-стран,
 * scripts/move-regions.mjs; бэкфилл — scripts/backfill-period-titles.mjs)
 * считаются пустыми: вызывающий падает на годовой диапазон / «Без даты»
 * (fix(data), 2026-12-28). Реальный титул возвращается как есть.
 */
import { useLocaleName } from '~/composables/useLocaleName';

export function usePeriodTitle() {
  const loc = useLocaleName();
  return (p?: { titleRu?: string | null; titleEn?: string | null } | null): string => {
    if (!p) return '';
    const title = loc(p.titleRu, p.titleEn);
    return title.trim().startsWith('?') ? '' : title;
  };
}