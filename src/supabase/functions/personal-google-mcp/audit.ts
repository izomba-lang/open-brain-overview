const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
const supabaseKey = Deno.env.get("SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

export async function logToolCall(params: {
  tool_name: string;
  status: "success" | "error";
  duration_ms: number;
  error_message?: string;
  resource_id?: string;
  result_count?: number;
  confirmation_token_hash?: string;
}): Promise<void> {
  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/tool_calls`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        "Content-Profile": "personal_google_mcp",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        tool_name: params.tool_name,
        status: params.status,
        duration_ms: params.duration_ms,
        error_message: params.error_message || null,
        resource_id: params.resource_id || null,
        result_count: params.result_count ?? null,
        confirmation_token_hash: params.confirmation_token_hash || null,
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      console.error(`[audit] Insert failed (${res.status}): ${text}`);
    }
  } catch (err) {
    console.error(
      "[audit] Failed to log tool call:",
      err instanceof Error ? err.message : err,
    );
  }
}

export function withAudit<T>(
  toolName: string,
  handler: (
    args: Record<string, unknown>,
  ) => Promise<T & { _audit?: Partial<Parameters<typeof logToolCall>[0]> }>,
) {
  return async (args: Record<string, unknown>): Promise<T> => {
    const start = Date.now();
    let status: "success" | "error" = "success";
    let errorMessage: string | undefined;
    let auditExtra: Partial<Parameters<typeof logToolCall>[0]> = {};

    try {
      const result = await handler(args);
      if (result && typeof result === "object" && "_audit" in result) {
        auditExtra = (result as Record<string, unknown>)._audit as typeof auditExtra;
        delete (result as Record<string, unknown>)._audit;
      }
      return result;
    } catch (err) {
      status = "error";
      errorMessage = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      logToolCall({
        tool_name: toolName,
        status,
        duration_ms: Date.now() - start,
        error_message: errorMessage,
        ...auditExtra,
      });
    }
  };
}
