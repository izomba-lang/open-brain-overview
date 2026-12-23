// Deadline sanity for LLM-extracted dates.
//
// Why. A task captured in July 2026 said "подготовить план до 1 января".
// The extractor resolved it to 2026-01-01 — the January that had already passed —
// so the task landed 206 days overdue on the day it was created, and every
// downstream consumer (daily-brief warnings, deadline-watcher, data-hygiene)
// faithfully reported it as ancient.
//
// A bare day+month never means the past: nobody assigns a deadline that expired
// half a year ago. Telling the model that helps but doesn't guarantee anything,
// so the same rule is enforced here in code, on the way in.
//
// Deliberately narrow: this only touches deadlines the LLM inferred from free
// text. A deadline passed explicitly by a caller (MCP `deadline` argument) is a
// stated fact and goes through untouched — backdating a task on purpose is a
// legitimate thing to do.

import { localDay } from "./dates.ts";

export interface DeadlineFix {
  value: string | null;
  /** Set when the input was changed or dropped — callers log it. */
  note?: string;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(T\d{2}:\d{2}(:\d{2})?)?$/;

/**
 * Validate an LLM-produced deadline against the day it was extracted.
 *
 * - Well-formed and not in the past → unchanged.
 * - In the past, but the source text spells out that year → unchanged (the year
 *   was stated, not guessed; a genuinely overdue item is being recorded).
 * - In the past with no year in the text → the model picked the wrong year for a
 *   bare "1 января" / "15 мая"; shifted forward by one year.
 * - Still in the past after the shift (more than a year stale), or unparseable →
 *   dropped to null. A wrong deadline is worse than none: it drives warnings.
 */
export function sanitizeLlmDeadline(
  raw: unknown,
  sourceText: string,
  now: Date = new Date(),
): DeadlineFix {
  if (typeof raw !== "string" || !raw.trim()) return { value: null };
  const s = raw.trim();
  const m = DATE_RE.exec(s);
  if (!m) return { value: null, note: `deadline "${s}" not ISO — dropped` };

  const [, yStr, moStr, dStr, timePart] = m;
  const year = Number(yStr);
  const parsed = new Date(`${yStr}-${moStr}-${dStr}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return { value: null, note: `deadline "${s}" unparseable — dropped` };

  // «Сегодня» — по календарю владельца: восточнее Гринвича сразу после полуночи UTC-дата ещё вчерашняя.
  const todayUTC = new Date(`${localDay(0, now)}T00:00:00Z`);
  if (parsed.getTime() >= todayUTC.getTime()) return { value: s };

  // Past date. If the text itself names that year, the model didn't guess it.
  if (new RegExp(`\\b${year}\\b`).test(sourceText)) return { value: s };

  const shifted = `${year + 1}-${moStr}-${dStr}`;
  const shiftedDate = new Date(`${shifted}T00:00:00Z`);
  if (shiftedDate.getTime() >= todayUTC.getTime()) {
    return {
      value: `${shifted}${timePart || ""}`,
      note: `deadline "${s}" was already past on capture and the text names no year — read as ${shifted}`,
    };
  }

  return { value: null, note: `deadline "${s}" is over a year stale and unstated in text — dropped` };
}
