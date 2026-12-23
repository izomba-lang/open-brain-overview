// Word-boundary matching for entity-name attribution.
//
// compile-wiki привязывает thoughts к странам/компаниям/топикам через DB-side
// `ilike '%term%'` (быстрый грубый префильтр), но подстрочное совпадение даёт
// ложные срабатывания: «Чад» в «пощады», «Газ» в «Газпром», «go» в «google».
// matchesWholeWord — JS-фильтр поверх ilike: совпадение считается только если
// термин не граничит с буквой/цифрой ни слева, ни справа.
//
// Границу определяем через unicode-классы \p{L}\p{N} (флаг u), а не \b: \b в JS
// опирается на \w = латиница и неверно работает на границах кириллицы.
// Регистронезависимо (флаг i). Спецсимволы термина экранируются, поэтому
// термин с точкой («Acme.») безопасен.

const BOUNDARY = "[\\p{L}\\p{N}_]";

export function matchesWholeWord(content: string, term: string): boolean {
  const t = (term || "").trim();
  if (!t || !content) return false;
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?<!${BOUNDARY})${escaped}(?!${BOUNDARY})`, "iu");
  return re.test(content);
}

// --- Совместимость имён людей ---
//
// Тот же класс ошибки, но на карточках людей. Fuzzy-фоллбэк findOrCreatePerson
// ходит в SQL find_similar_person, а тот матчил имя по подстроке без границ
// слова. «Карина Петрова» совпала с карточкой «Арина» («карина»
// содержит «арина»), и manage_person перезаписал контекст чужого человека.
//
// Миграция 20260903200000 чинит SQL, а namesCompatible — вторая линия обороны
// на стороне вызывающего: даже если строку вернула триграммная ветка, имя
// принимается только когда имена делят целое слово. Это важно именно для
// manage_person, который единственный ПИШЕТ пользовательский текст в найденную
// карточку: неверный матч там уничтожает данные, а не просто криво привязывает
// мысль.

/**
 * Повторяет SQL normalize_person_name(): lower, trim, ё→е, схлопывание
 * повторяющихся гласных («Aakshay»→«akshay»). Плюс схлопывание пробелов,
 * которого в SQL-версии нет.
 */
export function normalizePersonName(raw: string): string {
  return (raw || "")
    .trim()
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/([aeiouаеиоуыэюяй])\1+/g, "$1")
    .replace(/\s+/g, " ");
}

function trigrams(s: string): Set<string> {
  // Паддинг как в pg_trgm: два пробела слева, один справа.
  const padded = `  ${s} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= padded.length; i++) out.add(padded.slice(i, i + 3));
  return out;
}

/** Триграммная близость в форме postgres similarity(): |A∩B| / |A∪B|. */
export function trigramSimilarity(a: string, b: string): number {
  if (a === b) return a ? 1 : 0;
  if (!a || !b) return 0;
  const A = trigrams(a);
  const B = trigrams(b);
  let shared = 0;
  for (const t of A) if (B.has(t)) shared++;
  const union = A.size + B.size - shared;
  return union === 0 ? 0 : shared / union;
}

// Порог подобран между двумя реальными парами: «арина»/«карина» = 0.44 должно
// отклоняться, «кирил»/«кирилл» = 0.63 — приниматься.
const WORD_SIM_THRESHOLD = 0.55;

/**
 * Могут ли два написания быть одним человеком.
 *
 * Истина, когда нормализованные имена равны, либо набор слов одного —
 * подмножество другого («Смирнов» ↔ «Пётр Смирнов»), либо каждому слову
 * короткого имени находится близкое по триграммам слово в длинном
 * («Кирил Орлов» ↔ «Кирилл Орлов»).
 *
 * Ложь для «Арина» ↔ «Карина Петрова» и «Иван Петров» ↔ «Иван Сидоров».
 */
export function namesCompatible(a: string, b: string): boolean {
  const na = normalizePersonName(a);
  const nb = normalizePersonName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const wa = na.split(" ").filter(Boolean);
  const wb = nb.split(" ").filter(Boolean);
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  if (!short.length) return false;
  return short.every((w) =>
    long.some((l) => l === w || trigramSimilarity(w, l) >= WORD_SIM_THRESHOLD)
  );
}
