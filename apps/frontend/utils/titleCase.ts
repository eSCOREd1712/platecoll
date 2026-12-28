/**
 * titleCase — нормализация имени сущности для отображения (страны/города/регионы):
 * Title Case вместо капса (заменяет display-класс `uppercase`; данные не трогаем).
 * Хранится mixed-регистр: часть стран ALL CAPS («АВСТРАЛИЯ»), часть уже Title Case
 * («Абу-Даби», «Виргинские острова (США)») — переводим только целиком заглавные
 * слова, нормализованные оставляем как есть. Короткие предлоги/союзы — строчными.
 * Дефисные капс-имена («БУРКИНА-ФАСО») переводятся по частям.
 */
const LOWER_WORDS = new Set(['и', 'в', 'на', 'с', 'а', 'the', 'of', 'a', 'and', 'or']);

// Переводим только буквенные токены (допустим апостроф: «Д'ИВУАР»): с прочей
// пунктуацией/цифрами («(США)», «2024») слово уже корректно и не меняется.
const LETTERS_RE = /^[\p{L}'’]+$/u;

export function titleCase(value?: string | null): string {
  if (!value) return '';
  const words = value.split(' ');
  // Стоп-слова строчными — только среди нормальных слов: у мусора из одиночных
  // букв (артефакты импорта «A S I A») предлогом быть не должно.
  const hasRealWords = words.some((w) => w.length > 1 && LETTERS_RE.test(w));
  return words
    .map((word, index) => {
      const lower = word.toLowerCase();
      if (hasRealWords && index > 0 && LOWER_WORDS.has(lower)) return lower;
      // Дефис — граница внутри слова: «BOSNIA-HERZEGOVINA» → «Bosnia-Herzegovina».
      return word
        .split('-')
        .map((part) => {
          if (!LETTERS_RE.test(part) || part !== part.toUpperCase()) return part;
          return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
        })
        .join('-');
    })
    .join(' ');
}