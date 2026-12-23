const TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes

function getSecret(): string {
  const key = Deno.env.get("MCP_ACCESS_KEY");
  if (!key) throw new Error("MCP_ACCESS_KEY not set");
  return key;
}

async function hmac(message: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function generateConfirmationToken(
  draftId: string,
): Promise<string> {
  const ts = Date.now();
  const payload = `${draftId}.${ts}`;
  const sig = await hmac(payload, getSecret());
  return `${ts}.${sig}`;
}

export async function validateConfirmationToken(
  token: string,
  draftId: string,
): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [tsStr, providedSig] = parts;
  const ts = parseInt(tsStr, 10);
  if (!Number.isFinite(ts)) return false;
  if (Date.now() - ts > TOKEN_TTL_MS) return false;

  const expectedSig = await hmac(`${draftId}.${ts}`, getSecret());
  if (providedSig.length !== expectedSig.length) return false;

  let diff = 0;
  for (let i = 0; i < providedSig.length; i++) {
    diff |= providedSig.charCodeAt(i) ^ expectedSig.charCodeAt(i);
  }
  return diff === 0;
}

export async function hashTokenAsync(token: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(token);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
