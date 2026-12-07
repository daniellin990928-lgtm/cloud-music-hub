import crypto from "crypto";
import { DriveFolder, Track } from "./types";

const AUDIO_EXTENSIONS = new Set([
  "flac",
  "m4a",
  "mp3",
  "wav",
  "ogg",
  "opus",
  "aac",
  "alac",
  "aiff",
]);

interface GDriveFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  parents?: string[];
  createdTime?: string;
}

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
}

let cachedToken: { token: string; expiresAt: number } | null = null;

export function isGDriveConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_DRIVE_FOLDER_ID &&
      (process.env.GOOGLE_DRIVE_API_KEY ||
        process.env.GOOGLE_SERVICE_ACCOUNT_JSON ||
        (process.env.GOOGLE_CLIENT_ID &&
          process.env.GOOGLE_CLIENT_SECRET &&
          process.env.GOOGLE_REFRESH_TOKEN))
  );
}

export function canGDriveUpload(): boolean {
  return Boolean(
    process.env.GOOGLE_DRIVE_FOLDER_ID &&
      ((process.env.GOOGLE_CLIENT_ID &&
        process.env.GOOGLE_CLIENT_SECRET &&
        process.env.GOOGLE_REFRESH_TOKEN) ||
        process.env.GOOGLE_SERVICE_ACCOUNT_JSON)
  );
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

async function getOAuthRefreshAccessToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) {
    return cachedToken.token;
  }

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID!.trim(),
      client_secret: process.env.GOOGLE_CLIENT_SECRET!.trim(),
      refresh_token: process.env.GOOGLE_REFRESH_TOKEN!.trim(),
      grant_type: "refresh_token",
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Google OAuth refresh error (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { access_token: string; expires_in: number };
  cachedToken = {
    token: data.access_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
  return cachedToken.token;
}

async function getServiceAccountToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) {
    return cachedToken.token;
  }

  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON!;
  const sa = JSON.parse(raw) as ServiceAccountKey;
  const now = Math.floor(Date.now() / 1000);

  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/drive",
      aud: "https://oauth2.googleapis.com/token",
      exp: now + 3600,
      iat: now,
    })
  );

  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${claim}`);
  const signature = base64UrlEncode(signer.sign(sa.private_key));
  const jwt = `${header}.${claim}.${signature}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });

  if (!res.ok) {
    throw new Error(`Google OAuth token error: ${res.status}`);
  }

  const data = (await res.json()) as { access_token: string; expires_in: number };
  cachedToken = {
    token: data.access_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
  return cachedToken.token;
}

export async function getGDriveAccessToken(): Promise<string | null> {
  if (
    process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_SECRET &&
    process.env.GOOGLE_REFRESH_TOKEN
  ) {
    return getOAuthRefreshAccessToken();
  }
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()) {
    return getServiceAccountToken();
  }
  return null;
}

// Concurrency limiter (max 3 simultaneous Google Drive requests) + 429 backoff
const MAX_CONCURRENT_GDRIVE = 3;
let activeGDriveRequests = 0;
const gdriveQueue: Array<() => void> = [];

function acquireGDriveSlot(): Promise<void> {
  if (activeGDriveRequests < MAX_CONCURRENT_GDRIVE) {
    activeGDriveRequests += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    gdriveQueue.push(() => {
      activeGDriveRequests += 1;
      resolve();
    });
  });
}

function releaseGDriveSlot(): void {
  activeGDriveRequests = Math.max(0, activeGDriveRequests - 1);
  const next = gdriveQueue.shift();
  if (next) next();
}

export async function gdriveFetch(
  url: string,
  init?: RequestInit,
  priority = false
): Promise<Response> {
  const apiKey = process.env.GOOGLE_DRIVE_API_KEY?.trim();
  const headers = new Headers(init?.headers);
  let targetUrl = url;

  const accessToken = await getGDriveAccessToken();
  if (accessToken) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  } else if (apiKey) {
    const sep = targetUrl.includes("?") ? "&" : "?";
    targetUrl = `${targetUrl}${sep}key=${encodeURIComponent(apiKey)}`;
  }

  if (!priority) {
    await acquireGDriveSlot();
  }
  try {
    let attempt = 0;
    while (true) {
      const res = await fetch(targetUrl, {
        ...init,
        headers,
      });
      if ((res.status === 429 || res.status === 503) && attempt < 2) {
        attempt += 1;
        await new Promise((r) => setTimeout(r, 600 * attempt));
        continue;
      }
      return res;
    }
  } finally {
    if (!priority) {
      releaseGDriveSlot();
    }
  }
}

async function listFolderChildren(folderId: string): Promise<GDriveFile[]> {
  const all: GDriveFile[] = [];
  let pageToken: string | undefined;

  do {
    const q = `'${folderId}' in parents and trashed = false`;
    const params = new URLSearchParams({
      q,
      fields: "nextPageToken,files(id,name,mimeType,size,parents,createdTime)",
      pageSize: "1000",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    if (pageToken) params.set("pageToken", pageToken);

    const res = await gdriveFetch(
      `https://www.googleapis.com/drive/v3/files?${params.toString()}`
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Google Drive list failed (${res.status}): ${text}`);
    }
    const data = (await res.json()) as {
      files?: GDriveFile[];
      nextPageToken?: string;
    };
    if (data.files) all.push(...data.files);
    pageToken = data.nextPageToken;
  } while (pageToken);

  return all;
}

function getExt(name: string): string {
  return name.split(".").pop()?.toLowerCase() || "";
}

function getBaseName(name: string): string {
  return name.replace(/\.[^/.]+$/, "").toLowerCase().trim();
}

function cleanTitle(name: string): string {
  return name
    .replace(/\.[^/.]+$/, "")
    .replace(/^\d{1,3}[\s._-]+/, "")
    .trim();
}

export async function listGDriveLibrary(): Promise<{
  tracks: Track[];
  folders: DriveFolder[];
}> {
  const rootId = process.env.GOOGLE_DRIVE_FOLDER_ID!.trim();
  const tracks: Track[] = [];
  const folders: DriveFolder[] = [];
  const cachedCovers = new Map<string, string>(); // audioFileId -> coverFileId

  // BFS through folders (max depth 3 to keep scanning fast)
  const queue: Array<{ folderId: string; pathParts: string[] }> = [
    { folderId: rootId, pathParts: [] },
  ];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = await listFolderChildren(current.folderId);

    const lrcMap = new Map<string, GDriveFile>();
    let folderCoverFile: GDriveFile | undefined;
    const audioFiles: GDriveFile[] = [];

    for (const file of children) {
      if (file.mimeType === "application/vnd.google-apps.folder") {
        // Hidden cover cache folder inside root
        if (current.pathParts.length === 0 && file.name === ".cmh-covers") {
          const coverChildren = await listFolderChildren(file.id);
          for (const cf of coverChildren) {
            const audioId = cf.name.replace(/\.[^/.]+$/, "");
            if (audioId) cachedCovers.set(audioId, cf.id);
          }
          continue;
        }
        const nextParts = [...current.pathParts, file.name];
        folders.push({
          id: file.id,
          name: file.name,
          path: nextParts.join("/"),
        });
        if (current.pathParts.length < 3) {
          queue.push({
            folderId: file.id,
            pathParts: nextParts,
          });
        }
        continue;
      }

      const ext = getExt(file.name);
      const base = getBaseName(file.name);

      if (ext === "lrc") {
        lrcMap.set(base, file);
      } else if (
        ["jpg", "jpeg", "png", "webp"].includes(ext) &&
        ["cover", "folder", "front", "album"].includes(base)
      ) {
        folderCoverFile = file;
      } else if (AUDIO_EXTENSIONS.has(ext) || file.mimeType.startsWith("audio/")) {
        audioFiles.push(file);
      }
    }

    // Derive fallback artist/album from folder hierarchy:
    // depth 1: [Album] or [Artist]
    // depth 2+: [Artist, Album]
    const fallbackArtist =
      current.pathParts.length >= 2
        ? current.pathParts[0]
        : current.pathParts.length === 1
        ? current.pathParts[0]
        : "Google Drive";
    const fallbackAlbum =
      current.pathParts.length >= 2
        ? current.pathParts[current.pathParts.length - 1]
        : current.pathParts.length === 1
        ? current.pathParts[0]
        : "雲端音樂庫";

    for (const audio of audioFiles) {
      const ext = getExt(audio.name).toUpperCase() || "AUDIO";
      const base = getBaseName(audio.name);
      const pairedLrc = lrcMap.get(base);

      const cachedCoverId = cachedCovers.get(audio.id);
      tracks.push({
        id: `gd_${audio.id}`,
        title: cleanTitle(audio.name) || audio.name,
        artist: fallbackArtist,
        album: fallbackAlbum,
        duration: 0,
        format: ext,
        fileSize: audio.size ? parseInt(audio.size, 10) : 0,
        lossless: ext === "FLAC" || ext === "WAV" || ext === "ALAC" || ext === "AIFF",
        audioKey: `gdrive://${audio.id}`,
        coverKey: cachedCoverId
          ? `gdrive://${cachedCoverId}`
          : folderCoverFile
          ? `gdrive://${folderCoverFile.id}`
          : `gdrive-embedded://${audio.id}`,
        folderPath: current.pathParts.join("/"),
        lyrics: pairedLrc ? `__GDRIVE_LRC__:${pairedLrc.id}` : undefined,
        hasSyncedLyrics: Boolean(pairedLrc),
        createdAt: audio.createdTime || new Date().toISOString(),
      });
    }
  }

  return { tracks, folders };
}

export async function listGDriveTracks(): Promise<Track[]> {
  const { tracks } = await listGDriveLibrary();
  return tracks;
}

/**
 * Strictly ensures nested subfolders inside GOOGLE_DRIVE_FOLDER_ID only.
 * Never touches any folder outside GOOGLE_DRIVE_FOLDER_ID.
 */
export async function ensureGDriveFolderPath(
  relativeFolderPath?: string
): Promise<string> {
  const rootId = process.env.GOOGLE_DRIVE_FOLDER_ID!.trim();
  if (!relativeFolderPath || !relativeFolderPath.trim()) {
    return rootId;
  }

  const parts = relativeFolderPath
    .split(/[/\\]+/)
    .map((p) => p.trim())
    .filter((p) => p && p !== "." && p !== "..");

  let currentParentId = rootId;
  for (const segment of parts.slice(0, 4)) {
    const escaped = segment.replace(/'/g, "\\'");
    const q = `'${currentParentId}' in parents and name = '${escaped}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
    const params = new URLSearchParams({
      q,
      fields: "files(id)",
      pageSize: "1",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });

    const listRes = await gdriveFetch(
      `https://www.googleapis.com/drive/v3/files?${params.toString()}`
    );
    if (listRes.ok) {
      const data = (await listRes.json()) as { files?: Array<{ id: string }> };
      if (data.files && data.files.length > 0) {
        currentParentId = data.files[0].id;
        continue;
      }
    }

    const createRes = await gdriveFetch(
      "https://www.googleapis.com/drive/v3/files?supportsAllDrives=true",
      {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=UTF-8" },
        body: JSON.stringify({
          name: segment,
          mimeType: "application/vnd.google-apps.folder",
          parents: [currentParentId],
        }),
      }
    );
    if (!createRes.ok) {
      const errText = await createRes.text();
      throw new Error(`無法建立子資料夾 ${segment}: ${errText}`);
    }
    const created = (await createRes.json()) as { id: string };
    currentParentId = created.id;
  }

  return currentParentId;
}

/**
 * Strictly verifies that fileId is a descendant of GOOGLE_DRIVE_FOLDER_ID.
 * Never allows accessing or modifying files outside the configured folder.
 */
export async function isFileInsideRootFolder(fileId: string): Promise<boolean> {
  const rootId = process.env.GOOGLE_DRIVE_FOLDER_ID?.trim();
  if (!rootId || !fileId) return false;
  if (fileId === rootId) return false;

  let currentId = fileId;
  for (let depth = 0; depth < 6; depth++) {
    const res = await gdriveFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        currentId
      )}?fields=id,parents&supportsAllDrives=true`
    );
    if (!res.ok) return false;
    const data = (await res.json()) as { id: string; parents?: string[] };
    const parents = data.parents || [];
    if (parents.includes(rootId)) {
      return true;
    }
    if (parents.length === 0) {
      return false;
    }
    currentId = parents[0];
  }
  return false;
}

export async function trashGDriveFile(fileId: string): Promise<void> {
  const allowed = await isFileInsideRootFolder(fileId);
  if (!allowed) {
    throw new Error("安全拒絕：該檔案不屬於指定的音樂資料夾，禁止存取或刪除");
  }

  const res = await gdriveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      fileId
    )}?supportsAllDrives=true`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ trashed: true }),
    }
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`刪除失敗 (${res.status}): ${text}`);
  }
}

export async function renameGDriveFolder(
  folderId: string,
  newName: string
): Promise<void> {
  const cleanName = newName.trim();
  if (!cleanName) {
    throw new Error("資料夾名稱不可為空");
  }
  const allowed = await isFileInsideRootFolder(folderId);
  if (!allowed) {
    throw new Error("安全拒絕：該資料夾不屬於指定的音樂資料夾，禁止修改");
  }

  const res = await gdriveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      folderId
    )}?supportsAllDrives=true`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ name: cleanName }),
    }
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`重新命名失敗 (${res.status}): ${text}`);
  }
}

export async function saveGDriveCoverCache(
  audioFileId: string,
  imageBuffer: Buffer,
  contentType: string
): Promise<void> {
  if (!canGDriveUpload()) return;
  const token = await getGDriveAccessToken();
  if (!token) return;

  const coversFolderId = await ensureGDriveFolderPath(".cmh-covers");
  const ext = contentType.includes("png") ? "png" : "jpg";
  const filename = `${audioFileId}.${ext}`;

  const boundary = "cmh_cover_cache_boundary";
  const metaPart = JSON.stringify({
    name: filename,
    parents: [coversFolderId],
  });
  const headerPart = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaPart}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`,
    "utf-8"
  );
  const footerPart = Buffer.from(`\r\n--${boundary}--`, "utf-8");
  const body = Buffer.concat([headerPart, imageBuffer, footerPart]);

  await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
}

export async function fetchGDriveMedia(
  fileId: string,
  range?: string | null,
  priority = false
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (range) {
    headers["Range"] = range;
  }
  return gdriveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      fileId
    )}?alt=media&supportsAllDrives=true`,
    { headers },
    priority
  );
}
