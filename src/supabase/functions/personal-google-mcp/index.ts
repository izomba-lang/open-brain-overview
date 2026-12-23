import { GMAIL_TOOLS, GMAIL_HANDLERS } from "./tools/gmail_tools.ts";
import { DRIVE_TOOLS, DRIVE_HANDLERS } from "./tools/drive_tools.ts";

const TOOLS = [...GMAIL_TOOLS, ...DRIVE_TOOLS];
const HANDLERS: Record<
  string,
  (args: Record<string, unknown>) => Promise<unknown>
> = { ...GMAIL_HANDLERS, ...DRIVE_HANDLERS };

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, x-brain-key, mcp-session-id",
};

const VERSION = "1.0.0";

function authenticate(req: Request): boolean {
  const expectedKey = Deno.env.get("MCP_ACCESS_KEY");
  if (!expectedKey) return false;

  const headerKey = req.headers.get("x-brain-key");
  if (headerKey === expectedKey) return true;

  const url = new URL(req.url);
  const queryKey = url.searchParams.get("key");
  if (queryKey === expectedKey) return true;

  return false;
}

async function handleMcpRequest(body: Record<string, unknown>) {
  const { method, id, params } = body as {
    method: string;
    id: unknown;
    params?: Record<string, unknown>;
  };

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "personal-google-mcp", version: VERSION },
      },
    };
  }

  if (method === "notifications/initialized") {
    return null;
  }

  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: { tools: TOOLS },
    };
  }

  if (method === "tools/call") {
    const toolName = (params as Record<string, unknown>)?.name as string;
    const toolArgs = ((params as Record<string, unknown>)?.arguments ||
      {}) as Record<string, unknown>;

    const handler = HANDLERS[toolName];
    if (!handler) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` },
      };
    }

    try {
      const result = await handler(toolArgs);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [
            { type: "text", text: JSON.stringify(result, null, 2) },
          ],
        },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [
            {
              type: "text",
              text: `Error: ${err instanceof Error ? err.message : "Unknown error"}`,
            },
          ],
          isError: true,
        },
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: CORS_HEADERS });
  }

  if (!authenticate(req)) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  }

  if (req.method === "GET") {
    return new Response(
      JSON.stringify({
        status: "ok",
        server: "personal-google-mcp",
        version: VERSION,
        tools: TOOLS.length,
      }),
      { headers: { "Content-Type": "application/json", ...CORS_HEADERS } },
    );
  }

  if (req.method === "POST") {
    try {
      const body = await req.json();

      if (Array.isArray(body)) {
        const results = [];
        for (const item of body) {
          const result = await handleMcpRequest(item);
          if (result) results.push(result);
        }
        return new Response(JSON.stringify(results), {
          headers: { "Content-Type": "application/json", ...CORS_HEADERS },
        });
      }

      const result = await handleMcpRequest(body);
      if (!result) {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      return new Response(JSON.stringify(result), {
        headers: { "Content-Type": "application/json", ...CORS_HEADERS },
      });
    } catch (err) {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          error: {
            code: -32700,
            message: `Parse error: ${err instanceof Error ? err.message : "Unknown"}`,
          },
        }),
        {
          status: 400,
          headers: { "Content-Type": "application/json", ...CORS_HEADERS },
        },
      );
    }
  }

  return new Response("Method not allowed", {
    status: 405,
    headers: CORS_HEADERS,
  });
});
