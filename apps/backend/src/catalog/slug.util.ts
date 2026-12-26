/**
 * Генерация slug из названия (без внешних зависимостей).
 * Кириллица транслитерируется, всё не alnum — в '-', крайние дефисы срезаются.
 * Используется админ-CRUD каталога (CatalogAdminService) — при создании записей
 * без явного slug.
 */
const CYRILLIC_MAP: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  і: 'i', ї: 'yi', є: 'ye', ґ: 'g',
};

export function slugify(input: string): string {
  const lower = (input || '').toLowerCase();
  let translit = '';
  for (const ch of lower) {
    translit += ch in CYRILLIC_MAP ? CYRILLIC_MAP[ch] : ch;
  }
  return translit
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
