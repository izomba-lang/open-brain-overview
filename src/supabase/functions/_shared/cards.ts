// Связь с проектом предлагается ПРИ ЗАХВАТЕ.
//
// Зачем. Ручная связь (`linked_projects`, аргумент `project` у
// capture_thought) почти всегда остаётся пустой: она требует ОТДЕЛЬНОГО
// действия: вспомнить про проект и назвать его. Канон называет это just-in-time
// organization — раскладывать как побочный эффект работы, а не отдельным
// сеансом.
//
// Почему это надёжно. Активных карточек обычно десяток-другой. Классификация по ЗАКРЫТОМУ
// короткому списку — то, что модель делает хорошо: не «придумай проект», а
// «выбери из списка или скажи, что ни один не подходит».

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

export type ActiveCard = { id: string; name: string; kind: string };

// Список меняется раз в недели, а захват случается десятки раз в день. Запрос
// на каждую мысль — лишняя задержка на горячем пути; минута кэша убирает её,
// не создавая заметного лага при появлении нового проекта.
const TTL_MS = 60_000;
let cache: { at: number; cards: ActiveCard[] } | null = null;

export async function activeCards(supabase: SupabaseClient): Promise<ActiveCard[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.cards;
  const { data, error } = await supabase
    .from("projects")
    .select("id, name, kind")
    .eq("status", "active")
    .order("kind")
    .limit(60);
  if (error) {
    console.error("[cards] fetch failed:", error.message);
    return cache?.cards ?? [];
  }
  const cards = (data || []) as ActiveCard[];
  cache = { at: Date.now(), cards };
  return cards;
}

/**
 * Фрагмент промпта со списком карточек.
 *
 * Пустая строка, если карточек нет: тогда поле `project` в схеме остаётся, но
 * выбирать не из чего, и модель вернёт null — это лучше, чем убирать поле и
 * ломать разбор ответа.
 */
export function cardsFragment(cards: ActiveCard[]): string {
  if (!cards.length) return "";
  const projects = cards.filter((c) => c.kind === "project").map((c) => `  - ${c.name}`);
  const areas = cards.filter((c) => c.kind !== "project").map((c) => `  - ${c.name}`);

  const out: string[] = [
    'Rules for "project":',
    "- ПОРЯДОК ПРОВЕРКИ ОБЯЗАТЕЛЕН: сначала пройди список ПРОЕКТОВ. Область рассматривай ТОЛЬКО если ни один проект не подошёл. Проект всегда конкретнее области.",
    "- Выбери РОВНО ОДНО название из списка ниже, к которому относится запись, либо null.",
    "- Копируй название буквально, посимвольно. Не сокращай, не переводи, не придумывай новых.",
    "- null — нормальный и частый ответ. Ставь его, если запись ни к чему из списка явно не относится.",
    "- Связь должна быть по СУТИ записи, а не по случайному упоминанию: встреча про бюджет проекта — да; фраза «как в том проекте» — нет.",
    "- НЕ выбирай карточку только потому, что её название встретилось в тексте словом. Совпадение слова — не связь.",
    "- Если подходят и проект, и область — выбирай ПРОЕКТ: он конкретнее. Область бери, только когда конкретного проекта в списке нет.",
  ];
  if (projects.length) out.push("", "Проекты (имеют конец):", ...projects);
  if (areas.length) out.push("", "Области (поддерживаются постоянно):", ...areas);
  return out.join("\n");
}

/**
 * Огрубление слова до корня: первые пять букв в нижнем регистре.
 *
 * Русские окончания заменяют конец слова, а не приписываются к нему («Индия» →
 * «Индии»), поэтому сравнение целых слов теряет половину совпадений — это уже
 * замерено при связывании мыслей с сущностями. Пять букв — компромисс: длиннее
 * начинает резать корни коротких слов, короче даёт ложные пересечения.
 */
function stem(w: string): string {
  return w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").slice(0, 5);
}

/**
 * Структурная поправка к выбору модели: проект конкретнее области.
 *
 * gpt-4o-mini устойчиво выбирала область «Документы» для записи про налоговую
 * декларацию, при том что одноимённый ПРОЕКТ был в том же списке. Три захода на
 * формулировку промпта («выбирай проект», «порядок проверки обязателен») не
 * сдвинули её. Модель решает СМЫСЛ («об этом ли запись»), а структурный выбор между общим и
 * частным решается правилом.
 *
 * Правило: если модель выбрала область, но название какого-то проекта делит с
 * текстом не меньше двух значимых корней — берём проект. Один общий корень не
 * считается: слово «документы» встречается где угодно.
 */
export function preferSpecific(
  cards: ActiveCard[],
  suggestedId: string | null,
  text: string,
): string | null {
  if (!suggestedId) return null;
  const suggested = cards.find((c) => c.id === suggestedId);
  if (!suggested || suggested.kind === "project") return suggestedId;

  const textStems = new Set(
    text.split(/\s+/).filter((w) => w.length >= 5).map(stem).filter(Boolean),
  );

  let best: { id: string; score: number } | null = null;
  for (const c of cards) {
    if (c.kind !== "project") continue;
    const nameStems = new Set(
      c.name.split(/\s+/).filter((w) => w.length >= 5).map(stem).filter(Boolean),
    );
    let score = 0;
    for (const st of nameStems) if (textStems.has(st)) score++;
    if (score >= 2 && (!best || score > best.score)) best = { id: c.id, score };
  }
  return best ? best.id : suggestedId;
}

/** Название → id. Сопоставление точное, затем без учёта регистра и краёв. */
export function resolveCardId(cards: ActiveCard[], name: unknown): string | null {
  if (typeof name !== "string") return null;
  const n = name.trim().toLowerCase();
  if (!n) return null;
  const hit = cards.find((c) => c.name.trim().toLowerCase() === n);
  return hit ? hit.id : null;
}
