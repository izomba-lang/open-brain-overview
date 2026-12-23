// Shared: read-only lookup of known facts (role/organization/context) about a
// person by name, reusing the same alias + fuzzy-match resolution the
// people-directory pipeline already uses (see open-brain-mcp/handlers/people.ts
// findOrCreatePerson) — but without the create-on-miss side effect. Used to
// cross-check assigned speaker names against what we actually know about
// that person (speaker_infer.ts validateSpeakerNames).

import { namesCompatible } from "./text_match.ts";

// deno-lint-ignore no-explicit-any
type Supa = any;

export interface PersonFact {
  name: string;
  role?: string | null;
  organization?: string | null;
  context?: string | null;
}

function normalizeAlias(raw: string): string {
  return raw.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
}

// Best-effort lookup: exact name → alias table → fuzzy (pg_trgm) similarity.
// Returns null if nothing found with reasonable confidence (no guessing).
export async function lookupPersonFact(supabase: Supa, name: string): Promise<PersonFact | null> {
  const trimmed = name.trim();
  if (!trimmed) return null;

  const { data: exact } = await supabase
    .from("people").select("name, role, organization, context")
    .ilike("name", trimmed).limit(1).maybeSingle();
  if (exact) return exact as PersonFact;

  const normalized = normalizeAlias(trimmed);
  const { data: alias } = await supabase
    .from("person_aliases").select("person_id").eq("alias_normalized", normalized).maybeSingle();
  if (alias?.person_id) {
    const { data: p } = await supabase
      .from("people").select("name, role, organization, context").eq("id", alias.person_id).maybeSingle();
    if (p) return p as PersonFact;
  }

  // Fuzzy fallback only for unambiguous (multi-word or long) names — a bare
  // short first name is too ambiguous to trust a similarity match.
  const isAmbiguousShort = !trimmed.includes(" ") && trimmed.length < 8;
  if (isAmbiguousShort) return null;
  const { data: similar } = await supabase.rpc("find_similar_person", {
    search_name: trimmed, min_similarity: 0.5,
  });
  // Имя принимается только при общем целом слове (см. namesCompatible).
  // Здесь это не порча данных, а хуже: чужие role/organization уезжают в
  // кросс-проверку имён спикеров, то есть текст начинает спорить с акустикой.
  if (similar && similar.length && namesCompatible(trimmed, similar[0].name)) {
    const { data: p } = await supabase
      .from("people").select("name, role, organization, context").eq("id", similar[0].id).maybeSingle();
    if (p) return p as PersonFact;
  }
  return null;
}

// Looks up facts for several names in parallel; only returns entries that
// actually carry a role/organization/context (bare name-only cards add no
// signal to the cross-check).
export async function lookupPeopleFacts(supabase: Supa, names: string[]): Promise<Record<string, PersonFact>> {
  const uniq = Array.from(new Set(names.map((n) => n.trim()).filter(Boolean)));
  const results = await Promise.all(uniq.map((n) => lookupPersonFact(supabase, n)));
  const out: Record<string, PersonFact> = {};
  uniq.forEach((name, i) => {
    const fact = results[i];
    if (fact && (fact.role || fact.organization || fact.context)) out[name] = fact;
  });
  return out;
}

// ── Человек как карточка, а не как строка ───────────────────────────────
//
// metadata.people — это строки в том виде, в каком их записал источник:
// «Фамилия», «Имя Фамилия», «i.familia@company.io». Plaud
// пишет туда имя голосового отпечатка, а отпечаток, заведённый из календаря,
// называется email-ом. Фильтр по точной строке поэтому видел одного человека
// как трёх и терял встречи, подписанные email-ом.
//
// Здесь только поиск, без создания карточек: неизвестное имя остаётся как есть.

/** «i.ivanov@example.com (Ivan Ivanov)» → «i.ivanov@example.com»; остальное — trim. */
function stripDecoration(raw: string): string {
  const s = raw.trim();
  const m = s.match(/^(\S+@\S+)\s*\(.*\)$/);
  return m ? m[1] : s;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface ResolvedPerson { id: string; name: string }

/** Одно короткое слово (одно имя без фамилии) — не идентификатор человека, а имя,
 *  которое носят несколько. Тот же порог, что у нечёткого поиска выше и в
 *  findOrCreatePerson. Email и фамилия длиннее 8 знаков проходят. */
function isAmbiguousShort(n: string): boolean {
  const s = n.trim();
  return !s.includes(" ") && !s.includes("@") && s.length < 8;
}

/** Точное сопоставление: алиас / имя карточки (resolve_person_id), для email —
 *  ещё people.metadata.email. Без нечёткого поиска: результат пишется в данные. */
export async function resolvePersonStrict(supabase: Supa, raw: string): Promise<ResolvedPerson | null> {
  const name = stripDecoration(raw || "");
  if (!name) return null;
  let id: string | null = null;
  const { data: rid } = await supabase.rpc("resolve_person_id", { p_name: name });
  if (rid) id = rid as string;
  if (!id && EMAIL_RE.test(name)) {
    const { data } = await supabase.from("people").select("id")
      .ilike("metadata->>email", name).limit(2);
    if (data && data.length === 1) id = data[0].id;
  }
  if (!id) return null;
  const { data: p } = await supabase.from("people").select("id, name").eq("id", id).maybeSingle();
  return p ? { id: p.id, name: p.name } : null;
}

/** Строки people: email → имя карточки; id всех узнанных карточек — для
 *  metadata.linked_people. Порядок сохраняется, дубли схлопываются. */
export async function canonicalizePeople(
  supabase: Supa, names: string[],
): Promise<{ people: string[]; linkedIds: string[] }> {
  const uniq = Array.from(new Set(names.map((n) => (n || "").trim()).filter(Boolean)));
  const hits = await Promise.all(uniq.map((n) =>
    isAmbiguousShort(n) ? null : resolvePersonStrict(supabase, n).catch(() => null)));
  const people: string[] = [];
  const ids: string[] = [];
  uniq.forEach((n, i) => {
    const h = hits[i];
    // Переписываем строку только если это email: латинское и кириллическое написание одного имени
    // оба — имена, и на латинское написание опираются отпечатки голоса и
    // рендер встреч; email же именем не бывает. Связь с карточкой — в linkedIds.
    const out = h && EMAIL_RE.test(stripDecoration(n)) && !h.name.includes("@") ? h.name : n;
    if (!people.some((p) => p.toLowerCase() === out.toLowerCase())) people.push(out);
    if (h && !ids.includes(h.id)) ids.push(h.id);
  });
  return { people, linkedIds: ids };
}

/** Всё, под чем человек может значиться в metadata.people, и id его карточки.
 *  Для фильтров чтения: здесь допустим и нечёткий поиск (как lookupPersonFact) —
 *  ошибка стоит лишней строки в выдаче, а не порчи данных. */
export async function personFilterTerms(
  supabase: Supa, query: string,
): Promise<{ names: string[]; ids: string[] }> {
  const q = (query || "").trim();
  const names = new Set<string>(q ? [q] : []);
  if (!q) return { names: [], ids: [] };
  let hit = await resolvePersonStrict(supabase, q);
  if (!hit && (q.includes(" ") || q.length >= 8)) {
    const { data: similar } = await supabase.rpc("find_similar_person", {
      search_name: q, min_similarity: 0.5,
    });
    if (similar && similar.length && namesCompatible(q, similar[0].name)) {
      hit = { id: similar[0].id, name: similar[0].name };
    }
  }
  if (!hit) return { names: [...names], ids: [] };
  names.add(hit.name);
  const [{ data: card }, { data: aliases }] = await Promise.all([
    supabase.from("people").select("metadata").eq("id", hit.id).maybeSingle(),
    supabase.from("person_aliases").select("alias_raw").eq("person_id", hit.id),
  ]);
  const md = (card?.metadata || {}) as { email?: unknown; aliases?: unknown };
  if (typeof md.email === "string" && md.email) names.add(md.email);
  // Короткие алиасы (одно имя) не расширяют поиск: имя без фамилии носят несколько человек.
  if (Array.isArray(md.aliases)) {
    for (const a of md.aliases) if (typeof a === "string" && a && !isAmbiguousShort(a)) names.add(a);
  }
  for (const a of aliases || []) if (a?.alias_raw && !isAmbiguousShort(a.alias_raw)) names.add(a.alias_raw);
  return { names: [...names], ids: [hit.id] };
}

/** Вычеркнуть имена из people с учётом карточек: email снимает и
 *  фамилию из карточки, в которую ингест его канонизировал. Без этого исправление
 *  спикера (speaker_apply, admin-speaker-fix) снимало бы строку, которой в
 *  people уже нет, а встреча оставалась бы на странице не того человека.
 *  Возвращает канонизированный остаток и linked_people, пересчитанные с нуля. */
export async function retractPeople(
  supabase: Supa, people: string[], drop: string[], add: string[] = [],
): Promise<{ people: string[]; linkedIds: string[] }> {
  const dropCanon = drop.length ? (await canonicalizePeople(supabase, drop)).people : [];
  const gone = new Set([...drop, ...dropCanon].map((n) => n.trim().toLowerCase()).filter(Boolean));
  const addCanon = add.length ? (await canonicalizePeople(supabase, add)).people : [];
  const keepAdd = new Set(addCanon.map((n) => n.toLowerCase()));
  const kept = people.filter((p) => {
    const k = String(p).trim().toLowerCase();
    return !gone.has(k) || keepAdd.has(k);
  });
  return await canonicalizePeople(supabase, [...kept, ...add]);
}
