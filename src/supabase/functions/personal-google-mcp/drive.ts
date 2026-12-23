import { getAccessToken } from "./auth.ts";

const DRIVE_API = "https://www.googleapis.com/drive/v3";
const UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";

async function driveFetch(
  path: string,
  init?: RequestInit,
  baseUrl = DRIVE_API,
): Promise<unknown> {
  const token = await getAccessToken();
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...init?.headers,
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Drive API ${res.status}: ${text}`);
  }
  return res.json();
}

async function driveUpload(
  path: string,
  init: RequestInit,
): Promise<unknown> {
  return driveFetch(path, init, UPLOAD_API);
}

function getWorkspaceFolderId(): string {
  const id = Deno.env.get("PERSONAL_GOOGLE_WORKSPACE_FOLDER_ID");
  if (!id) throw new Error("PERSONAL_GOOGLE_WORKSPACE_FOLDER_ID not set");
  return id;
}

function resolveParent(
  folderId: string | undefined,
  scope: string,
): string | undefined {
  if (scope === "full_drive") return folderId;
  return folderId || getWorkspaceFolderId();
}

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  size?: string;
  parents?: string[];
  webViewLink?: string;
}

function formatFile(f: DriveFile) {
  return {
    file_id: f.id,
    name: f.name,
    mime_type: f.mimeType,
    modified_time: f.modifiedTime,
    size: f.size ? parseInt(f.size) : undefined,
    web_link: f.webViewLink,
  };
}

export async function listFiles(
  folderId?: string,
  scope = "full_drive",
): Promise<{ files: unknown[]; result_count: number }> {
  const parent = resolveParent(folderId, scope);
  const q = parent ? `'${parent}' in parents and trashed = false` : "trashed = false";
  const data = (await driveFetch(
    `/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,modifiedTime,size,webViewLink)&orderBy=modifiedTime desc&pageSize=100`,
  )) as { files?: DriveFile[] };

  const files = (data.files || []).map(formatFile);
  return { files, result_count: files.length };
}

export async function searchFiles(
  query: string,
  scope = "full_drive",
): Promise<{ files: unknown[]; result_count: number }> {
  let q = `fullText contains '${query.replace(/'/g, "\\'")}' and trashed = false`;
  if (scope !== "full_drive") {
    const parentId = getWorkspaceFolderId();
    q += ` and '${parentId}' in parents`;
  }

  const data = (await driveFetch(
    `/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,modifiedTime,size,webViewLink)&orderBy=modifiedTime desc&pageSize=50`,
  )) as { files?: DriveFile[] };

  const files = (data.files || []).map(formatFile);
  return { files, result_count: files.length };
}

export async function readFile(
  fileId: string,
): Promise<{ file_id: string; name: string; mime_type: string; content: string }> {
  const meta = (await driveFetch(
    `/files/${fileId}?fields=id,name,mimeType`,
  )) as DriveFile;

  let content: string;

  if (meta.mimeType === "application/vnd.google-apps.document") {
    const token = await getAccessToken();
    const res = await fetch(
      `${DRIVE_API}/files/${fileId}/export?mimeType=text/plain`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    content = await res.text();
  } else if (meta.mimeType === "application/vnd.google-apps.spreadsheet") {
    const token = await getAccessToken();
    const res = await fetch(
      `${DRIVE_API}/files/${fileId}/export?mimeType=text/csv`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    content = await res.text();
  } else {
    const token = await getAccessToken();
    const res = await fetch(
      `${DRIVE_API}/files/${fileId}?alt=media`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const ct = res.headers.get("content-type") || "";
    if (ct.startsWith("text/") || ct.includes("json") || ct.includes("xml")) {
      content = await res.text();
    } else {
      const buf = await res.arrayBuffer();
      content = btoa(String.fromCharCode(...new Uint8Array(buf)));
    }
  }

  return {
    file_id: meta.id,
    name: meta.name,
    mime_type: meta.mimeType,
    content,
  };
}

export async function createFile(
  name: string,
  content: string,
  mimeType: string,
  parentFolderId?: string,
): Promise<{ file_id: string; name: string; web_link?: string }> {
  const parent = parentFolderId || getWorkspaceFolderId();

  const metadata = {
    name,
    mimeType,
    parents: [parent],
  };

  const boundary = "personal_google_mcp_boundary";
  const body = [
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    JSON.stringify(metadata),
    `--${boundary}`,
    `Content-Type: ${mimeType}`,
    "",
    content,
    `--${boundary}--`,
  ].join("\r\n");

  const data = (await driveUpload(
    "/files?uploadType=multipart&fields=id,name,webViewLink",
    {
      method: "POST",
      headers: {
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
    },
  )) as DriveFile;

  return {
    file_id: data.id,
    name: data.name,
    web_link: data.webViewLink,
  };
}

export async function updateFile(
  fileId: string,
  content: string,
): Promise<{ file_id: string; name: string; modified_time?: string }> {
  const meta = (await driveFetch(
    `/files/${fileId}?fields=id,name,mimeType`,
  )) as DriveFile;

  const data = (await driveUpload(
    `/files/${fileId}?uploadType=media&fields=id,name,modifiedTime`,
    {
      method: "PATCH",
      headers: { "Content-Type": meta.mimeType },
      body: content,
    },
  )) as DriveFile;

  return {
    file_id: data.id,
    name: data.name,
    modified_time: data.modifiedTime,
  };
}
