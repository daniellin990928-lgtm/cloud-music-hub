import crypto from "crypto";
import { DriveFolder, Track } from "./types";
import { readRemoteZipIndex } from "./zip-remote";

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
  modifiedTime?: string;
}

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
}

let cachedToken: { token: string; expiresAt: number } | null = null;
let pendingTokenPromise: Promise<string> | null = null;

const LIBRARY_CACHE_TTL_MS = 15_000;
let libraryCache: {
  data: { tracks: Track[]; folders: DriveFolder[] };
  cachedAt: number;
} | null = null;

const fileSizeCache = new Map<string, number>();
const savedCoverKeys = new Set<string>();

export function invalidateGDriveLibraryCache(): void {
  libraryCache = null;
}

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
  if (pendingTokenPromise) {
    return pendingTokenPromise;
  }

  pendingTokenPromise = (async () => {
    try {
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

      const data = (await res.json()) as {
        access_token: string;
        expires_in: number;
      };
      cachedToken = {
        token: data.access_token,
        expiresAt: Date.now() + data.expires_in * 1000,
      };
      return cachedToken.token;
    } finally {
      pendingTokenPromise = null;
    }
  })();

  return pendingTokenPromise;
}

async function getServiceAccountToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) {
    return cachedToken.token;
  }
  if (pendingTokenPromise) {
    return pendingTokenPromise;
  }

  pendingTokenPromise = (async () => {
    try {
      const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON!;
      const sa = JSON.parse(raw) as ServiceAccountKey;
      const now = Math.floor(Date.now() / 1000);

      const header = base64UrlEncode(
        JSON.stringify({ alg: "RS256", typ: "JWT" })
      );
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

      const data = (await res.json()) as {
        access_token: string;
        expires_in: number;
      };
      cachedToken = {
        token: data.access_token,
        expiresAt: Date.now() + data.expires_in * 1000,
      };
      return cachedToken.token;
    } finally {
      pendingTokenPromise = null;
    }
  })();

  return pendingTokenPromise;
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

// Concurrency limiter (max 5 simultaneous Google Drive requests) + 429 backoff
const MAX_CONCURRENT_GDRIVE = 5;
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
        await new Promise((r) => setTimeout(r, 500 * attempt));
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
      fields:
        "nextPageToken,files(id,name,mimeType,size,parents,createdTime,modifiedTime)",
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

export async function probeGDriveFileSize(fileId: string): Promise<number> {
  const cached = fileSizeCache.get(fileId);
  if (cached !== undefined) return cached;

  const res = await fetchGDriveMedia(fileId, "bytes=0-0", false);
  if (res.body) {
    res.body.cancel().catch(() => {});
  }
  const contentRange = res.headers.get("content-range");
  if (contentRange) {
    const match = contentRange.match(/\/(\d+)$/);
    if (match) {
      const total = parseInt(match[1], 10);
      if (Number.isFinite(total) && total > 0) {
        fileSizeCache.set(fileId, total);
        return total;
      }
    }
  }
  const len = res.headers.get("content-length");
  if (len) {
    const total = parseInt(len, 10);
    if (Number.isFinite(total) && total > 0) {
      fileSizeCache.set(fileId, total);
      return total;
    }
  }
  return 0;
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

export async function listGDriveLibrary(forceRefresh = false): Promise<{
  tracks: Track[];
  folders: DriveFolder[];
}> {
  if (
    !forceRefresh &&
    libraryCache &&
    Date.now() - libraryCache.cachedAt < LIBRARY_CACHE_TTL_MS
  ) {
    return libraryCache.data;
  }

  const rootId = process.env.GOOGLE_DRIVE_FOLDER_ID!.trim();
  const tracks: Track[] = [];
  const folders: DriveFolder[] = [];
  const cachedCovers = new Map<string, string>(); // audioFileId or trackId -> coverFileId
  const folderPathSet = new Set<string>();
  const zipFilesToIndex: Array<{ file: GDriveFile; pathParts: string[] }> = [];

  // BFS through folders in parallel batches of 4
  const queue: Array<{ folderId: string; pathParts: string[] }> = [
    { folderId: rootId, pathParts: [] },
  ];

  while (queue.length > 0) {
    const batch = queue.splice(0, 4);
    const batchResults = await Promise.all(
      batch.map(async (current) => ({
        current,
        children: await listFolderChildren(current.folderId),
      }))
    );

    for (const { current, children } of batchResults) {
      const lrcMap = new Map<string, GDriveFile>();
      let folderCoverFile: GDriveFile | undefined;
      const audioFiles: GDriveFile[] = [];

      for (const file of children) {
        if (file.mimeType === "application/vnd.google-apps.folder") {
          if (current.pathParts.length === 0 && file.name === ".cmh-covers") {
            const coverChildren = await listFolderChildren(file.id);
            for (const cf of coverChildren) {
              const key = cf.name.replace(/\.[^/.]+$/, "");
              if (key) {
                cachedCovers.set(key, cf.id);
                savedCoverKeys.add(key);
              }
            }
            continue;
          }

          const nextParts = [...current.pathParts, file.name];
          const pathStr = nextParts.join("/");
          if (!folderPathSet.has(pathStr)) {
            folderPathSet.add(pathStr);
            folders.push({
              id: file.id,
              name: file.name,
              path: pathStr,
            });
          }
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
        } else if (
          ext === "zip" ||
          file.mimeType === "application/zip" ||
          file.mimeType === "application/x-zip-compressed"
        ) {
          zipFilesToIndex.push({ file, pathParts: current.pathParts });
        } else if (
          AUDIO_EXTENSIONS.has(ext) ||
          file.mimeType.startsWith("audio/")
        ) {
          audioFiles.push(file);
        }
      }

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
        const fileSize = audio.size ? parseInt(audio.size, 10) : 0;
        if (fileSize > 0) fileSizeCache.set(audio.id, fileSize);

        tracks.push({
          id: `gd_${audio.id}`,
          title: cleanTitle(audio.name) || audio.name,
          artist: fallbackArtist,
          album: fallbackAlbum,
          duration: 0,
          format: ext,
          fileSize,
          lossless:
            ext === "FLAC" ||
            ext === "WAV" ||
            ext === "ALAC" ||
            ext === "AIFF",
          audioKey: `gdrive://${audio.id}`,
          coverKey: folderCoverFile
            ? `gdrive://${folderCoverFile.id}`
            : `gdrive-embedded://${audio.id}`,
          folderPath: current.pathParts.join("/"),
          lyrics: pairedLrc ? `__GDRIVE_LRC__:${pairedLrc.id}` : undefined,
          hasSyncedLyrics: Boolean(pairedLrc),
          createdAt: audio.createdTime || new Date().toISOString(),
        });
      }
    }
  }

  // Index .zip files in parallel batches of 3 (zero extraction!)
  for (let i = 0; i < zipFilesToIndex.length; i += 3) {
    const batch = zipFilesToIndex.slice(i, i + 3);
    await Promise.all(
      batch.map(async ({ file, pathParts }) => {
        try {
          const zipSize = file.size
            ? parseInt(file.size, 10)
            : await probeGDriveFileSize(file.id);
          if (!zipSize) return;

          const entries = await readRemoteZipIndex(
            file.id,
            zipSize,
            file.modifiedTime || ""
          );
          const zipBaseName = file.name.replace(/\.zip$/i, "").trim() || file.name;
          const zipRootPath = [...pathParts, zipBaseName].join("/");

          if (!folderPathSet.has(zipRootPath)) {
            folderPathSet.add(zipRootPath);
            folders.push({
              id: file.id,
              name: zipBaseName,
              path: zipRootPath,
              isZip: true,
            });
          }

          // Group ZIP entries by directory inside the archive
          const dirGroups = new Map<
            string,
            {
              lrcs: Map<string, (typeof entries)[number]>;
              cover?: (typeof entries)[number];
              audios: Array<(typeof entries)[number]>;
            }
          >();

          for (const entry of entries) {
            const parts = entry.name.split("/");
            const filename = parts.pop() || entry.name;
            const entryDir = parts.join("/");
            const ext = getExt(filename);
            const base = getBaseName(filename);

            let group = dirGroups.get(entryDir);
            if (!group) {
              group = { lrcs: new Map(), audios: [] };
              dirGroups.set(entryDir, group);
            }

            if (ext === "lrc") {
              group.lrcs.set(base, entry);
            } else if (
              ["jpg", "jpeg", "png", "webp"].includes(ext) &&
              ["cover", "folder", "front", "album"].includes(base)
            ) {
              group.cover = entry;
            } else if (AUDIO_EXTENSIONS.has(ext)) {
              group.audios.push(entry);
            }
          }

          for (const [entryDir, group] of dirGroups.entries()) {
            if (group.audios.length === 0) continue;

            // Ensure virtual subfolder entries exist for nested directories inside the ZIP
            if (entryDir) {
              const segs = entryDir.split("/").filter(Boolean);
              let acc = zipRootPath;
              for (const seg of segs) {
                acc = `${acc}/${seg}`;
                if (!folderPathSet.has(acc)) {
                  folderPathSet.add(acc);
                  folders.push({
                    id: "",
                    name: seg,
                    path: acc,
                    isZip: true,
                  });
                }
              }
            }

            const fullFolderPath = entryDir
              ? `${zipRootPath}/${entryDir}`
              : zipRootPath;
            const pathSegs = fullFolderPath.split("/").filter(Boolean);
            const fallbackArtist =
              pathSegs.length >= 2
                ? pathSegs[pathSegs.length - 2]
                : pathSegs[0] || "Google Drive";
            const fallbackAlbum =
              pathSegs[pathSegs.length - 1] || zipBaseName;

            for (const entry of group.audios) {
              const filename = entry.name.split("/").pop() || entry.name;
              const ext = getExt(filename).toUpperCase() || "AUDIO";
              const base = getBaseName(filename);
              const pairedLrc = group.lrcs.get(base);
              const trackId = `gdz_${file.id}_${entry.localHeaderOffset}`;

              tracks.push({
                id: trackId,
                title: cleanTitle(filename) || filename,
                artist: fallbackArtist,
                album: fallbackAlbum,
                duration: 0,
                format: ext,
                fileSize: entry.uncompressedSize,
                lossless:
                  ext === "FLAC" ||
                  ext === "WAV" ||
                  ext === "ALAC" ||
                  ext === "AIFF",
                audioKey: `gdrive-zip://${file.id}#${entry.localHeaderOffset}`,
                coverKey: `gdrive-zip://${file.id}`,
                folderPath: fullFolderPath,
                zipSource: {
                  zipFileId: file.id,
                  localHeaderOffset: entry.localHeaderOffset,
                  compressionMethod: entry.compressionMethod,
                  compressedSize: entry.compressedSize,
                  uncompressedSize: entry.uncompressedSize,
                  ...(pairedLrc
                    ? {
                        lrcOffset: pairedLrc.localHeaderOffset,
                        lrcMethod: pairedLrc.compressionMethod,
                        lrcCSize: pairedLrc.compressedSize,
                        lrcUSize: pairedLrc.uncompressedSize,
                      }
                    : {}),
                  ...(group.cover
                    ? {
                        coverOffset: group.cover.localHeaderOffset,
                        coverMethod: group.cover.compressionMethod,
                        coverCSize: group.cover.compressedSize,
                        coverUSize: group.cover.uncompressedSize,
                      }
                    : {}),
                },
                lyrics: pairedLrc ? "__GDRIVE_ZIP_LRC__" : undefined,
                hasSyncedLyrics: Boolean(pairedLrc),
                createdAt: file.createdTime || new Date().toISOString(),
              });
            }
          }
        } catch (err) {
          console.warn("Failed to index ZIP in Drive:", file.name, err);
        }
      })
    );
  }

  // Apply cached covers discovered in .cmh-covers (after root & subfolders are scanned)
  if (cachedCovers.size > 0) {
    for (const t of tracks) {
      if (t.id.startsWith("gd_")) {
        const audioId = t.id.slice(3);
        const covId = cachedCovers.get(audioId) || cachedCovers.get(t.id);
        if (covId) t.coverKey = `gdrive://${covId}`;
      } else if (t.id.startsWith("gdz_")) {
        const covId = cachedCovers.get(t.id);
        if (covId) t.coverKey = `gdrive://${covId}`;
      }
    }
  }

  const result = { tracks, folders };
  libraryCache = { data: result, cachedAt: Date.now() };
  return result;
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
  invalidateGDriveLibraryCache();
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
  invalidateGDriveLibraryCache();
}

export async function saveGDriveCoverCache(
  cacheKey: string,
  imageBuffer: Buffer,
  contentType: string
): Promise<void> {
  if (!canGDriveUpload()) return;
  if (savedCoverKeys.has(cacheKey)) return;

  const token = await getGDriveAccessToken();
  if (!token) return;

  savedCoverKeys.add(cacheKey);
  const coversFolderId = await ensureGDriveFolderPath(".cmh-covers");
  const ext = contentType.includes("png") ? "png" : "jpg";
  const filename = `${cacheKey}.${ext}`;

  // Avoid creating duplicate files across serverless instances
  const escaped = filename.replace(/'/g, "\\'");
  const q = `'${coversFolderId}' in parents and name = '${escaped}' and trashed = false`;
  const checkRes = await gdriveFetch(
    `https://www.googleapis.com/drive/v3/files?${new URLSearchParams({
      q,
      fields: "files(id)",
      pageSize: "1",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    }).toString()}`
  );
  if (checkRes.ok) {
    const data = (await checkRes.json()) as { files?: Array<{ id: string }> };
    if (data.files && data.files.length > 0) {
      return;
    }
  }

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

  const putRes = await fetch(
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
  if (putRes.ok) {
    invalidateGDriveLibraryCache();
  }
}

export async function fetchGDriveMedia(
  fileId: string,
  range?: string | null,
  priority = false,
  signal?: AbortSignal
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (range) {
    headers["Range"] = range;
  }
  return gdriveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      fileId
    )}?alt=media&supportsAllDrives=true`,
    { headers, signal },
    priority
  );
}
