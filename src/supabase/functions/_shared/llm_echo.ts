// Эхо промпта в значении поля.
//
// Why. buildMcpMetaPrompt показывает модели скелет JSON, в котором значения —
// это описания полей прозой:
//
//   "owner": "имя человека, если задача НЕ на владельце системы, иначе null",
//
// Модель обязана вернуть JSON ТОЙ ЖЕ ФОРМЫ, и когда поле к тексту не
// относится, самое дешёвое продолжение — вернуть описание дословно. Так и
// вышло: задача «написать коллеге» получила
// owner = «имя человека, если задача НЕ на владельце системы, иначе null»
// и статус waiting. Своя задача уехала в список «жду от других» — ровно то,
// от чего предостерегает правило в самом же промпте.
//
// Чинится в двух местах. Скелет теперь показывает безопасные значения по
// умолчанию (null / []), так что ленивое эхо даёт корректный результат. А тут
// стоит проверка на входе: промпт никогда не даёт гарантий, и это та же
// логика, что в sanitizeLlmDeadline.

import { namesCompatible } from "./text_match.ts";

// Кириллица → латиница, чтобы «Иван Петров» и «Ivan Petrov» сравнивались равными.
const CYR2LAT: Record<string, string> = {
  "а":"a","б":"b","в":"v","г":"g","д":"d","е":"e","ё":"e","ж":"zh","з":"z","и":"i",
  "й":"i","к":"k","л":"l","м":"m","н":"n","о":"o","п":"p","р":"r","с":"s","т":"t",
  "у":"u","ф":"f","х":"kh","ц":"ts","ч":"ch","ш":"sh","щ":"shch","ъ":"","ы":"y",
  "ь":"","э":"e","ю":"yu","я":"ya",
};
function normName(n: string): string {
  return [...(n || "").toLowerCase()].map((c) => CYR2LAT[c] ?? c).join("").split(/\s+/).filter(Boolean).join(" ");
}

export interface FieldFix<T> {
  value: T;
  /** Заполняется, только если значение изменено или снято — вызывающий логирует. */
  note?: string;
}

// Обороты, которые встречаются в описаниях полей и не встречаются в данных.
const INSTRUCTION_MARKERS: RegExp[] = [
  /иначе\s+null/i,
  /если\s+задача/i,
  /только\s+если/i,
  /одной\s+фразой/i,
  /из\s+списка/i,
  /пустой\s+массив/i,
  /\|\s*null/i,
  /\bnull\b/i,
  /yyyy-mm-dd/i,
  // Описание поля обычно начинается с родового слова: «имя человека…»,
  // «название проекта…», «почему решили…».
  /^(имя|название|что|почему|кто|роль|компания|телефон|список)\b/i,
];

const NULLISH = new Set([
  "null", "none", "nil", "n/a", "na", "-", "—", "нет", "неизвестно", "не указано",
]);

/**
 * Похоже ли значение на дословно возвращённое описание поля.
 *
 * Проверка по оборотам, а не по длине: у decision_why длинный ответ законен.
 */
export function looksLikePromptEcho(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const s = raw.trim();
  if (!s) return false;
  return INSTRUCTION_MARKERS.some((re) => re.test(s));
}

/**
 * Свободнотекстовое поле модели: снимается эхо и литералы пустоты.
 * Всё остальное проходит как есть.
 */
export function sanitizeLlmText(raw: unknown, field: string): FieldFix<string | null> {
  if (typeof raw !== "string") return { value: null };
  const s = raw.trim();
  if (!s) return { value: null };
  if (NULLISH.has(s.toLowerCase())) return { value: null };
  if (looksLikePromptEcho(s)) {
    return { value: null, note: `${field} «${s.slice(0, 40)}…» — эхо описания поля, снято` };
  }
  return { value: s };
}

/**
 * Владелец задачи, полученный от модели.
 *
 * Снимается, когда значение:
 *   - литерал пустоты («null», «нет», «—»);
 *   - эхо описания поля;
 *   - не похоже на имя человека (длинное, из многих слов, со знаками
 *     препинания предложения, без единой буквы);
 *   - это сам владелец системы — тогда задача СВОЯ, а не делегированная.
 *
 * Последнее — не педантизм: такие задачи висели в статусе
 * waiting с owner = именем самого владельца, то есть его собственные дела
 * лежали в списке «жду от других».
 *
 * Направление ошибок выбрано намеренно в сторону снятия. Промпт формулирует
 * это прямо: ложное «жду от других» прячет СВОЮ задачу в чужой список, и она
 * не делается вообще; это дороже пропущенного делегирования.
 */
export function sanitizeOwner(raw: unknown, systemOwner = ""): FieldFix<string | null> {
  if (typeof raw !== "string") return { value: null };
  const s = raw.trim();
  if (!s) return { value: null };
  if (NULLISH.has(s.toLowerCase())) {
    return { value: null, note: `owner «${s}» — литерал пустого значения, снят` };
  }
  if (looksLikePromptEcho(s)) {
    return { value: null, note: `owner «${s.slice(0, 40)}…» — эхо описания поля, снят` };
  }
  if (!/\p{L}/u.test(s)) {
    return { value: null, note: `owner «${s}» без единой буквы, снят` };
  }
  if (s.length > 60 || s.split(/\s+/).length > 4 || /[,;:]/.test(s)) {
    return { value: null, note: `owner «${s.slice(0, 40)}…» не похож на имя, снят` };
  }
  if (systemOwner.trim() && namesCompatible(normName(s), normName(systemOwner))) {
    return { value: null, note: `owner «${s}» — сам владелец системы, снят` };
  }
  return { value: s };
}
