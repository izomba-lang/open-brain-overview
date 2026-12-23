// Чистые хелперы телеметрии MCP.
//
// Живут отдельно от logToolCall намеренно: тот импортирует Supabase-клиент,
// который создаётся на загрузке модуля и требует переменных окружения. В CI
// их нет, поэтому импорт клиента из теста ронял весь прогон. Здесь — только
// функции без побочных эффектов, их и покрывает mcp_telemetry_test.ts.

const ERROR_MAX = 300;

// Ошибки Zod прилетают сырым JSON-массивом issue-объектов: он съедает лимит
// шумом ("code"/"expected"/"received" на каждое поле), а часть типов issue
// (invalid_enum_value, invalid_literal) возвращает эхом введённое значение —
// то есть пользовательский текст просочился бы в таблицу через сообщение об
// ошибке, мимо правила «аргументы не логируем». Сжимаем до «поле: код»:
// диагностическая ценность сохраняется, значения не сохраняются.
export function compactError(msg: string): string {
  const trimmed = msg.trim();
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) return trimmed.slice(0, ERROR_MAX);
  try {
    const parsed = JSON.parse(trimmed);
    const issues = Array.isArray(parsed) ? parsed : [parsed];
    const parts = issues.map((i: Record<string, unknown>) => {
      const path = Array.isArray(i.path) && i.path.length ? i.path.join(".") : "(root)";
      return `${path}: ${i.code ?? "invalid"}`;
    });
    return `zod: ${parts.join("; ")}`.slice(0, ERROR_MAX);
  } catch {
    // Не Zod — обычное сообщение исключения, режем как есть.
    return trimmed.slice(0, ERROR_MAX);
  }
}

// Что считать «клиентом». Смысл поля — различить Claude Desktop, Claude Code
// и внутренние вызовы других функций, чтобы
// было видно, откуда реально ходят. Явный x-client имеет приоритет над
// user-agent, который у большинства HTTP-клиентов малоинформативен.
export function clientLabel(req: Request): string {
  const explicit = req.headers.get("x-client");
  if (explicit) return explicit.slice(0, 80);
  const ua = req.headers.get("user-agent");
  if (!ua) return "unknown";
  return ua.slice(0, 80);
}

// Размер полезен, содержимое — нет. JSON.stringify может бросить на циклах,
// поэтому в try.
export function safeBytes(value: unknown): number | null {
  try {
    const s = JSON.stringify(value);
    return s ? s.length : 0;
  } catch {
    return null;
  }
}

// Число элементов имеет смысл только для ответов-массивов (search_thoughts,
// list_thoughts, list_people…). Для объектов — null, а не выдуманная единица.
export function resultCount(value: unknown): number | null {
  return Array.isArray(value) ? value.length : null;
}
