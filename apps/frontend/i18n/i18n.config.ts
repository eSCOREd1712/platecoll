// Опции vue-i18n (задача 10): fallback на русский, если ключа нет в текущей локали.
export default defineI18nConfig(() => ({
  legacy: false,
  fallbackLocale: 'ru',
  // Плюрализация счётчиков ('{count} форма1|форма2|форма3'): vue-i18n v11 не несёт
  // CLDR-правила из коробки (дефолт min(n,2) ломает русскую грамматику: «1 страны»),
  // а в composition-режиме опция читается как `pluralRules` (не `pluralizationRules` —
  // особенность сборки 11.x; проверено рантайм-экспериментом 2026-12-27).
  pluralRules: {
    ru: (choice: number, choicesLength: number): number => {
      const c = Math.abs(choice);
      if (choicesLength !== 3) return Math.min(c, choicesLength - 1);
      const d10 = c % 10;
      const d100 = c % 100;
      if (d10 === 1 && d100 !== 11) return 0; // 1, 21, 31…
      if (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) return 1; // 2–4, 22–24…
      return 2; // 5+, 11–14, …
    },
    en: (choice: number, choicesLength: number): number =>
      Math.abs(choice) === 1 ? 0 : choicesLength - 1,
  },
}))
