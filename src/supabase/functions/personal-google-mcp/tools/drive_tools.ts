import { z } from "https://esm.sh/zod@3.23.8";
import {
  listFiles,
  searchFiles,
  readFile,
  createFile,
  updateFile,
} from "../drive.ts";
import { withAudit } from "../audit.ts";

export const DRIVE_TOOLS = [
  {
    name: "personal_drive_list",
    description:
      'List files in personal Google Drive. By default lists across the entire drive. Use scope="workspace" to restrict to Claude Workspace folder.',
    inputSchema: {
      type: "object",
      properties: {
        folder_id: {
          type: "string",
          description: "Folder ID to list (default: Claude Workspace root)",
        },
        scope: {
          type: "string",
          enum: ["workspace", "full_drive"],
          description: 'Scope: "full_drive" (default, all files) or "workspace" (Claude Workspace folder only)',
          default: "full_drive",
        },
      },
    },
  },
  {
    name: "personal_drive_search",
    description:
      'Search files in personal Google Drive by text content or name. By default searches across the entire drive. Use scope="workspace" to restrict to Claude Workspace folder.',
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        scope: {
          type: "string",
          enum: ["workspace", "full_drive"],
          description: 'Scope: "full_drive" (default, all files) or "workspace" (Claude Workspace folder only)',
          default: "full_drive",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "personal_drive_read",
    description:
      "Read file content from personal Google Drive. Google Docs → plain text, Sheets → CSV, binary → base64.",
    inputSchema: {
      type: "object",
      properties: {
        file_id: { type: "string", description: "File ID to read" },
      },
      required: ["file_id"],
    },
  },
  {
    name: "personal_drive_create",
    description:
      'Create a new file in personal Google Drive. Default location: "Claude Workspace" folder.',
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "File name" },
        content: { type: "string", description: "File content" },
        mime_type: {
          type: "string",
          description: "MIME type (e.g. text/plain, application/json)",
        },
        parent_folder_id: {
          type: "string",
          description: "Parent folder ID (default: Claude Workspace)",
        },
      },
      required: ["name", "content", "mime_type"],
    },
  },
  {
    name: "personal_drive_update",
    description: "Update content of an existing file in personal Google Drive.",
    inputSchema: {
      type: "object",
      properties: {
        file_id: { type: "string", description: "File ID to update" },
        content: { type: "string", description: "New file content" },
      },
      required: ["file_id", "content"],
    },
  },
];

export const DRIVE_HANDLERS: Record<
  string,
  (args: Record<string, unknown>) => Promise<unknown>
> = {
  personal_drive_list: withAudit("personal_drive_list", async (args) => {
    const input = z
      .object({
        folder_id: z.string().optional(),
        scope: z.enum(["workspace", "full_drive"]).default("full_drive"),
      })
      .parse(args);
    const result = await listFiles(input.folder_id, input.scope);
    return {
      ...result,
      _audit: {
        resource_id: input.folder_id,
        result_count: result.result_count,
      },
    };
  }),

  personal_drive_search: withAudit("personal_drive_search", async (args) => {
    const input = z
      .object({
        query: z.string(),
        scope: z.enum(["workspace", "full_drive"]).default("full_drive"),
      })
      .parse(args);
    const result = await searchFiles(input.query, input.scope);
    return { ...result, _audit: { result_count: result.result_count } };
  }),

  personal_drive_read: withAudit("personal_drive_read", async (args) => {
    const input = z.object({ file_id: z.string() }).parse(args);
    const result = await readFile(input.file_id);
    return { ...result, _audit: { resource_id: input.file_id } };
  }),

  personal_drive_create: withAudit("personal_drive_create", async (args) => {
    const input = z
      .object({
        name: z.string(),
        content: z.string(),
        mime_type: z.string(),
        parent_folder_id: z.string().optional(),
      })
      .parse(args);
    const result = await createFile(
      input.name,
      input.content,
      input.mime_type,
      input.parent_folder_id,
    );
    return { ...result, _audit: { resource_id: result.file_id } };
  }),

  personal_drive_update: withAudit("personal_drive_update", async (args) => {
    const input = z
      .object({ file_id: z.string(), content: z.string() })
      .parse(args);
    const result = await updateFile(input.file_id, input.content);
    return { ...result, _audit: { resource_id: input.file_id } };
  }),
};
