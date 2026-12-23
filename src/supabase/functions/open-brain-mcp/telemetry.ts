// Телеметрия вызовов MCP-инструментов.
//
// Зачем: инструментов почти тридцать и без цифр не видно, какими пользуются. Без этого
// приоритеты выбираются по падениям и интересности задачи, а не по пользе.
//
// Два правила, которые нельзя нарушать:
//
// 1. АРГУМЕНТЫ НЕ ЛОГИРУЮТСЯ. В них содержимое мыслей, имена людей, поисковые
//    запросы. Пишем только их размер — этого хватает, чтобы отличить тяжёлый
//    вызов от лёгкого, и не создаёт нового места хранения PII.
//
// 2. ТЕЛЕМЕТРИЯ НЕ ИМЕЕТ ПРАВА УРОНИТЬ ИЛИ ЗАМЕДЛИТЬ ВЫЗОВ. Запись — fire and
//    forget: не в await основного пути, все ошибки проглатываются в лог.

import { supabase } from "./client.ts";
import { compactError } from "../_shared/mcp_telemetry.ts";

// Переэкспорт, чтобы у вызывающих (transport.ts, index.ts) была одна точка входа.
export { clientLabel, compactError, resultCount, safeBytes } from "../_shared/mcp_telemetry.ts";

export type ToolCallRecord = {
  tool_name: string;
  status: "success" | "error" | "unknown_tool";
  duration_ms: number;
  error_message?: string | null;
  result_count?: number | null;
  result_bytes?: number | null;
  args_bytes?: number | null;
  client?: string | null;
};

export function logToolCall(rec: ToolCallRecord): void {
  const row = {
    ...rec,
    error_message: rec.error_message ? compactError(rec.error_message) : null,
    client: rec.client || "unknown",
  };
  // Намеренно без await: вызов инструмента не должен ждать запись телеметрии.
  supabase
    .from("mcp_tool_calls")
    .insert(row)
    .then(
      ({ error }) => {
        if (error) console.error("[telemetry] insert failed:", error.message);
      },
      (err: unknown) => {
        console.error("[telemetry] insert threw:", err instanceof Error ? err.message : err);
      },
    );
}

