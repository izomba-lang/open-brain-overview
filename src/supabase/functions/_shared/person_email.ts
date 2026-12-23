// Email участника → существующая карточка человека.
//
// Сбор календаря передаёт участников email-адресами, и findOrCreatePerson на
// каждый незнакомый адрес заводил карточку с именем-адресом — пустой двойник
// при настоящей карточке. Здесь — правило, которое таких двойников не создаёт: фамилия из адреса совпадает со словом имени карточки (по
// транслит-скелету), а инициал — с первым словом. Совпадение должно быть
// единственным: однофамильцев не угадываем.

// Транслит-скелет: кириллица → латиница, общие вариации транслитерации
// (y/j/i, yo/ё, kh/х, ts/ц, ь, удвоения) схлопываются.
const SKEL_CYR: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i",
  й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t",
  у: "u", ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "i", ь: "i",
  э: "e", ю: "iu", я: "ia",
};
export function nameSkeleton(raw: string): string[] {
  return (raw || "").toLowerCase().split(/[\s.\-_,]+/).map((w) => {
    let t = [...w].map((c) => SKEL_CYR[c] ?? c).join("").replace(/[^a-z]/g, "");
    t = t.replace(/shch/g, "sch").replace(/yo/g, "e").replace(/kh/g, "h").replace(/ts/g, "c")
      .replace(/x/g, "ks").replace(/[yj]/g, "i").replace(/ie/g, "e").replace(/(.)\1+/g, "$1");
    return t;
  }).filter((t) => t.length >= 2);
}

const HONORIFICS = new Set(["mr", "mrs", "ms", "miss", "dr"]);

/** Имя (инициал) и кандидаты в фамилию из локальной части адреса, или null,
 *  если фамилии не видно («david@», «info@»). Кандидаты — все части после
 *  первой: в «x.ivanov.brand@» фамилия не последняя, хвост просто ни с кем не
 *  совпадёт. */
export function emailNameParts(email: string): { first: string; surnames: string[] } | null {
  const local = (email.split("@")[0] || "").toLowerCase();
  const parts = local.split(/[._\-+]/).map((p) => p.replace(/\d+/g, "")).filter(Boolean);
  if (parts.length < 2) return null;
  const first = nameSkeleton(parts[0])[0] || parts[0];
  const surnames = parts.slice(1).map((p) => nameSkeleton(p)[0] || "").filter((p) => p.length >= 4);
  if (!surnames.length || !first) return null;
  return { first, surnames };
}

export interface SkelRow { id: string; skels: string[][] }

/** id карточек, подходящих под адрес: одна из частей-фамилий — целым словом,
 *  первое из остальных слов начинается на инициал адреса (или имени нет вовсе:
 *  карточка «Петров»). Возвращает все подходящие — решать о единственности
 *  вызывающему. */
export function emailMatches(email: string, rows: SkelRow[]): string[] {
  const p = emailNameParts(email);
  if (!p) return [];
  const out: string[] = [];
  for (const r of rows) {
    hit: for (const sk of r.skels) {
      for (const sur of p.surnames) {
        if (!sk.includes(sur)) continue;
        const others = sk.filter((w) => w !== sur && !HONORIFICS.has(w));
        if (!others.length || others[0][0] === p.first[0]) { out.push(r.id); break hit; }
      }
    }
  }
  return out;
}
