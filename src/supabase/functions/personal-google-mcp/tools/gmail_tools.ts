import { z } from "https://esm.sh/zod@3.23.8";
import {
  searchThreads,
  getThread,
  listLabels,
  createDraft,
  getDraft,
  sendDraft,
  modifyLabels,
} from "../gmail.ts";
import { withAudit } from "../audit.ts";
import {
  generateConfirmationToken,
  validateConfirmationToken,
  hashTokenAsync,
} from "../confirmation.ts";

export const GMAIL_TOOLS = [
  {
    name: "personal_gmail_search",
    description:
      "Search personal Gmail using Gmail query syntax (e.g. 'from:user@example.com after:2024/01/01'). Returns thread metadata without full bodies.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Gmail search query" },
        max_results: {
          type: "number",
          description: "Max threads to return (default 20)",
          default: 20,
        },
      },
      required: ["query"],
    },
  },
  {
    name: "personal_gmail_get_thread",
    description:
      "Get full thread content from personal Gmail including all message bodies.",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: { type: "string", description: "Gmail thread ID" },
      },
      required: ["thread_id"],
    },
  },
  {
    name: "personal_gmail_list_labels",
    description: "List all labels in personal Gmail account.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "personal_gmail_draft_create",
    description:
      "Create a draft email in personal Gmail. Returns draft_id and confirmation_token for sending.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient email address" },
        subject: { type: "string", description: "Email subject" },
        body: { type: "string", description: "Email body (plain text)" },
        in_reply_to: {
          type: "string",
          description: "Message-ID header to reply to (optional)",
        },
      },
      required: ["to", "subject", "body"],
    },
  },
  {
    name: "personal_gmail_draft_preview",
    description:
      "Preview a draft email before sending. Returns rendered content and a fresh confirmation_token.",
    inputSchema: {
      type: "object",
      properties: {
        draft_id: { type: "string", description: "Draft ID to preview" },
      },
      required: ["draft_id"],
    },
  },
  {
    name: "personal_gmail_send",
    description:
      "Send a previously created draft. Requires confirmation_token from draft_create or draft_preview.",
    inputSchema: {
      type: "object",
      properties: {
        draft_id: { type: "string", description: "Draft ID to send" },
        confirmation_token: {
          type: "string",
          description: "Token from draft_create or draft_preview",
        },
      },
      required: ["draft_id", "confirmation_token"],
    },
  },
  {
    name: "personal_gmail_modify_labels",
    description:
      'Modify labels on a thread (add/remove). To archive: remove_labels=["INBOX"].',
    inputSchema: {
      type: "object",
      properties: {
        thread_id: { type: "string", description: "Thread ID" },
        add_labels: {
          type: "array",
          items: { type: "string" },
          description: "Label IDs to add",
          default: [],
        },
        remove_labels: {
          type: "array",
          items: { type: "string" },
          description: "Label IDs to remove",
          default: [],
        },
      },
      required: ["thread_id"],
    },
  },
];

export const GMAIL_HANDLERS: Record<
  string,
  (args: Record<string, unknown>) => Promise<unknown>
> = {
  personal_gmail_search: withAudit("personal_gmail_search", async (args) => {
    const input = z
      .object({ query: z.string(), max_results: z.number().default(20) })
      .parse(args);
    const result = await searchThreads(input.query, input.max_results);
    return { ...result, _audit: { result_count: result.result_count } };
  }),

  personal_gmail_get_thread: withAudit(
    "personal_gmail_get_thread",
    async (args) => {
      const input = z.object({ thread_id: z.string() }).parse(args);
      const result = await getThread(input.thread_id);
      return {
        ...result,
        _audit: { resource_id: input.thread_id, result_count: result.messages.length },
      };
    },
  ),

  personal_gmail_list_labels: withAudit(
    "personal_gmail_list_labels",
    async () => {
      const labels = await listLabels();
      return { labels, _audit: { result_count: labels.length } };
    },
  ),

  personal_gmail_draft_create: withAudit(
    "personal_gmail_draft_create",
    async (args) => {
      const input = z
        .object({
          to: z.string(),
          subject: z.string(),
          body: z.string(),
          in_reply_to: z.string().optional(),
        })
        .parse(args);

      const draft = await createDraft(
        input.to,
        input.subject,
        input.body,
        input.in_reply_to,
      );
      const token = await generateConfirmationToken(draft.draft_id);
      return {
        ...draft,
        confirmation_token: token,
        _audit: { resource_id: draft.draft_id },
      };
    },
  ),

  personal_gmail_draft_preview: withAudit(
    "personal_gmail_draft_preview",
    async (args) => {
      const input = z.object({ draft_id: z.string() }).parse(args);
      const preview = await getDraft(input.draft_id);
      const token = await generateConfirmationToken(input.draft_id);
      return {
        ...preview,
        confirmation_token: token,
        _audit: { resource_id: input.draft_id },
      };
    },
  ),

  personal_gmail_send: withAudit("personal_gmail_send", async (args) => {
    const input = z
      .object({ draft_id: z.string(), confirmation_token: z.string() })
      .parse(args);

    if (!(await validateConfirmationToken(input.confirmation_token, input.draft_id))) {
      throw new Error(
        "Invalid or expired confirmation_token. Create a draft or preview first.",
      );
    }

    const tokenHash = await hashTokenAsync(input.confirmation_token);
    const result = await sendDraft(input.draft_id);
    return {
      ...result,
      sent: true,
      _audit: {
        resource_id: input.draft_id,
        confirmation_token_hash: tokenHash,
      },
    };
  }),

  personal_gmail_modify_labels: withAudit(
    "personal_gmail_modify_labels",
    async (args) => {
      const input = z
        .object({
          thread_id: z.string(),
          add_labels: z.array(z.string()).default([]),
          remove_labels: z.array(z.string()).default([]),
        })
        .parse(args);

      const result = await modifyLabels(
        input.thread_id,
        input.add_labels,
        input.remove_labels,
      );
      return { ...result, _audit: { resource_id: input.thread_id } };
    },
  ),
};
