import { getAccessToken } from "./auth.ts";

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";

async function gmailFetch(path: string, init?: RequestInit): Promise<unknown> {
  const token = await getAccessToken();
  const res = await fetch(`${GMAIL_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Gmail API ${res.status}: ${text}`);
  }
  return res.json();
}

interface GmailHeader {
  name: string;
  value: string;
}

interface GmailMessagePart {
  mimeType?: string;
  headers?: GmailHeader[];
  body?: { data?: string; size?: number };
  parts?: GmailMessagePart[];
}

interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  payload?: GmailMessagePart;
  internalDate?: string;
}

interface GmailThread {
  id: string;
  messages?: GmailMessage[];
  snippet?: string;
}

function getHeader(
  headers: GmailHeader[] | undefined,
  name: string,
): string | undefined {
  return headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())
    ?.value;
}

function decodeBase64Url(data: string): string {
  const base64 = data.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(base64);
  // Gmail part bodies are UTF-8; atob yields raw bytes, so decode them as UTF-8
  // (otherwise Hebrew/Cyrillic/etc. come back as Latin-1 mojibake).
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function extractTextBody(part: GmailMessagePart): string {
  if (part.mimeType === "text/plain" && part.body?.data) {
    return decodeBase64Url(part.body.data);
  }
  if (part.parts) {
    for (const sub of part.parts) {
      const text = extractTextBody(sub);
      if (text) return text;
    }
  }
  return "";
}

function formatMessage(msg: GmailMessage) {
  const headers = msg.payload?.headers;
  return {
    id: msg.id,
    thread_id: msg.threadId,
    from: getHeader(headers, "From"),
    to: getHeader(headers, "To"),
    cc: getHeader(headers, "Cc"),
    subject: getHeader(headers, "Subject"),
    date: getHeader(headers, "Date"),
    labels: msg.labelIds || [],
    snippet: msg.snippet || "",
    body: msg.payload ? extractTextBody(msg.payload) : "",
  };
}

export async function searchThreads(
  query: string,
  maxResults: number,
): Promise<{ threads: unknown[]; result_count: number }> {
  const data = (await gmailFetch(
    `/threads?q=${encodeURIComponent(query)}&maxResults=${maxResults}`,
  )) as { threads?: { id: string; snippet: string }[]; resultSizeEstimate?: number };

  const threads = data.threads || [];

  const detailed = await Promise.all(
    threads.slice(0, maxResults).map(async (t) => {
      const thread = (await gmailFetch(
        `/threads/${t.id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`,
      )) as GmailThread;

      const firstMsg = thread.messages?.[0];
      const headers = firstMsg?.payload?.headers;
      return {
        thread_id: thread.id,
        snippet: thread.snippet || t.snippet,
        message_count: thread.messages?.length || 0,
        from: getHeader(headers, "From"),
        subject: getHeader(headers, "Subject"),
        date: getHeader(headers, "Date"),
        labels: firstMsg?.labelIds || [],
      };
    }),
  );

  return { threads: detailed, result_count: detailed.length };
}

export async function getThread(
  threadId: string,
): Promise<{ thread_id: string; messages: unknown[] }> {
  const thread = (await gmailFetch(
    `/threads/${threadId}?format=full`,
  )) as GmailThread;

  const messages = (thread.messages || []).map(formatMessage);
  return { thread_id: thread.id, messages };
}

export async function listLabels(): Promise<unknown[]> {
  const data = (await gmailFetch("/labels")) as {
    labels?: { id: string; name: string; type: string }[];
  };
  return (data.labels || []).map((l) => ({
    id: l.id,
    name: l.name,
    type: l.type,
  }));
}

// RTL scripts: Hebrew, Arabic, Syriac, Thaana, + Arabic presentation forms.
const RTL_RE =
  /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u0780-\u07BF\u07C0-\u07FF\u08A0-\u08FF\uFB1D-\uFB4F\uFB50-\uFDFF\uFE70-\uFEFF]/;

function isAscii(s: string): boolean {
  // deno-lint-ignore no-control-regex
  return /^[\x00-\x7F]*$/.test(s);
}

function encodeWord(bytes: number[]): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `=?UTF-8?B?${btoa(bin)}?=`;
}

// RFC 2047 encoded-word for header values with non-ASCII (Base64, UTF-8).
// Pure-ASCII values pass through unchanged (back-compat). Long values fold
// into multiple <=75-char encoded-words, split on UTF-8 character boundaries
// so a multibyte char (or emoji surrogate pair) is never cut.
function encodeHeaderValue(value: string): string {
  if (isAscii(value)) return value;
  const enc = new TextEncoder();
  const words: string[] = [];
  let chunk: number[] = [];
  const MAX_BYTES = 45; // base64(45B)=60 chars + 12 overhead = 72 <= 75
  for (const ch of value) {
    const bytes = Array.from(enc.encode(ch));
    if (chunk.length > 0 && chunk.length + bytes.length > MAX_BYTES) {
      words.push(encodeWord(chunk));
      chunk = [];
    }
    chunk.push(...bytes);
  }
  if (chunk.length) words.push(encodeWord(chunk));
  return words.join("\r\n "); // CRLF + space = encoded-word continuation
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function toBase64Url(raw: string): string {
  return btoa(unescape(encodeURIComponent(raw)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function buildRawEmail(
  to: string,
  subject: string,
  body: string,
  inReplyTo?: string,
): string {
  const headers = [
    `To: ${to}`,
    `Subject: ${encodeHeaderValue(subject)}`,
    "MIME-Version: 1.0",
  ];
  if (inReplyTo) {
    headers.push(`In-Reply-To: ${inReplyTo}`);
    headers.push(`References: ${inReplyTo}`);
  }

  let raw: string;
  if (RTL_RE.test(body)) {
    // RTL body: multipart/alternative with an HTML part forcing dir="rtl".
    // text/plain stays as the fallback for HTML-less clients.
    const boundary = `bnd_${crypto.randomUUID()}`;
    const html =
      `<div dir="rtl" style="text-align:right; white-space:pre-wrap;">${
        escapeHtml(body)
      }</div>`;
    raw = [
      ...headers,
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      body,
      `--${boundary}`,
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      html,
      `--${boundary}--`,
    ].join("\r\n");
  } else {
    raw = [
      ...headers,
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      body,
    ].join("\r\n");
  }
  return toBase64Url(raw);
}

export async function createDraft(
  to: string,
  subject: string,
  body: string,
  inReplyTo?: string,
): Promise<{ draft_id: string; thread_id?: string }> {
  const raw = buildRawEmail(to, subject, body, inReplyTo);
  const data = (await gmailFetch("/drafts", {
    method: "POST",
    body: JSON.stringify({ message: { raw } }),
  })) as { id: string; message?: { threadId?: string } };

  return {
    draft_id: data.id,
    thread_id: data.message?.threadId,
  };
}

export async function getDraft(
  draftId: string,
): Promise<{ draft_id: string; to: string; subject: string; body: string }> {
  const data = (await gmailFetch(
    `/drafts/${draftId}?format=full`,
  )) as { id: string; message: GmailMessage };

  const msg = formatMessage(data.message);
  return {
    draft_id: data.id,
    to: msg.to || "",
    subject: msg.subject || "",
    body: msg.body,
  };
}

export async function sendDraft(
  draftId: string,
): Promise<{ message_id: string; thread_id: string }> {
  const data = (await gmailFetch("/drafts/send", {
    method: "POST",
    body: JSON.stringify({ id: draftId }),
  })) as { id: string; threadId: string };

  return { message_id: data.id, thread_id: data.threadId };
}

export async function modifyLabels(
  threadId: string,
  addLabels: string[],
  removeLabels: string[],
): Promise<{ thread_id: string; labels: string[] }> {
  const data = (await gmailFetch(`/threads/${threadId}/modify`, {
    method: "POST",
    body: JSON.stringify({
      addLabelIds: addLabels,
      removeLabelIds: removeLabels,
    }),
  })) as GmailThread & { messages?: GmailMessage[] };

  const labels = data.messages?.[0]?.labelIds || [];
  return { thread_id: threadId, labels };
}
