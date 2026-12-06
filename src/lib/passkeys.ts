import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { promises as fs } from "fs";
import path from "path";
import { canGDriveUpload, gdriveFetch, getGDriveAccessToken, isGDriveConfigured } from "./gdrive";
import { getBucketName, getR2Client, isR2Configured } from "./storage";

export interface StoredPasskey {
  id: string; // base64url credential ID
  publicKey: string; // base64url encoded Uint8Array
  counter: number;
  transports?: string[];
  deviceName?: string;
  createdAt: string;
}

const R2_PASSKEYS_KEY = "library/passkeys.json";
const GDRIVE_PASSKEYS_FILENAME = ".cmh-passkeys.json";
const LOCAL_PASSKEYS_PATH = path.join(
  process.cwd(),
  ".local-music-hub",
  "passkeys.json"
);

async function findGDrivePasskeyFileId(): Promise<string | null> {
  const folderId = process.env.GOOGLE_DRIVE_FOLDER_ID!.trim();
  const q = `'${folderId}' in parents and name = '${GDRIVE_PASSKEYS_FILENAME}' and trashed = false`;
  const params = new URLSearchParams({
    q,
    fields: "files(id)",
    pageSize: "1",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  });
  const res = await gdriveFetch(
    `https://www.googleapis.com/drive/v3/files?${params.toString()}`
  );
  if (!res.ok) return null;
  const data = (await res.json()) as { files?: Array<{ id: string }> };
  return data.files?.[0]?.id || null;
}

export async function readPasskeys(): Promise<StoredPasskey[]> {
  if (isR2Configured()) {
    try {
      const client = getR2Client();
      const res = await client.send(
        new GetObjectCommand({
          Bucket: getBucketName(),
          Key: R2_PASSKEYS_KEY,
        })
      );
      const body = await res.Body?.transformToString("utf-8");
      return body ? (JSON.parse(body) as StoredPasskey[]) : [];
    } catch {
      return [];
    }
  }

  if (isGDriveConfigured()) {
    try {
      const fileId = await findGDrivePasskeyFileId();
      if (!fileId) return [];
      const res = await gdriveFetch(
        `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&supportsAllDrives=true`
      );
      if (!res.ok) return [];
      const text = await res.text();
      return JSON.parse(text) as StoredPasskey[];
    } catch {
      return [];
    }
  }

  try {
    const raw = await fs.readFile(LOCAL_PASSKEYS_PATH, "utf-8");
    return JSON.parse(raw) as StoredPasskey[];
  } catch {
    return [];
  }
}

export async function writePasskeys(passkeys: StoredPasskey[]): Promise<void> {
  const json = JSON.stringify(passkeys, null, 2);

  if (isR2Configured()) {
    const client = getR2Client();
    await client.send(
      new PutObjectCommand({
        Bucket: getBucketName(),
        Key: R2_PASSKEYS_KEY,
        Body: json,
        ContentType: "application/json",
      })
    );
    return;
  }

  if (isGDriveConfigured()) {
    if (!canGDriveUpload()) {
      throw new Error(
        "Google Drive 唯讀模式無法儲存 Passkey，請設定 OAuth 上傳憑證"
      );
    }
    const token = await getGDriveAccessToken();
    const existingId = await findGDrivePasskeyFileId();
    const folderId = process.env.GOOGLE_DRIVE_FOLDER_ID!.trim();

    if (existingId) {
      const res = await fetch(
        `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=media&supportsAllDrives=true`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: json,
        }
      );
      if (!res.ok) throw new Error("無法更新 Google Drive Passkey 檔案");
      return;
    }

    const boundary = "cmh_boundary_passkey";
    const metadata = JSON.stringify({
      name: GDRIVE_PASSKEYS_FILENAME,
      parents: [folderId],
    });
    const multipartBody =
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${metadata}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: application/json\r\n\r\n` +
      `${json}\r\n` +
      `--${boundary}--`;

    const res = await fetch(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": `multipart/related; boundary=${boundary}`,
        },
        body: multipartBody,
      }
    );
    if (!res.ok) throw new Error("無法建立 Google Drive Passkey 檔案");
    return;
  }

  await fs.mkdir(path.dirname(LOCAL_PASSKEYS_PATH), { recursive: true });
  await fs.writeFile(LOCAL_PASSKEYS_PATH, json, "utf-8");
}
